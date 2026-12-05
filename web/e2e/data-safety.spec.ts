import { expect, test } from "@playwright/test";
import os from "os";
import { getSql } from "../lib/db/client";
import {
  createParagraphDocument,
  getNodeText,
  readStoredDocument,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

test.describe("Data Safety & Recovery", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("rejects malformed PUT payloads and recovers wiped prose from Version History", async ({
    page,
    request,
  }) => {
    const originalText =
      "This is a carefully written opening paragraph that should never be permanently lost if a bug or slip wipes the editor.";
    const doc = await seedDocument(
      createParagraphDocument(originalText),
      "Important Essay",
    );

    // Malformed payloads (empty array, plain object) must be rejected with 400
    for (const badContent of [[], {}, "not-an-array"]) {
      const res = await request.put(`/api/document?id=${doc.id}&tmp=true`, {
        headers: { origin: "http://localhost:3100" },
        data: { content: badContent },
      });
      expect(res.status()).toBe(400);
    }
    expect(getNodeText(await readStoredDocument(doc.id))).toBe(originalText);

    // Open the document and simulate accidentally wiping the entire text
    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.press("Backspace");
    await page.keyboard.type("oops");

    await expect(async () => {
      const stored = await readStoredDocument(doc.id);
      expect(getNodeText(stored)).toBe("oops");
    }).toPass({ timeout: 5000 });
    await expect(page.getByTestId("save-status")).toHaveText("Saved");

    // Open Version History, verify the pre-wipe snapshot is there, and restore it
    await page.getByTestId("history-button").click();
    const modal = page.getByTestId("history-modal");
    await expect(modal).toBeVisible();

    const shrinkItem = modal.locator('[data-revision-reason="shrink"]').first();
    await expect(shrinkItem).toBeVisible();
    await shrinkItem.click();
    await expect(page.getByTestId("history-preview")).toContainText(
      "carefully written opening paragraph",
    );

    await page.getByTestId("restore-revision-button").click();
    await expect(modal).not.toBeVisible();

    // Editor and Postgres are both back to the original prose
    await expect(editor).toContainText("carefully written opening paragraph");
    await expect(async () => {
      const stored = await readStoredDocument(doc.id);
      expect(getNodeText(stored)).toBe(originalText);
    }).toPass({ timeout: 5000 });
  });

  test("blocks document switching on save failure until Retry succeeds", async ({
    page,
  }) => {
    const d1 = await seedDocument(
      createParagraphDocument("Initial text."),
      "Unsaved Doc",
    );
    const d2 = await seedDocument(
      createParagraphDocument("Other text."),
      "Second Doc",
    );

    await page.goto(`/?doc=${d1.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    let failSaves = true;
    await page.route(`**/api/document?id=${d1.id}&tmp=true`, async (route) => {
      if (route.request().method() === "PUT" && failSaves) {
        await route.fulfill({
          status: 500,
          contentType: "application/json",
          body: JSON.stringify({ error: "Simulated outage" }),
        });
        return;
      }
      await route.continue();
    });

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type(" Unsaved draft sentence.");

    await expect(page.getByTestId("save-status")).toContainText("Save failed", {
      timeout: 5000,
    });
    await expect(page.getByTestId("retry-save-button")).toBeVisible();

    // Trying to switch documents must keep the user on d1 so unsaved text isn't dropped
    await page.getByTestId("file-explorer").getByText("Second Doc").click();
    await page.waitForTimeout(400);
    expect(page.url()).toContain(`doc=${d1.id}`);

    // Once the server recovers, clicking Retry saves and lets navigation proceed
    failSaves = false;
    await page.getByTestId("retry-save-button").click();
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 5000,
    });
    expect(getNodeText(await readStoredDocument(d1.id))).toContain(
      "Unsaved draft sentence.",
    );

    await page.getByTestId("file-explorer").getByText("Second Doc").click();
    await page.waitForURL(`**/?doc=${d2.id}&tmp=true`);
  });

  test("soft-deletes documents and exports active documents as a zip backup", async ({
    page,
    request,
  }) => {
    const kept = await seedDocument(
      createParagraphDocument("Kept article body."),
      "Kept Article",
    );
    const deleted = await seedDocument(
      createParagraphDocument("Soft-deleted body."),
      "Archived Article",
    );

    await page.goto(`/?doc=${kept.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const explorer = page.getByTestId("file-explorer");
    const row = explorer.locator(`[data-doc-id="${deleted.id}"]`);
    await row.hover();
    page.once("dialog", (dialog) => dialog.accept());
    await row.getByRole("button", { name: "Delete Archived Article" }).click();
    await expect(explorer.getByText("Archived Article")).not.toBeVisible();

    // Soft-deleted row is hidden from the API but still preserved in Postgres
    const docRes = await request.get(`/api/document?id=${deleted.id}&tmp=true`);
    expect(docRes.status()).toBe(404);

    const sql = getSql();
    const [dbRow] = await sql<{ deleted_at: Date | null }[]>`
      select deleted_at from documents where id = ${deleted.id}
    `;
    expect(dbRow).toBeTruthy();
    expect(dbRow.deleted_at).not.toBeNull();

    // Export backup returns a valid ZIP archive containing only active documents
    await expect(page.getByTestId("export-all-button")).toBeVisible();
    const exportRes = await request.get("/api/export?tmp=true");
    expect(exportRes.status()).toBe(200);
    expect(exportRes.headers()["content-type"]).toContain("application/zip");

    const bytes = await exportRes.body();
    // Standard PKZIP local file header magic bytes: PK\x03\x04
    expect(bytes.subarray(0, 4).equals(Buffer.from([0x50, 0x4b, 0x03, 0x04]))).toBe(
      true,
    );
    const asLatin1 = bytes.toString("latin1");
    expect(asLatin1).toContain(`kept-article-${kept.id}.md`);
    expect(asLatin1).not.toContain(deleted.id);
  });

  test("locks editing until refreshed when a new app version is deployed", async ({
    page,
    request,
  }) => {
    const health = await request.get("/api/health");
    expect(health.status()).toBe(200);
    const healthBody = (await health.json()) as { ok: boolean; version?: string };
    expect(healthBody.ok).toBe(true);
    expect(typeof healthBody.version).toBe("string");
    expect(healthBody.version!.length).toBeGreaterThan(0);

    const doc = await seedDocument(
      createParagraphDocument("Original prose."),
      "Release Lock Essay",
    );

    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("app-update-banner")).not.toBeVisible();

    let putCount = 0;
    await page.route(`**/api/document?id=${doc.id}&tmp=true`, async (route) => {
      if (route.request().method() === "PUT") putCount += 1;
      await route.continue();
    });

    // Simulate a newer build going live on the server
    let simulateNewRelease = true;
    await page.route("**/api/health", async (route) => {
      if (simulateNewRelease) {
        await route.fulfill({
          status: 200,
          contentType: "application/json",
          body: JSON.stringify({ ok: true, version: "next-release-build" }),
        });
        return;
      }
      await route.continue();
    });

    await page.evaluate(() => window.dispatchEvent(new Event("focus")));

    await expect(page.getByTestId("app-update-banner")).toBeVisible({
      timeout: 5000,
    });
    await expect(page.getByTestId("history-button")).toBeDisabled();
    await expect(
      page.getByRole("button", { name: /^Checklist/ }),
    ).toBeDisabled();

    // Editor must ignore typing and never persist stale writes while locked
    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type(" Should not be typed.");
    await page.waitForTimeout(800);
    expect(putCount).toBe(0);
    expect(getNodeText(await readStoredDocument(doc.id))).toBe(
      "Original prose.",
    );

    // Refreshing via the banner button reloads into the live version and unlocks editing
    simulateNewRelease = false;
    await Promise.all([
      page.waitForNavigation(),
      page.getByTestId("app-update-refresh").click(),
    ]);
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("app-update-banner")).not.toBeVisible();

    await editor.click();
    await page.keyboard.press("End");
    await page.keyboard.type(" Edited after refresh.");

    await expect(async () => {
      const stored = await readStoredDocument(doc.id);
      expect(getNodeText(stored)).toContain("Edited after refresh.");
    }).toPass({ timeout: 5000 });
  });
});
