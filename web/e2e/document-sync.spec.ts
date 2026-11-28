import { test, expect, type Page } from "@playwright/test";
import os from "os";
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

  test("Cmd+S saves editor content to storage", async ({ page }) => {
    const doc = await seedDocument(createEmptyDocument(), "Save Test");
    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Hello, this is a test document.");
    await page.keyboard.press(`${mod}+s`);

    await expect(async () => {
      const stored = await readStoredDocument(doc.id);
      expect(getNodeText(stored)).toContain("Hello, this is a test document.");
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

  test("save does not trigger redundant reload", async ({ page }) => {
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
    await page.waitForTimeout(2500);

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
});
