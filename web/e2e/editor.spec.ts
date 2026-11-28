import { test, expect, type Page } from "@playwright/test";
import os from "os";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  createEmptyDocument,
  getNodeText,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

async function getEditorValue(page: Page): Promise<PlateValue> {
  return page.evaluate(
    () => (window.waleEditor?.children ?? []) as PlateValue,
  );
}

test.describe("Plate Editor", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test.beforeEach(async ({ page }) => {
    const doc = await seedDocument(createEmptyDocument(), "Draft Essay");
    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);
  });

  test("renders empty document with a stable block id on load", async ({
    page,
  }) => {
    const value = await getEditorValue(page);

    expect(value).toHaveLength(1);
    expect(value[0]).toMatchObject({
      id: expect.any(String),
      type: "p",
      children: [{ text: "" }],
    });
  });

  test("types formatted content via markdown shortcuts and hotkeys", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    await editor.click();

    await page.keyboard.type("# My Document Title");
    await page.keyboard.press("Enter");

    await page.keyboard.type("This is ");
    await page.keyboard.press(`${mod}+b`);
    await page.keyboard.type("bold text");
    await page.keyboard.press(`${mod}+b`);
    await page.keyboard.type(" in a paragraph.");
    await page.keyboard.press("Enter");

    await page.keyboard.type("And some ");
    await page.keyboard.press(`${mod}+i`);
    await page.keyboard.type("italic words");
    await page.keyboard.press(`${mod}+i`);
    await page.keyboard.type(" here.");
    await page.keyboard.press("Enter");

    await page.keyboard.type("## A Subheading");
    await page.keyboard.press("Enter");

    await page.keyboard.type("> This is a blockquote.");

    const value = await getEditorValue(page);
    expect(value.length).toBeGreaterThanOrEqual(5);

    for (const block of value.slice(0, 5)) {
      expect(typeof block.id).toBe("string");
      expect(block.id.length).toBeGreaterThan(0);
    }

    expect(value[0]).toMatchObject({ type: "h1" });
    expect(getNodeText(value[0])).toBe("My Document Title");

    expect(value[1]).toMatchObject({
      type: "p",
      children: [
        { text: "This is " },
        { text: "bold text", bold: true },
        { text: " in a paragraph." },
      ],
    });

    expect(value[2]).toMatchObject({
      type: "p",
      children: [
        { text: "And some " },
        { text: "italic words", italic: true },
        { text: " here." },
      ],
    });

    expect(value[3]).toMatchObject({ type: "h2" });
    expect(getNodeText(value[3])).toBe("A Subheading");

    expect(value[4]).toMatchObject({ type: "blockquote" });
    expect(getNodeText(value[4])).toBe("This is a blockquote.");
  });

  test("shows a quiet floating toolbar when selecting text", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Highlight this phrase.");

    await page.keyboard.press(`${mod}+a`);

    const toolbar = page.getByTestId("floating-toolbar");
    await expect(toolbar).toBeVisible();

    await toolbar.getByRole("button", { name: "Highlight" }).click();

    const value = await getEditorValue(page);
    expect(value[0]).toMatchObject({
      type: "p",
      children: [{ text: "Highlight this phrase.", highlight: true }],
    });
  });
});
