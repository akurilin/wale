import { test, expect, type Page } from "@playwright/test";
import type { JSONContent } from "@tiptap/core";
import os from "os";
import {
  readStoredDocument,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

const EMPTY_DOC = {
  type: "doc" as const,
  content: [{ type: "paragraph" as const }],
};

/** Creates an empty document so page.tsx's existence check passes. */
async function seedEmptyDocument(filename: string): Promise<void> {
  await seedDocument(filename, EMPTY_DOC);
}

async function getEditorJSON(page: Page): Promise<JSONContent | null> {
  return page.evaluate(() => window.tiptapEditor?.getJSON() ?? null);
}

function extractText(node: JSONContent | null): string {
  if (!node) return "";
  let text = node.text ?? "";
  for (const child of node.content ?? []) {
    text += extractText(child);
  }
  return text;
}

test.describe("Document Sync", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("Cmd+S saves editor content to storage", async ({ page }) => {
    const filename = `test-save-${Date.now()}.json`;

    await seedEmptyDocument(filename);
    await page.goto(`/?file=${filename}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const editor = page.locator(".tiptap");
    await editor.click();
    await page.keyboard.type("Hello, this is a test document.");

    await page.keyboard.press(`${mod}+s`);

    await expect(async () => {
      const doc = await readStoredDocument(filename);
      expect(extractText(doc)).toContain("Hello, this is a test document.");
    }).toPass({ timeout: 5000 });
  });

  test("external document edit is reflected in the editor", async ({
    page,
  }) => {
    const filename = `test-reload-${Date.now()}.json`;

    await seedEmptyDocument(filename);
    await page.goto(`/?file=${filename}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const externalContent: JSONContent = {
      type: "doc",
      content: [
        {
          type: "paragraph",
          content: [{ type: "text", text: "Externally written content." }],
        },
      ],
    };
    await seedDocument(filename, externalContent);

    await expect(async () => {
      const json = await getEditorJSON(page);
      expect(extractText(json)).toContain("Externally written content.");
    }).toPass({ timeout: 5000 });
  });

  test("save does not trigger redundant reload", async ({ page }) => {
    const filename = `test-no-loop-${Date.now()}.json`;

    await seedEmptyDocument(filename);
    await page.goto(`/?file=${filename}&tmp=true`);
    await page.waitForFunction(() => !!window.tiptapEditor);

    const editor = page.locator(".tiptap");
    await editor.click();
    await page.keyboard.type("Content to save.");

    await page.keyboard.press(`${mod}+s`);

    // Wait for save to complete
    await expect(async () => {
      const doc = await readStoredDocument(filename);
      expect(extractText(doc)).toContain("Content to save.");
    }).toPass({ timeout: 5000 });

    // Type more after saving
    await page.keyboard.type(" Extra text after save.");

    // Wait several poll cycles — if loop prevention fails, the editor would
    // reload the saved version and lose "Extra text after save."
    await page.waitForTimeout(3000);

    const json = await getEditorJSON(page);
    expect(extractText(json)).toContain("Extra text after save.");
  });

  test("nonexistent file shows empty state instead of the editor", async ({
    page,
  }) => {
    const filename = `test-missing-${Date.now()}.json`;

    await page.goto(`/?file=${filename}&tmp=true`);

    // Should not render the editor — the TipTap instance should never appear.
    await expect(page.locator(".tiptap")).not.toBeVisible({ timeout: 3000 });
  });

  test("missing file param opens the first available file", async ({
    page,
  }) => {
    const filename = `test-first-${Date.now()}.json`;

    await seedEmptyDocument(filename);

    await page.goto("/?tmp=true");
    await page.waitForURL(`**/?file=*&tmp=true`);

    expect(page.url()).toContain(`file=`);
  });
});
