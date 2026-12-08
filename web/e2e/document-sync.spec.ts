import { test, expect, type Page } from "@playwright/test";
import os from "os";
import { getSql } from "../lib/db/client";
import type { PlateValue } from "../lib/document/plate-doc";
import { E2E_APP_URL } from "./global-setup";
import {
  createEmptyDocument,
  createParagraphDocument,
  getNodeText,
  readStoredDocument,
  resetTestDatabase,
  seedDocument,
  updateSeededDocument,
} from "./helpers/storage";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

async function getEditorValue(page: Page): Promise<PlateValue> {
  return page.evaluate(
    () => (window.waleEditor?.children ?? []) as PlateValue,
  );
}

test.describe("Document Sync", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("autosaves edits automatically without Cmd+S and flushes when switching documents", async ({
    page,
  }) => {
    const d1 = await seedDocument(createEmptyDocument(), "Autosave Doc");
    const d2 = await seedDocument(createParagraphDocument("Doc B"), "Other Doc");

    await page.goto(`/d/${d1.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Autosaved prose without pressing Cmd+S.");

    await expect(async () => {
      const stored = await readStoredDocument(d1.id);
      expect(getNodeText(stored)).toContain(
        "Autosaved prose without pressing Cmd+S.",
      );
    }).toPass({ timeout: 5000 });
    await expect(page.getByTestId("save-status")).toHaveText("Saved");

    // Type more and immediately switch files — should flush with no warning modal
    await page.keyboard.type(" Final thought.");
    await page.getByTestId("file-explorer").getByText("Other Doc").click();
    await page.waitForURL(`**/d/${d2.id}`);

    await expect(async () => {
      const stored = await readStoredDocument(d1.id);
      expect(getNodeText(stored)).toContain("Final thought.");
    }).toPass({ timeout: 5000 });
  });

  test("external document edit is reflected in the editor", async ({
    page,
  }) => {
    const doc = await seedDocument(createEmptyDocument(), "Reload Test");
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await updateSeededDocument(
      doc.id,
      createParagraphDocument("Externally written content."),
    );

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value)).toContain("Externally written content.");
    }).toPass({ timeout: 5000 });
  });

  test("Cmd+S save does not trigger redundant reload", async ({ page }) => {
    const doc = await seedDocument(createEmptyDocument(), "No Loop Test");
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Content to save.");
    await page.keyboard.press(`${mod}+s`);

    await expect(async () => {
      const stored = await readStoredDocument(doc.id);
      expect(getNodeText(stored)).toContain("Content to save.");
    }).toPass({ timeout: 5000 });

    // Once the follow-up edit autosaves, any reload Cmd+S might have queued
    // has already had its chance to clobber the editor
    await page.keyboard.type(" Extra text after save.");
    await expect(async () => {
      const stored = await readStoredDocument(doc.id);
      expect(getNodeText(stored)).toContain("Extra text after save.");
    }).toPass({ timeout: 5000 });

    const value = await getEditorValue(page);
    expect(getNodeText(value)).toContain("Extra text after save.");
  });

  test("nonexistent document id shows empty state instead of the editor", async ({
    page,
  }) => {
    await page.goto("/d/missingdocid123");

    await expect(page.getByTestId("plate-editor")).not.toBeVisible({
      timeout: 3000,
    });
  });

  test("missing doc param opens the first available document", async ({
    page,
  }) => {
    const doc = await seedDocument(createEmptyDocument(), "First Essay");

    await page.goto("/");
    await page.waitForURL(`**/d/${doc.id}`);

    expect(page.url()).toContain(`/d/${doc.id}`);
  });

  test("preserves text selection across background sync polls even when stored blocks lack IDs", async ({
    page,
  }) => {
    const sql = getSql();
    const id = "selkeep00001";
    await sql`delete from documents where id = ${id}`;
    await sql`
      insert into documents (id, title, doc)
      values (
        ${id},
        'Legacy Missing ID',
        ${sql.json([{ type: "p", children: [{ text: "Paragraph missing an id field in Postgres." }] }])}
      )
    `;

    await page.goto(`/d/${id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const paragraph = page.locator('[data-testid="plate-editor"] p').first();
    const box = (await paragraph.boundingBox())!;
    await page.mouse.move(box.x + 10, box.y + 12);
    await page.mouse.down();
    await page.mouse.move(box.x + 180, box.y + 12, { steps: 6 });
    await page.mouse.up();

    const initialSelection = await page.evaluate(
      () => window.getSelection()?.toString() ?? "",
    );
    expect(initialSelection.length).toBeGreaterThan(5);

    // Wait for a real poll so this still tests selection when the interval changes.
    const poll = await page.waitForResponse(
      (res) => res.request().method() === "GET" &&
        res.url().includes(`/api/document?id=${id}`),
    );
    await poll.finished();
    const NOT_MODIFIED = 304;
    expect(poll.status()).toBe(NOT_MODIFIED);
    const afterPollSelection = await page.evaluate(
      () => window.getSelection()?.toString() ?? "",
    );
    expect(afterPollSelection).toBe(initialSelection);
  });

  test("syncs edits live between two open tabs without refreshing", async ({
    context,
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Shared opening line."),
      "Multi-Tab Doc",
    );

    const tab2 = await context.newPage();
    try {
      await page.goto(`/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
      await tab2.goto(`/d/${doc.id}`);
      await tab2.waitForFunction(() => !!window.waleEditor);

      // Edit in Tab 1 -> Tab 2 reflects it automatically without reload
      await page.getByTestId("plate-editor").click();
      await page.keyboard.press("End");
      await page.keyboard.type(" Added from tab one.");

      await expect(page.getByTestId("save-status")).toHaveText("Saved", {
        timeout: 5000,
      });
      await expect(async () => {
        const tab2Text = getNodeText(await getEditorValue(tab2));
        expect(tab2Text).toContain("Added from tab one.");
      }).toPass({ timeout: 5000 });

      // Edit in Tab 2 -> Tab 1 reflects it automatically without reload
      await tab2.getByTestId("plate-editor").click();
      await tab2.keyboard.press("End");
      await tab2.keyboard.type(" Followed up from tab two.");

      await expect(tab2.getByTestId("save-status")).toHaveText("Saved", {
        timeout: 5000,
      });
      await expect(async () => {
        const tab1Text = getNodeText(await getEditorValue(page));
        expect(tab1Text).toContain("Followed up from tab two.");
      }).toPass({ timeout: 5000 });
    } finally {
      await tab2.close();
    }
  });

  test("prevents a stale tab from clobbering newer edits and supports Load latest and Keep mine", async ({
    context,
    page,
    request,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Version one."),
      "Conflict Safety Doc",
    );

    // Direct PUT without If-Match must be rejected with 428
    const missingPrecondition = await request.put(
      `/api/document?id=${doc.id}`,
      {
        headers: { origin: E2E_APP_URL },
        data: { content: createParagraphDocument("Unchecked write.") },
      },
    );
    expect(missingPrecondition.status()).toBe(428);

    const tab2 = await context.newPage();
    try {
      await page.goto(`/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
      await tab2.goto(`/d/${doc.id}`);
      await tab2.waitForFunction(() => !!window.waleEditor);

      // Simulate Tab 2 being backgrounded / unable to pull before typing
      let blockTab2Gets = true;
      let failBackup = true;
      const historyUrl = `**/api/document/revisions?id=${doc.id}`;
      await tab2.route(historyUrl, async (route) => {
        if (failBackup && route.request().method() === "POST") {
          await route.abort();
          return;
        }
        await route.continue();
      });
      // Hold the first response so the writer can type beyond the saved snapshot.
      let release!: () => void;
      const pending = new Promise<void>((resolve) => {
        release = resolve;
      });
      await tab2.route(`**/api/document?id=${doc.id}`, async (route) => {
        if (route.request().method() === "PUT") await pending;
        if (route.request().method() === "GET" && blockTab2Gets) {
          await route.abort();
          return;
        }
        await route.continue();
      });

      // Tab 1 writes and saves Version 2
      await page.getByTestId("plate-editor").click();
      await page.keyboard.press(`${mod}+a`);
      await page.keyboard.type("Tab one newer version.");
      await expect(async () => {
        const stored = await readStoredDocument(doc.id);
        expect(getNodeText(stored)).toBe("Tab one newer version.");
      }).toPass({ timeout: 5000 });

      // Stale Tab 2 types — must NOT clobber Tab 1's version
      await tab2.getByTestId("plate-editor").click();
      await tab2.keyboard.press(`${mod}+a`);
      const saving = tab2.waitForRequest((req) => req.method() === "PUT" &&
        req.url().includes("/api/document?"));
      await tab2.keyboard.type("Stale tab two draft.");
      await saving;
      await tab2.keyboard.type(" More words.");
      release();

      await expect(tab2.getByTestId("save-status")).toContainText(
        "Updated elsewhere",
        { timeout: 5000 },
      );
      await expect(tab2.getByTestId("conflict-load-latest")).toBeVisible();
      await expect(tab2.getByTestId("conflict-keep-mine")).toBeVisible();

      // Server still has Tab 1's newer prose, and Tab 2 still shows its own draft
      expect(getNodeText(await readStoredDocument(doc.id))).toBe(
        "Tab one newer version.",
      );
      expect(getNodeText(await getEditorValue(tab2))).toBe(
        "Stale tab two draft. More words.",
      );
      const editor = tab2.getByTestId("plate-editor");
      await expect(editor).toHaveJSProperty("isContentEditable", false);
      blockTab2Gets = false;
      await tab2.getByTestId("conflict-load-latest").click();
      await expect(tab2.getByText(/Your draft is still here/)).toBeVisible();
      await expect(editor).toContainText("More words.");
      failBackup = false;

      // Retry must archive the complete draft before replacing it.
      await tab2.getByTestId("conflict-load-latest").click();
      await expect(tab2.getByTestId("save-status")).toHaveText("Saved", {
        timeout: 5000,
      });
      await expect(editor).toBeEditable();
      expect(getNodeText(await getEditorValue(tab2))).toBe(
        "Tab one newer version.",
      );

      const revRes = await request.get(
        `/api/document/revisions?id=${doc.id}`,
      );
      expect(revRes.ok()).toBe(true);
      const revJson = (await revRes.json()) as {
        revisions: Array<{ reason: string; preview: string }>;
      };
      expect(
        revJson.revisions.some(
          (r) =>
            r.reason === "conflict" && r.preview.includes("Stale tab two draft. More words."),
        ),
      ).toBe(true);

      // Now trigger a second conflict and resolve with "Keep mine"
      blockTab2Gets = true;
      await page.getByTestId("plate-editor").click();
      await page.keyboard.press(`${mod}+a`);
      await page.keyboard.type("Tab one third version.");
      await expect(async () => {
        const stored = await readStoredDocument(doc.id);
        expect(getNodeText(stored)).toBe("Tab one third version.");
      }).toPass({ timeout: 5000 });

      await tab2.getByTestId("plate-editor").click();
      await tab2.keyboard.press(`${mod}+a`);
      await tab2.keyboard.type("Tab two chosen override.");
      await expect(tab2.getByTestId("conflict-keep-mine")).toBeVisible({
        timeout: 5000,
      });

      blockTab2Gets = false;
      await tab2.getByTestId("conflict-keep-mine").click();
      await expect(tab2.getByTestId("save-status")).toHaveText("Saved", {
        timeout: 5000,
      });
      await expect(async () => {
        const stored = await readStoredDocument(doc.id);
        expect(getNodeText(stored)).toBe("Tab two chosen override.");
      }).toPass({ timeout: 5000 });

      // Tab 1 automatically receives Tab 2's chosen override without refreshing
      await expect(async () => {
        const tab1Text = getNodeText(await getEditorValue(page));
        expect(tab1Text).toBe("Tab two chosen override.");
      }).toPass({ timeout: 5000 });

      // And Tab 1's displaced version was also snapshotted in History
      const revRes2 = await request.get(
        `/api/document/revisions?id=${doc.id}`,
      );
      const revJson2 = (await revRes2.json()) as {
        revisions: Array<{ reason: string; preview: string }>;
      };
      expect(
        revJson2.revisions.some(
          (r) =>
            r.reason === "conflict" &&
            r.preview.includes("Tab one third version."),
        ),
      ).toBe(true);
    } finally {
      await tab2.close();
    }
  });
});
