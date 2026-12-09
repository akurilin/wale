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

test("adds a note without a heading and returns the caret to the prose", async ({ page }) => {
  const doc = await seedDocument(createParagraphDocument("A claim."), "First footnote");
  await page.goto(`/d/${doc.id}`);
  const editor = page.getByTestId("plate-editor");
  const divider = editor.getByRole("separator");
  await expect(divider).toHaveCount(0);
  await editor.getByText("A claim.", { exact: true }).click();
  await page.keyboard.press(isMac ? "Meta+ArrowRight" : "End");
  await page.keyboard.press(footnoteShortcut);
  const popover = page.getByTestId("footnote-popover");
  await popover.getByRole("textbox").fill("The source.");
  await popover.getByRole("button", { name: "Add footnote" }).click();
  await expect(editor.getByRole("heading", { name: "Footnotes" })).toHaveCount(0);
  await expect(editor.getByRole("button", { name: "Back to footnote 1 reference" })).toBeVisible();
  await expect(divider).toHaveCount(1);
  await page.keyboard.type(" More prose.");
  await expect.poll(async () => plateDocToMarkdown(await readStoredDocument(doc.id))).toBe(
    "A claim.[^1] More prose.\n\n[^1]: The source.\n",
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
    await expect(editor.getByRole("separator")).toHaveCount(1);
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

test("upgrades mixed superscript and Markdown notes without losing links or reusing labels", async ({ page }) => {
  const doc = await seedDocument([
    { id: "body", type: "p", children: [{ text: "x² + 10². First.¹ New.[^1] Second.² Repeated.¹ Unmatched.⁹" }] },
    { id: "rule", type: "hr", children: [{ text: "" }] },
    { id: "first", type: "p", children: [
      { text: "¹ See " },
      { type: "a", url: "https://example.com", children: [{ text: "this source" }] },
      { text: "." },
    ] },
    { id: "second", type: "p", children: [{ text: "² Another note." }] },
    { id: "heading", type: "h2", children: [{ text: "Footnotes" }] },
    { id: "modern", type: "p", children: [{ text: "[^1]: New note." }] },
  ]);
  await page.goto(`/d/${doc.id}`);
  const editor = page.getByTestId("plate-editor");
  const upgrade = page.getByRole("button", { name: "Upgrade footnotes" });
  await test.step("Merge the groups in reading order and undo together", async () => {
    await expect(editor.getByRole("separator")).toHaveCount(1);
    await upgrade.click();
    await expect(editor.locator("[data-footnote-reference]")).toHaveText(["1", "2", "3", "1"]);
    await expect(editor.locator("[data-footnote-definition]")).toHaveText(["1", "2", "3"]);
    await expect(editor.getByRole("heading")).toHaveCount(0);
    await expect(editor.getByRole("separator")).toHaveCount(1);
    await page.keyboard.press(`${mod}+z`);
    await expect(upgrade).toBeVisible();
    await expect(editor.getByRole("heading")).toHaveText("Footnotes");
    await expect(editor).toContainText("² Another note.");
  });
  await test.step("Upgrade while adding, then verify the saved document", async () => {
    await editor.getByText("Second.", { exact: false }).first().click();
    await page.keyboard.press(isMac ? "Meta+ArrowRight" : "End");
    await page.keyboard.press(footnoteShortcut);
    const dialog = page.getByTestId("footnote-popover");
    await dialog.getByRole("textbox").fill("Fourth note.");
    await dialog.getByRole("button", { name: "Upgrade and add" }).click();
    await expect.poll(async () => (await readStoredDocument(doc.id)).map(block => block.id).slice(0, 5))
      .toEqual(["body", "rule", "first", "modern", "second"]);
    const markdown = plateDocToMarkdown(await readStoredDocument(doc.id));
    expect(markdown).toContain("x² + 10². First.[^2] New.[^1] Second.[^3] Repeated.[^2] Unmatched.⁹[^4]");
    expect(markdown).toContain("[^2]: See [this source](https://example.com).");
    expect(markdown).toContain("[^4]: Fourth note.");
    await page.reload();
    await expect(editor.locator("[data-footnote-definition]")).toHaveText(["1", "2", "3", "4"]);
    await expect(upgrade).toHaveCount(0);
    await editor.getByRole("button", { name: "Footnote 1", exact: true }).first().click();
    await expect(dialog.getByRole("textbox")).toHaveValue("See [this source](https://example.com).");
  });
});
