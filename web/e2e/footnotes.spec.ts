import os from "node:os";
import { test, expect } from "./helpers/test";
import { createParagraphDocument, readStoredDocument, resetTestDatabase, seedDocument } from "./helpers/storage";
import { plateDocToMarkdown } from "../lib/document/plate-to-markdown";

const isMac = os.platform() === "darwin";
const mod = isMac ? "Meta" : "Control";
const footnoteShortcut = `${mod}+Alt+f`;

test.afterEach(async () => {
  await resetTestDatabase();
});

test("creates a Footnotes section and returns the caret to the prose", async ({ page }) => {
  const doc = await seedDocument(createParagraphDocument("A claim."), "First footnote");
  await page.goto(`/d/${doc.id}`);
  const editor = page.getByTestId("plate-editor");
  await editor.getByText("A claim.", { exact: true }).click();
  await page.keyboard.press(isMac ? "Meta+ArrowRight" : "End");
  await page.keyboard.press(footnoteShortcut);
  const popover = page.getByTestId("footnote-popover");
  await popover.getByRole("textbox").fill("The source.");
  await popover.getByRole("button", { name: "Add footnote" }).click();
  await expect(editor.getByRole("heading", { name: "Footnotes" })).toBeVisible();
  await expect(editor.getByRole("button", { name: "Back to footnote 1 reference" })).toBeVisible();
  await page.keyboard.type(" More prose.");
  await expect.poll(async () => plateDocToMarkdown(await readStoredDocument(doc.id))).toBe(
    "A claim.[^1] More prose.\n\n## Footnotes\n\n[^1]: The source.\n",
  );
});

test("writes footnotes in place, keeps references numbered, and navigates between them", async ({ page }) => {
  const doc = await seedDocument([
    { id: "earlier", type: "p", children: [{ text: "An earlier claim." }] },
    { id: "later", type: "p", children: [{ text: "A later claim.[^source]" }] },
    ...Array.from({ length: 24 }, (_, index) => ({
      id: `prose-${index}`,
      type: "p",
      children: [{ text: `Paragraph ${index + 1} separates the prose from its sources.` }],
    })),
    { id: "notes", type: "h2", children: [{ text: "Notes" }] },
    { id: "original", type: "p", children: [{ text: "[^source]: An existing note." }] },
  ], "Footnotes");
  await page.goto(`/d/${doc.id}`);

  const editor = page.getByTestId("plate-editor");
  const popover = page.getByTestId("footnote-popover");
  const earlier = editor.getByText("An earlier claim.", { exact: true });
  const originalReference = editor.locator('[data-footnote-reference="SOURCE"]');
  const newReference = editor.locator('[data-footnote-reference="1"]');
  const newDefinition = editor.locator('[data-footnote-definition="1"]');
  const canvas = page.getByTestId("editor-canvas");

  await test.step("Insert after selected prose without scrolling away", async () => {
    await expect(originalReference).toHaveText("1");
    await earlier.click();
    await page.keyboard.press(isMac ? "Meta+ArrowLeft" : "Home");
    await page.keyboard.press(isMac ? "Meta+Shift+ArrowRight" : "Shift+End");
    await page.getByRole("toolbar", { name: "Text formatting" }).getByRole("button", { name: "Add footnote" }).click();
    await expect(popover.getByRole("textbox")).toBeFocused();
    await popover.getByRole("textbox").fill("A new citation.");
    await popover.getByRole("button", { name: "Add footnote" }).click();
    await expect(newReference).toHaveText("1");
    await expect(originalReference).toHaveText("2");
    await expect(earlier).toBeInViewport();
    await expect(newDefinition).not.toBeInViewport();
    await expect(editor).toBeFocused();
  });

  await test.step("Undo both parts in one step and cancel a new draft at the caret", async () => {
    await page.keyboard.press(`${mod}+z`);
    await expect(newReference).toHaveCount(0);
    await expect(newDefinition).toHaveCount(0);
    await expect(originalReference).toHaveText("1");
    await earlier.click();
    await page.keyboard.press(isMac ? "Meta+ArrowRight" : "End");
    await page.keyboard.press(footnoteShortcut);
    await popover.getByRole("textbox").fill("Discard this draft.");
    await page.keyboard.press("Escape");
    await expect(popover).toHaveCount(0);
    await expect(editor).toBeFocused();
    await expect(newReference).toHaveCount(0);
    await page.keyboard.press(footnoteShortcut);
    await popover.getByRole("textbox").fill("A new citation.");
    await page.keyboard.press(`${mod}+Enter`);
    await expect(newReference).toBeInViewport();
  });

  await test.step("Edit the note and follow its links in both directions", async () => {
    await newReference.click();
    await expect(popover.getByRole("textbox")).toHaveValue("A new citation.");
    await popover.getByRole("textbox").fill("An edited citation with a [source](https://example.com).\n\nA second paragraph.");
    await popover.getByRole("button", { name: "Save" }).click();
    await expect(editor.getByRole("link", { name: "source" })).toHaveAttribute("href", "https://example.com");
    await newReference.click();
    await popover.getByRole("button", { name: "Go to footnote" }).click();
    await expect(newDefinition).toBeInViewport();
    await expect(newDefinition).toBeFocused();
    await expect(canvas).not.toContainText("Discard this draft.");
    await newDefinition.click();
    await expect(newReference).toBeInViewport();
    await expect(newReference).toBeFocused();
  });

  await test.step("Save both parts as Markdown-compatible content and reopen", async () => {
    await expect.poll(async () => plateDocToMarkdown(await readStoredDocument(doc.id))).toContain(
      "## Notes\n\n[^1]: An edited citation with a [source](https://example.com).\n\n    A second paragraph.\n\n[^source]: An existing note.",
    );
    const markdown = plateDocToMarkdown(await readStoredDocument(doc.id));
    expect(markdown).toContain("An earlier claim.[^1]\n\nA later claim.[^source]");
    await page.reload();
    await expect(newReference).toHaveText("1");
    await newReference.click();
    await expect(popover.getByRole("textbox")).toHaveValue(/A second paragraph\./);
  });
});
