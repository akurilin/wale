import { test, expect, type Page } from "@playwright/test";
import os from "os";
import { getSql } from "../lib/db/client";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  createEmptyDocument,
  createParagraphDocument,
  getNodeText,
  readStoredDocument,
  resetTemporaryDocuments,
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
    await resetTemporaryDocuments();
  });

  test("autosaves edits automatically without Cmd+S and flushes when switching documents", async ({
    page,
  }) => {
    const d1 = await seedDocument(createEmptyDocument(), "Autosave Doc");
    const d2 = await seedDocument(createParagraphDocument("Doc B"), "Other Doc");

    await page.goto(`/?doc=${d1.id}&tmp=true`);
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
    await page.waitForURL(`**/?doc=${d2.id}&tmp=true`);

    await expect(async () => {
      const stored = await readStoredDocument(d1.id);
      expect(getNodeText(stored)).toContain("Final thought.");
    }).toPass({ timeout: 5000 });
  });

  test("external document edit is reflected in the editor", async ({
    page,
  }) => {
    const doc = await seedDocument(createEmptyDocument(), "Reload Test");
    await page.goto(`/?doc=${doc.id}&tmp=true`);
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
    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Content to save.");
    await page.keyboard.press(`${mod}+s`);

    await expect(async () => {
      const stored = await readStoredDocument(doc.id);
      expect(getNodeText(stored)).toContain("Content to save.");
    }).toPass({ timeout: 5000 });

    await page.keyboard.type(" Extra text after save.");
    await page.waitForTimeout(2000);

    const value = await getEditorValue(page);
    expect(getNodeText(value)).toContain("Extra text after save.");
  });

  test("nonexistent document id shows empty state instead of the editor", async ({
    page,
  }) => {
    await page.goto("/?doc=missingdocid123&tmp=true");

    await expect(page.getByTestId("plate-editor")).not.toBeVisible({
      timeout: 3000,
    });
  });

  test("missing doc param opens the first available document", async ({
    page,
  }) => {
    const doc = await seedDocument(createEmptyDocument(), "First Essay");

    await page.goto("/?tmp=true");
    await page.waitForURL(`**/?doc=${doc.id}&tmp=true`);

    expect(page.url()).toContain(`doc=${doc.id}`);
  });

  test("preserves text selection across background sync polls even when stored blocks lack IDs", async ({
    page,
  }) => {
    const sql = getSql();
    const id = "selkeep00001";
    await sql`delete from documents where id = ${id}`;
    await sql`
      insert into documents (id, is_temporary, title, doc)
      values (
        ${id},
        true,
        'Legacy Missing ID',
        ${sql.json([{ type: "p", children: [{ text: "Paragraph missing an id field in Postgres." }] }])}
      )
    `;

    await page.goto(`/?doc=${id}&tmp=true`);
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

    // Wait past at least one 1s poll interval — selection must stay intact
    await page.waitForTimeout(1500);
    const afterPollSelection = await page.evaluate(
      () => window.getSelection()?.toString() ?? "",
    );
    expect(afterPollSelection).toBe(initialSelection);
  });
});
