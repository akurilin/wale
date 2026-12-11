import { test, expect, type Page } from "./helpers/test";
import os from "os";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  createEmptyDocument,
  getNodeText,
  resetTestDatabase,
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
    await resetTestDatabase();
  });

  test.beforeEach(async ({ page }) => {
    const doc = await seedDocument(createEmptyDocument(), "Draft Essay");
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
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

  test("creates, edits, and removes hyperlinks via Cmd/Ctrl+K", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    await editor.click();

    // 1. Add a link to selected text with Cmd/Ctrl+K (bare domain auto-prefixes https://)
    await page.keyboard.type("Read this essay today.");
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.select({
        anchor: { path: [0, 0], offset: 5 },
        focus: { path: [0, 0], offset: 15 },
      });
    });

    await page.keyboard.press(`${mod}+k`);
    const popover = page.getByTestId("link-popover");
    await expect(popover).toBeVisible();
    await expect(page.getByTestId("link-text-input")).toHaveValue("this essay");

    await page.getByTestId("link-url-input").fill("example.com/essay");
    await page.keyboard.press("Enter");
    await expect(popover).toBeHidden();

    const linkEl = editor.locator('a[data-link-url="https://example.com/essay"]');
    await expect(linkEl).toHaveText("this essay");

    // 2. Clicking inside the link shows the preview bar; edit & remove work cleanly
    await linkEl.click();
    const previewBar = page.getByTestId("link-preview-bar");
    await expect(previewBar).toBeVisible();
    await expect(previewBar.locator("a")).toHaveAttribute(
      "href",
      "https://example.com/essay",
    );

    await previewBar.getByRole("button", { name: "Edit link" }).click();
    await expect(popover).toBeVisible();
    await page.getByTestId("link-url-input").fill("https://example.com/updated");
    await page.getByTestId("link-apply-button").click();
    await expect(
      editor.locator('a[data-link-url="https://example.com/updated"]'),
    ).toHaveText("this essay");

    await editor
      .locator('a[data-link-url="https://example.com/updated"]')
      .click();
    await expect(previewBar).toBeVisible();
    await previewBar.getByRole("button", { name: "Remove link" }).click();
    await expect(editor.locator("a")).toHaveCount(0);
    expect(getNodeText((await getEditorValue(page))[0])).toBe(
      "Read this essay today.",
    );
  });
});
