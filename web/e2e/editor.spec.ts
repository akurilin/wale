import { test, expect, type Page } from "@playwright/test";
import os from "os";
import type { PlateValue } from "../lib/document/plate-doc";
import { plateDocToMarkdown } from "../lib/document/plate-to-markdown";
import {
  getScrollStorageEntryKey,
  SCROLL_STORAGE_KEY,
} from "../lib/document/use-scroll-memory";
import {
  createEmptyDocument,
  getNodeText,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";
import { waitForUiSettled } from "./helpers/ui";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

/** Reads the scrollTop the editor has persisted for a doc (0 when cleared). */
async function getSavedScrollTop(page: Page, docId: string): Promise<number> {
  return page.evaluate(
    ([storageKey, entryKey]) => {
      const map = JSON.parse(localStorage.getItem(storageKey) ?? "{}");
      return Math.round(map[entryKey]?.scrollTop ?? 0);
    },
    [SCROLL_STORAGE_KEY, getScrollStorageEntryKey(docId)] as const,
  );
}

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

  test("splits pasted multi-stanza HTML (<br><br>) and plain text on blank lines into separate blocks", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    await editor.click();

    // Simulate pasting Genius-style HTML with <br><br> stanza breaks and inline formatting
    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData(
        "text/html",
        "<div>CANTO 1<br><br>First <em>italic</em> line<br>Second line of stanza<br><br>Next stanza line</div>",
      );
      dt.setData(
        "text/plain",
        "CANTO 1\n\nFirst italic line\nSecond line of stanza\n\nNext stanza line",
      );
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await expect(async () => {
      const value = await getEditorValue(page);
      const nonEmpty = value.filter((b) => getNodeText(b).trim().length > 0);
      expect(nonEmpty).toHaveLength(3);
      expect(getNodeText(nonEmpty[0])).toBe("CANTO 1");
      expect(getNodeText(nonEmpty[1])).toBe(
        "First italic line\nSecond line of stanza",
      );
      expect(nonEmpty[1]).toMatchObject({
        type: "p",
        children: [
          { text: "First " },
          { text: "italic", italic: true },
          { text: " line\nSecond line of stanza" },
        ],
      });
      expect(getNodeText(nonEmpty[2])).toBe("Next stanza line");
    }).toPass({ timeout: 5000 });

    // Turning only "CANTO 1" into a heading leaves the stanzas as separate paragraphs
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.select({
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 7 },
      });
    });
    const toolbar = page.getByTestId("floating-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Heading 2" }).click();

    const afterHeading = await getEditorValue(page);
    expect(afterHeading[0]).toMatchObject({ type: "h2" });
    expect(getNodeText(afterHeading[0])).toBe("CANTO 1");
    expect(afterHeading[1]).toMatchObject({ type: "p" });
    expect(afterHeading[2]).toMatchObject({ type: "p" });

    // Now clear and test plain-text-only paste (no text/html on clipboard)
    await page.keyboard.press(`${mod}+a`);
    await page.keyboard.press("Backspace");

    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData(
        "text/plain",
        "Stanza one line A\nStanza one line B\n\nStanza two",
      );
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await expect(async () => {
      const value = await getEditorValue(page);
      const nonEmpty = value.filter((b) => getNodeText(b).trim().length > 0);
      expect(nonEmpty).toHaveLength(2);
      expect(getNodeText(nonEmpty[0])).toBe(
        "Stanza one line A\nStanza one line B",
      );
      expect(getNodeText(nonEmpty[1])).toBe("Stanza two");
    }).toPass({ timeout: 5000 });
  });

  test("converts pasted Markdown (plain text and code-editor HTML) into formatted blocks and marks", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    await editor.click();

    const markdownSample = [
      "# Essay Title",
      "",
      "## Section One",
      "",
      "This has **bold**, *italic*, ~~struck~~, `inline`, and ==highlighted== text.",
      "",
      "> A quoted line with *emphasis*.",
      "",
      "- Bullet one",
      "  - Nested bullet",
      "- Bullet two",
      "",
      "1. First step",
      "2. Second step",
      "",
      "---",
    ].join("\n");

    await page.evaluate((md) => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData("text/plain", md);
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, markdownSample);

    await expect(async () => {
      const value = await getEditorValue(page);

      expect(value[0]).toMatchObject({ type: "h1" });
      expect(getNodeText(value[0])).toBe("Essay Title");

      expect(value[1]).toMatchObject({ type: "h2" });
      expect(getNodeText(value[1])).toBe("Section One");

      expect(value[2]).toMatchObject({
        type: "p",
        children: [
          { text: "This has " },
          { text: "bold", bold: true },
          { text: ", " },
          { text: "italic", italic: true },
          { text: ", " },
          { text: "struck", strikethrough: true },
          { text: ", " },
          { text: "inline", code: true },
          { text: ", and " },
          { text: "highlighted", highlight: true },
          { text: " text." },
        ],
      });

      expect(value[3]).toMatchObject({ type: "blockquote" });
      expect(getNodeText(value[3])).toBe("A quoted line with emphasis.");

      expect(value[4]).toMatchObject({
        type: "p",
        indent: 1,
        listStyleType: "disc",
      });
      expect(getNodeText(value[4])).toBe("Bullet one");

      expect(value[5]).toMatchObject({
        type: "p",
        indent: 2,
        listStyleType: "disc",
      });
      expect(getNodeText(value[5])).toBe("Nested bullet");

      expect(value[6]).toMatchObject({
        type: "p",
        indent: 1,
        listStyleType: "disc",
      });
      expect(getNodeText(value[6])).toBe("Bullet two");

      expect(value[7]).toMatchObject({
        type: "p",
        indent: 1,
        listStyleType: "decimal",
      });
      expect(getNodeText(value[7])).toBe("First step");

      expect(value[8]).toMatchObject({
        type: "p",
        indent: 1,
        listStyleType: "decimal",
      });
      expect(getNodeText(value[8])).toBe("Second step");

      expect(value[9]).toMatchObject({ type: "hr" });

      for (const block of value.slice(0, 10)) {
        expect(typeof block.id).toBe("string");
        expect(block.id.length).toBeGreaterThan(0);
      }
    }).toPass({ timeout: 5000 });

    // Reset to an empty document and simulate pasting Markdown from a code
    // editor (VS Code / Cursor) where text/html wraps raw Markdown tokens in
    // styled <div>/<span> elements
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 0 },
      });
    });

    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData(
        "text/html",
        `<meta charset="utf-8"><div style="font-family: Menlo; white-space: pre;"><div><span style="color: #569cd6; font-weight: bold;">### From Editor</span></div><br><div><span>Keep </span><span style="font-weight: bold;">**formatting**</span></div></div>`,
      );
      dt.setData("text/plain", "### From Editor\n\nKeep **formatting**");
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(value[0]).toMatchObject({ type: "h3" });
      expect(getNodeText(value[0])).toBe("From Editor");
      expect(value[1]).toMatchObject({
        type: "p",
        children: [{ text: "Keep " }, { text: "formatting", bold: true }],
      });
    }).toPass({ timeout: 5000 });

    // Pasting inline Markdown mid-paragraph merges formatting inline
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "Hello  world" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 6 },
        focus: { path: [0, 0], offset: 6 },
      });
    });

    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData("text/plain", "**bold** and *italic*");
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(value[0]).toMatchObject({
        type: "p",
        children: [
          { text: "Hello " },
          { text: "bold", bold: true },
          { text: " and " },
          { text: "italic", italic: true },
          { text: " world" },
        ],
      });
    }).toPass({ timeout: 5000 });

    // Pasting Markdown with GFM/Hugo footnotes preserves inline markers, links
    // inside notes, and multi-paragraph continuations (and round-trips cleanly)
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 0 },
      });
    });

    const footnoteSample = [
      "Shipping is only the start.[^1] An MVP is a learning tool.[^mvp]",
      "",
      "## Notes",
      "",
      "[^1]: Related to [AI;DR](https://example.com/aidr) and *stewardship*.",
      "",
      "[^mvp]: First paragraph of a longer note.",
      "",
      "    Second paragraph stays indented under the same note.",
    ].join("\n");

    await page.evaluate((md) => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData("text/plain", md);
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    }, footnoteSample);

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value[0])).toBe(
        "Shipping is only the start.[^1] An MVP is a learning tool.[^mvp]",
      );
      expect(value[1]).toMatchObject({ type: "h2" });
      expect(getNodeText(value[1])).toBe("Notes");
      expect(value[2]).toMatchObject({
        type: "p",
        children: [
          { text: "[^1]: Related to " },
          {
            type: "a",
            url: "https://example.com/aidr",
            children: [{ text: "AI;DR" }],
          },
          { text: " and " },
          { text: "stewardship", italic: true },
          { text: "." },
        ],
      });
      expect(getNodeText(value[3])).toBe(
        "[^mvp]: First paragraph of a longer note.",
      );
      expect(value[4]).toMatchObject({ type: "p", indent: 1 });
      expect(getNodeText(value[4])).toBe(
        "Second paragraph stays indented under the same note.",
      );

      expect(plateDocToMarkdown(value.slice(0, 5)).trim()).toBe(footnoteSample);
    }).toPass({ timeout: 5000 });
  });

  test("creates, edits, and removes hyperlinks via Cmd/Ctrl+K, Markdown typing/pasting, and pasting URLs", async ({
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

    // 3. Typing Markdown link syntax `[label](url)` converts on closing `)`
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 0 },
      });
    });
    await editor.click();
    await page.keyboard.type("See [Wale](https://wale.kuril.in) for more.");

    await expect(
      editor.locator('a[data-link-url="https://wale.kuril.in"]'),
    ).toHaveText("Wale");
    expect(getNodeText((await getEditorValue(page))[0])).toBe(
      "See Wale for more.",
    );

    // 4. Pasting Markdown with links and pasting a URL onto selected text
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 0 },
      });
    });

    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData(
        "text/plain",
        "Check [the **docs**](https://docs.example.com) or https://plain.example.com",
      );
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await expect(
      editor.locator('a[data-link-url="https://docs.example.com"]'),
    ).toHaveText("the docs");
    await expect(
      editor.locator('a[data-link-url="https://plain.example.com"]'),
    ).toHaveText("https://plain.example.com");

    // 5. Pasting a standalone URL over selected text turns that selection into a link
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "Visit our site now" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 6 },
        focus: { path: [0, 0], offset: 14 },
      });
    });

    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const dt = new DataTransfer();
      dt.setData("text/plain", "https://kuril.in");
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertFromPaste",
          dataTransfer: dt,
          bubbles: true,
          cancelable: true,
        }),
      );
    });

    await expect(
      editor.locator('a[data-link-url="https://kuril.in"]'),
    ).toHaveText("our site");
    expect(getNodeText((await getEditorValue(page))[0])).toBe(
      "Visit our site now",
    );

    // 6. Non-inclusive link boundaries: typing at outer edges exits the link,
    //    while typing inside a multi-leaf link stays inside it
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([
        {
          type: "p",
          children: [
            { text: "using " },
            {
              type: "a",
              url: "https://adobe.com",
              children: [{ text: "Photoshop" }],
            },
            { text: "thanks to" },
          ],
        },
      ]);
      // Place caret explicitly at the inside trailing edge of "Photoshop"
      ed.tf.select({
        anchor: { path: [0, 1, 0], offset: 9 },
        focus: { path: [0, 1, 0], offset: 9 },
      });
    });
    await page.keyboard.press("Space");
    await expect(
      editor.locator('a[data-link-url="https://adobe.com"]'),
    ).toHaveText("Photoshop");
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      children: [
        { text: "using " },
        {
          type: "a",
          url: "https://adobe.com",
          children: [{ text: "Photoshop" }],
        },
        { text: " thanks to" },
      ],
    });

    // Backspace deletes just the space, and ArrowRight into the edge still exits on Space
    await page.keyboard.press("Backspace");
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      children: [
        { text: "using " },
        {
          type: "a",
          url: "https://adobe.com",
          children: [{ text: "Photoshop" }],
        },
        { text: "thanks to" },
      ],
    });

    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.select({
        anchor: { path: [0, 1, 0], offset: 8 },
        focus: { path: [0, 1, 0], offset: 8 },
      });
    });
    await page.keyboard.press("ArrowRight");
    await page.keyboard.press("Space");
    await expect(
      editor.locator('a[data-link-url="https://adobe.com"]'),
    ).toHaveText("Photoshop");
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      children: [
        { text: "using " },
        {
          type: "a",
          url: "https://adobe.com",
          children: [{ text: "Photoshop" }],
        },
        { text: " thanks to" },
      ],
    });

    // Typing at the leading outer edge inserts before the link
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.select({
        anchor: { path: [0, 1, 0], offset: 0 },
        focus: { path: [0, 1, 0], offset: 0 },
      });
    });
    await page.keyboard.type("Adobe ");
    await expect(
      editor.locator('a[data-link-url="https://adobe.com"]'),
    ).toHaveText("Photoshop");
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      children: [
        { text: "using Adobe " },
        {
          type: "a",
          url: "https://adobe.com",
          children: [{ text: "Photoshop" }],
        },
        { text: " thanks to" },
      ],
    });

    // Multi-leaf link: internal seam stays inside, outer trailing edge exits
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([
        {
          type: "p",
          children: [
            { text: "using " },
            {
              type: "a",
              url: "https://adobe.com",
              children: [
                { text: "Photo", bold: true },
                { text: "shop" },
              ],
            },
            { text: "thanks to" },
          ],
        },
      ]);
      ed.tf.select({
        anchor: { path: [0, 1, 0], offset: 5 },
        focus: { path: [0, 1, 0], offset: 5 },
      });
    });
    await page.keyboard.press("Space");
    await expect(
      editor.locator('a[data-link-url="https://adobe.com"]'),
    ).toHaveText("Photo shop");

    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.select({
        anchor: { path: [0, 1, 1], offset: 4 },
        focus: { path: [0, 1, 1], offset: 4 },
      });
    });
    await page.keyboard.press("Space");
    await expect(
      editor.locator('a[data-link-url="https://adobe.com"]'),
    ).toHaveText("Photo shop");
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      children: [
        { text: "using " },
        {
          type: "a",
          url: "https://adobe.com",
          children: [
            { text: "Photo ", bold: true },
            { text: "shop" },
          ],
        },
        { text: " thanks to" },
      ],
    });

    // Wrapping a selection that includes a trailing space trims the space out of the link
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "using Photoshop thanks" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 6 },
        focus: { path: [0, 0], offset: 16 }, // "Photoshop "
      });
    });
    await page.keyboard.press(`${mod}+k`);
    await expect(popover).toBeVisible();
    await page.getByTestId("link-url-input").fill("https://adobe.com");
    await page.keyboard.press("Enter");
    await expect(popover).toBeHidden();
    await expect(
      editor.locator('a[data-link-url="https://adobe.com"]'),
    ).toHaveText("Photoshop");
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      children: [
        { text: "using " },
        {
          type: "a",
          url: "https://adobe.com",
          children: [{ text: "Photoshop" }],
        },
        { text: " thanks" },
      ],
    });
  });

  test("supports Notion-style Cmd/Ctrl + Option/Shift + 0..6 block shortcuts", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Convertible line");

    // Option/Alt + 1/2/3 for headings
    await page.keyboard.press(`${mod}+Alt+Digit1`);
    expect((await getEditorValue(page))[0]).toMatchObject({ type: "h1" });

    await page.keyboard.press(`${mod}+Alt+Digit2`);
    expect((await getEditorValue(page))[0]).toMatchObject({ type: "h2" });

    await page.keyboard.press(`${mod}+Alt+Digit3`);
    expect((await getEditorValue(page))[0]).toMatchObject({ type: "h3" });

    // Option/Alt + 5/6 for bulleted and numbered lists
    await page.keyboard.press(`${mod}+Alt+Digit5`);
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      listStyleType: "disc",
    });

    await page.keyboard.press(`${mod}+Alt+Digit6`);
    expect((await getEditorValue(page))[0]).toMatchObject({
      type: "p",
      listStyleType: "decimal",
    });

    // Option/Alt + 0 resets list back to plain text
    await page.keyboard.press(`${mod}+Alt+Digit0`);
    const afterReset = (await getEditorValue(page))[0] as Record<
      string,
      unknown
    >;
    expect(afterReset.type).toBe("p");
    expect(afterReset.listStyleType).toBeUndefined();
    expect(afterReset.indent).toBeUndefined();

    // Shift variant works too (e.g. Shift+1 -> H1, Shift+0 -> plain text)
    await page.keyboard.press(`${mod}+Shift+Digit1`);
    expect((await getEditorValue(page))[0]).toMatchObject({ type: "h1" });

    await page.keyboard.press(`${mod}+Shift+Digit0`);
    expect((await getEditorValue(page))[0]).toMatchObject({ type: "p" });
    expect(getNodeText((await getEditorValue(page))[0])).toBe(
      "Convertible line",
    );
  });

  test("cycles the writing page width between Narrow, Medium, and Full and persists across reloads", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1800, height: 900 });

    const toggle = page.getByTestId("page-width-toggle");
    const paper = page.getByTestId("editor-paper");

    await expect(toggle).toHaveAttribute("data-page-width", "narrow");
    const narrowWidth = (await paper.boundingBox())!.width;

    await toggle.click();
    await expect(toggle).toHaveAttribute("data-page-width", "medium");
    const mediumWidth = (await paper.boundingBox())!.width;
    expect(mediumWidth).toBeGreaterThan(narrowWidth);

    await toggle.click();
    await expect(toggle).toHaveAttribute("data-page-width", "full");
    const fullWidth = (await paper.boundingBox())!.width;
    expect(fullWidth).toBeGreaterThan(mediumWidth);

    // Persists selected width across reload
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(toggle).toHaveAttribute("data-page-width", "full");

    // Cycles cleanly back to Narrow
    await toggle.click();
    await expect(toggle).toHaveAttribute("data-page-width", "narrow");
    const resetWidth = (await paper.boundingBox())!.width;
    expect(resetWidth).toBeLessThan(mediumWidth);
  });

  test("expands the assistant sidebar on wide screens and shrinks to its 360px minimum on narrower screens", async ({
    page,
  }) => {
    const assistant = page.getByTestId("assistant-panel");
    const paper = page.getByTestId("editor-paper");

    // On a tighter desktop viewport, the assistant stays at its 360px minimum.
    await page.setViewportSize({ width: 1280, height: 900 });
    await expect(assistant).toBeVisible();
    expect(Math.round((await assistant.boundingBox())!.width)).toBe(360);

    // On a wide viewport, the assistant expands into surplus canvas space
    // without squeezing the essay paper.
    await page.setViewportSize({ width: 1920, height: 900 });
    const wideAssistantWidth = (await assistant.boundingBox())!.width;
    const widePaperWidth = (await paper.boundingBox())!.width;
    expect(wideAssistantWidth).toBeGreaterThan(500);
    expect(wideAssistantWidth).toBeLessThanOrEqual(640);
    expect(Math.round(widePaperWidth)).toBe(720);

    // Add a comment so the margin comment rail appears alongside the paper.
    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Check the pacing of this opening paragraph.");
    await page.keyboard.press(`${mod}+a`);
    const toolbar = page.getByTestId("floating-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Comment" }).click();
    const draft = page.getByTestId("draft-comment-bubble");
    await expect(draft).toBeVisible();
    await draft.getByLabel("New comment").fill("Tighten this opening");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();
    const commentRail = page.getByTestId("comment-rail");
    await expect(commentRail).toBeVisible();

    // At 1920px with comments open, the assistant still expands well past 360px
    // and sits closer to the comment rail while keeping the paper full-width.
    const wideWithCommentsAssistant = (await assistant.boundingBox())!;
    const railBox = (await commentRail.boundingBox())!;
    const paperWithCommentsBox = (await paper.boundingBox())!;
    expect(wideWithCommentsAssistant.width).toBeGreaterThan(500);
    expect(Math.round(paperWithCommentsBox.width)).toBe(720);
    expect(wideWithCommentsAssistant.x - (railBox.x + railBox.width)).toBeLessThan(90);
    expect(wideWithCommentsAssistant.x - (railBox.x + railBox.width)).toBeGreaterThanOrEqual(24);

    // On a smaller desktop screen with comments open, the assistant shrinks back
    // to its 360px minimum so it doesn't crowd the editor and comments.
    await page.setViewportSize({ width: 1440, height: 900 });
    expect(Math.round((await assistant.boundingBox())!.width)).toBe(360);

    // On compact viewports, opening the assistant still fills the full screen.
    await page.setViewportSize({ width: 768, height: 900 });
    await page.getByRole("button", { name: /assistant panel/i }).click();
    await expect(assistant).toBeVisible();
    expect(Math.round((await assistant.boundingBox())!.width)).toBe(768);
  });

  test("shows an always-visible live and selection-aware word count in the top bar", async ({
    page,
  }) => {
    const wordCount = page.getByTestId("word-count");
    await expect(wordCount).toBeVisible();
    await expect(wordCount).toHaveText("0 words");

    const editor = page.getByTestId("plate-editor");
    await editor.click();
    await page.keyboard.type("Writing one");
    await expect(wordCount).toHaveText("2 words");

    await page.keyboard.press("Enter");
    await page.keyboard.type("short essay—well-crafted");
    await expect(wordCount).toHaveText("5 words");

    // Selecting a subset shows "<selected> / <total> words"
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.focus({
        at: {
          anchor: { path: [0, 0], offset: 0 },
          focus: { path: [0, 0], offset: "Writing one".length },
        },
      });
    });
    await expect(wordCount).toHaveText("2 / 5 words");

    // Collapsing selection returns to total word count
    await page.keyboard.press("ArrowRight");
    await expect(wordCount).toHaveText("5 words");
  });

  test("preserves visible editor selection at full line-box height when focusing the assistant pane and clears it on clicking inside the content pane", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    const paper = page.getByTestId("editor-paper");
    await editor.click();
    await page.keyboard.type(
      "Not only that, but commercial software also has a built-in incentive for product, design and engineering people to keep changing the product. Do more stuff, do more impressive stuff, do very complex stuff, and you might have earned yourself a promotion, or a gig at a competing firm impressed by your accomplishments.",
    );
    await page.keyboard.press("Enter");
    await page.keyboard.type(
      "Often, when interviewing, companies will straight up ask about the most complex solution you have ever had to implement. Talk about perverse incentives. Trimming, maintaining, keeping things intentionally boring leads to career stagnation, while resume-driving development is the way to level up.",
    );

    // Select a multi-line span crossing both paragraphs
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      const p0Text = ed.api.string([0]);
      const p1Text = ed.api.string([1]);
      ed.tf.focus({
        at: {
          anchor: { path: [0, 0], offset: p0Text.indexOf("stuff, and") },
          focus: { path: [1, 0], offset: p1Text.indexOf("level up") },
        },
      });
    });

    // While editor is focused, native ::selection handles painting (no blurred overlay)
    const blurredRects = paper.locator('[data-blurred-selection-rect="true"]');
    await expect(blurredRects).toHaveCount(0);

    // Moving focus to the assistant pane preserves the visual selection highlight
    const assistantInput = page.getByLabel("Message input");
    await assistantInput.click();
    await assistantInput.fill("Tighten this transition.");

    // Every wrapped line in both paragraphs renders at full line-height with
    // seamless line-to-line joins (no shrunk inline-span gaps).
    await expect(async () => {
      expect(await blurredRects.count()).toBeGreaterThanOrEqual(4);
    }).toPass();

    const geometry = await page.evaluate(() => {
      const p0 = document.querySelector('[data-testid="plate-editor"] p')!;
      const lineHeight = parseFloat(getComputedStyle(p0).lineHeight);
      const rects = Array.from(
        document.querySelectorAll('[data-blurred-selection-rect="true"]'),
      ).map((el) => {
        const r = el.getBoundingClientRect();
        return { top: r.top, bottom: r.bottom, height: r.height, width: r.width };
      });
      return { lineHeight, rects };
    });

    for (const rect of geometry.rects) {
      expect(rect.height).toBeGreaterThanOrEqual(geometry.lineHeight - 1.5);
    }

    // Consecutive lines inside the same paragraph must touch with zero gap
    let seamlessJoins = 0;
    for (let i = 0; i < geometry.rects.length - 1; i++) {
      const gap = geometry.rects[i + 1].top - geometry.rects[i].bottom;
      if (gap <= 0.5) seamlessJoins++;
    }
    expect(seamlessJoins).toBeGreaterThanOrEqual(2);

    // Clicking empty canvas inside the content pane clears the selection
    const canvas = page.getByTestId("editor-canvas");
    const canvasBox = (await canvas.boundingBox())!;
    await page.mouse.click(canvasBox.x + 8, canvasBox.y + 8);
    await expect(blurredRects).toHaveCount(0);

    // Re-select, move to assistant again, then click back inside the prose -> clears selection
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.focus({
        at: {
          anchor: { path: [0, 0], offset: 0 },
          focus: { path: [0, 0], offset: 15 },
        },
      });
    });
    await assistantInput.click();
    await expect(blurredRects).toHaveCount(1);

    await editor.locator("p").nth(1).click();
    await expect(blurredRects).toHaveCount(0);
  });

  test("remembers scroll position across reloads, layout changes, and document switches", async ({
    page,
  }) => {
    const longDoc: PlateValue = Array.from({ length: 60 }, (_, i) => ({
      id: `p-${i + 1}`,
      type: "p",
      children: [
        {
          text: `Paragraph ${i + 1}. The quick brown fox jumps over the lazy dog while exploring a long essay in Wale to ensure enough vertical height for scrolling.`,
        },
      ],
    }));

    const longArticle = await seedDocument(longDoc, "Long Essay");
    const shortArticle = await seedDocument(
      [
        {
          id: "short-1",
          type: "p",
          children: [{ text: "Short companion note." }],
        },
      ],
      "Short Note",
    );

    await page.goto(`/d/${longArticle.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const canvas = page.getByTestId("editor-canvas");
    await expect(canvas).toBeVisible();

    const getScrollTop = () =>
      canvas.evaluate((el) => Math.round(el.scrollTop));

    expect(await getScrollTop()).toBe(0);

    // Scroll partway down the article and wait for the debounced save
    const targetScroll = 1400;
    await canvas.evaluate((el, top) => {
      el.scrollTop = top;
    }, targetScroll);
    await expect.poll(getScrollTop).toBeGreaterThanOrEqual(targetScroll - 5);

    // Capture which paragraph sits near the top of the viewport before reload
    const anchorBeforeReload = await canvas.evaluate((el) => {
      const containerTop = el.getBoundingClientRect().top;
      const blocks = Array.from(el.querySelectorAll<HTMLElement>("[data-block-id]"));
      const firstVisible = blocks.find(
        (b) => b.getBoundingClientRect().bottom > containerTop,
      );
      return firstVisible
        ? {
            id: firstVisible.getAttribute("data-block-id"),
            topDelta: Math.round(
              firstVisible.getBoundingClientRect().top - containerTop,
            ),
          }
        : null;
    });
    expect(anchorBeforeReload?.id).toBeTruthy();

    // Wait for the debounced save to land in localStorage, then reload
    await expect
      .poll(() => getSavedScrollTop(page, longArticle.id))
      .toBeGreaterThanOrEqual(targetScroll - 5);
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    // Let post-mount effects settle to verify nothing snaps scroll back to top
    await waitForUiSettled(page);

    expect(Math.abs((await getScrollTop()) - targetScroll)).toBeLessThanOrEqual(
      10,
    );

    const anchorAfterReload = await canvas.evaluate((el, id) => {
      const containerTop = el.getBoundingClientRect().top;
      const block = el.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
      return block
        ? Math.round(block.getBoundingClientRect().top - containerTop)
        : null;
    }, anchorBeforeReload!.id!);
    expect(anchorAfterReload).not.toBeNull();
    expect(
      Math.abs(anchorAfterReload! - anchorBeforeReload!.topDelta),
    ).toBeLessThanOrEqual(10);

    // Reloading a second time without scrolling preserves the same position
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await waitForUiSettled(page);
    expect(Math.abs((await getScrollTop()) - targetScroll)).toBeLessThanOrEqual(
      10,
    );

    // Switching to another doc starts at top, and switching back restores scroll
    await page.getByTestId("file-explorer").getByText("Short Note").click();
    await page.waitForURL(`**/d/${shortArticle.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    expect(await getScrollTop()).toBe(0);

    await page.getByTestId("file-explorer").getByText("Long Essay").click();
    await page.waitForURL(`**/d/${longArticle.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    await waitForUiSettled(page);
    expect(Math.abs((await getScrollTop()) - targetScroll)).toBeLessThanOrEqual(
      10,
    );

    // Switching to Full width (which hydrates after SSR) and immediately
    // reloading without waiting for the debounce timer still keeps the view
    await page.setViewportSize({ width: 1800, height: 900 });
    const widthToggle = page.getByTestId("page-width-toggle");
    await widthToggle.click(); // Medium
    await widthToggle.click(); // Full
    await expect(widthToggle).toHaveAttribute("data-page-width", "full");

    await canvas.evaluate((el) => {
      el.scrollTop = 900;
    });
    const fullWidthAnchor = await canvas.evaluate((el) => {
      const containerTop = el.getBoundingClientRect().top;
      const blocks = Array.from(el.querySelectorAll<HTMLElement>("[data-block-id]"));
      const firstVisible = blocks.find(
        (b) => b.getBoundingClientRect().bottom > containerTop,
      );
      return firstVisible
        ? {
            id: firstVisible.getAttribute("data-block-id"),
            topDelta: Math.round(
              firstVisible.getBoundingClientRect().top - containerTop,
            ),
          }
        : null;
    });
    expect(fullWidthAnchor?.id).toBeTruthy();

    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(widthToggle).toHaveAttribute("data-page-width", "full");
    await waitForUiSettled(page);

    const fullWidthAnchorAfter = await canvas.evaluate((el, id) => {
      const containerTop = el.getBoundingClientRect().top;
      const block = el.querySelector<HTMLElement>(`[data-block-id="${id}"]`);
      return block
        ? Math.round(block.getBoundingClientRect().top - containerTop)
        : null;
    }, fullWidthAnchor!.id!);
    expect(fullWidthAnchorAfter).not.toBeNull();
    expect(
      Math.abs(fullWidthAnchorAfter! - fullWidthAnchor!.topDelta),
    ).toBeLessThanOrEqual(10);

    // Scrolling back to top clears remembered scroll so reload stays at top
    await canvas.evaluate((el) => {
      el.scrollTop = 0;
    });
    await expect.poll(() => getSavedScrollTop(page, longArticle.id)).toBe(0);
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await waitForUiSettled(page);
    expect(await getScrollTop()).toBe(0);
  });

  test("disables browser autocorrect and prevents double-space auto-period substitution", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");
    await expect(editor).toHaveAttribute("autocorrect", "off");
    await expect(editor).toHaveAttribute("autocapitalize", "off");

    await editor.click();

    // 1. Consecutive Space presses insert literal spaces and call preventDefault
    //    on the 2nd+ Space so macOS/browser double-space substitution never triggers
    await page.keyboard.type("Hello");
    await page.evaluate(() => {
      (
        window as unknown as { __spacePrevented?: boolean[] }
      ).__spacePrevented = [];
      window.addEventListener("keydown", (e) => {
        if (e.key === " ") {
          (
            window as unknown as { __spacePrevented?: boolean[] }
          ).__spacePrevented!.push(e.defaultPrevented);
        }
      });
    });

    await page.keyboard.press("Space");
    await page.keyboard.press("Space");
    await page.keyboard.press("Space");

    const spacePrevented = await page.evaluate(
      () =>
        (window as unknown as { __spacePrevented?: boolean[] })
          .__spacePrevented ?? [],
    );
    expect(spacePrevented).toEqual([false, true, true]);
    expect(getNodeText((await getEditorValue(page))[0])).toBe("Hello   ");

    // 2. Fallback: OS `insertReplacementText` replacing trailing `" "` with `". "`
    //    is intercepted and turned into a literal second space
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "Hello " }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 6 },
        focus: { path: [0, 0], offset: 6 },
      });
    });
    await editor.click();
    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      let textNode: Text | null = null;
      while (walker.nextNode()) {
        if (walker.currentNode.textContent === "Hello ") {
          textNode = walker.currentNode as Text;
          break;
        }
      }
      if (!textNode) throw new Error("Expected text node 'Hello '");
      const staticRange = new StaticRange({
        startContainer: textNode,
        startOffset: 5,
        endContainer: textNode,
        endOffset: 6,
      });
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertReplacementText",
          data: ". ",
          targetRanges: [staticRange],
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(getNodeText((await getEditorValue(page))[0])).toBe("Hello  ");

    // 3. Fallback: OS word-level `insertReplacementText` replacing `"Hello "` with `"Hello. "`
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "Hello " }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 6 },
        focus: { path: [0, 0], offset: 6 },
      });
    });
    await editor.click();
    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      const walker = document.createTreeWalker(target, NodeFilter.SHOW_TEXT);
      let textNode: Text | null = null;
      while (walker.nextNode()) {
        if (walker.currentNode.textContent === "Hello ") {
          textNode = walker.currentNode as Text;
          break;
        }
      }
      if (!textNode) throw new Error("Expected text node 'Hello '");
      const staticRange = new StaticRange({
        startContainer: textNode,
        startOffset: 0,
        endContainer: textNode,
        endOffset: 6,
      });
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertReplacementText",
          data: "Hello. ",
          targetRanges: [staticRange],
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(getNodeText((await getEditorValue(page))[0])).toBe("Hello  ");

    // 4. Fallback: 2-step OS sequence (`deleteContentBackward` on space + `insertText(". ")`)
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "Hello " }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 6 },
        focus: { path: [0, 0], offset: 6 },
      });
    });
    await page.evaluate(() => {
      const target = document.querySelector('[data-testid="plate-editor"]')!;
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "deleteContentBackward",
          bubbles: true,
          cancelable: true,
        }),
      );
      target.dispatchEvent(
        new InputEvent("beforeinput", {
          inputType: "insertText",
          data: ". ",
          bubbles: true,
          cancelable: true,
        }),
      );
    });
    expect(getNodeText((await getEditorValue(page))[0])).toBe("Hello  ");

    // 5. Explicitly typing a real period followed by space still works normally
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([{ type: "p", children: [{ text: "" }] }]);
      ed.tf.select({
        anchor: { path: [0, 0], offset: 0 },
        focus: { path: [0, 0], offset: 0 },
      });
    });
    await editor.click();
    await page.keyboard.type("Hello. World");
    expect(getNodeText((await getEditorValue(page))[0])).toBe("Hello. World");
  });

  test("removes emptied blockquote on Cmd/Ctrl+X while preserving partial cuts, clipboard, and undo", async ({
    page,
  }) => {
    const editor = page.getByTestId("plate-editor");

    // 1. Cutting all text inside a blockquote between two paragraphs removes the quote cleanly
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([
        { type: "p", children: [{ text: "Paragraph before." }] },
        {
          type: "blockquote",
          children: [{ type: "p", children: [{ text: "Quoted passage." }] }],
        },
        { type: "p", children: [{ text: "Paragraph after." }] },
      ]);
      ed.tf.focus();
      ed.tf.select({
        anchor: { path: [1, 0, 0], offset: 0 },
        focus: { path: [1, 0, 0], offset: "Quoted passage.".length },
      });
    });
    await expect(editor).toContainText("Quoted passage.");

    await page.keyboard.press(`${mod}+x`);

    const afterCut = await getEditorValue(page);
    expect(afterCut.map((b) => b.type)).toEqual(["p", "p"]);
    expect(afterCut.map((b) => getNodeText(b))).toEqual([
      "Paragraph before.",
      "Paragraph after.",
    ]);

    // Cursor lands cleanly at the start of the following paragraph
    const selectionAfterCut = await page.evaluate(
      () => window.waleEditor?.selection,
    );
    expect(selectionAfterCut).toEqual({
      anchor: { path: [1, 0], offset: 0 },
      focus: { path: [1, 0], offset: 0 },
    });

    // Undo restores the blockquote in a single step
    await page.keyboard.press(`${mod}+z`);
    const afterUndo = await getEditorValue(page);
    expect(afterUndo.map((b) => b.type)).toEqual(["p", "blockquote", "p"]);
    expect(getNodeText(afterUndo[1])).toBe("Quoted passage.");

    // Pasting the cut quote at the end confirms the clipboard captured the quote
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.focus();
      ed.tf.select({
        anchor: { path: [2, 0], offset: "Paragraph after.".length },
        focus: { path: [2, 0], offset: "Paragraph after.".length },
      });
    });
    await page.keyboard.press("Enter");
    await page.keyboard.press(`${mod}+v`);
    const afterPaste = await getEditorValue(page);
    expect(afterPaste.some((b) => getNodeText(b).includes("Quoted passage."))).toBe(true);

    // 2. Cutting with a triple-click-style hanging selection onto the next block also leaves no remnant
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([
        { type: "p", children: [{ text: "Paragraph before." }] },
        {
          type: "blockquote",
          children: [{ type: "p", children: [{ text: "Hanging quote." }] }],
        },
        { type: "p", children: [{ text: "Paragraph after." }] },
      ]);
      ed.tf.focus();
      ed.tf.select({
        anchor: { path: [1, 0, 0], offset: 0 },
        focus: { path: [2, 0], offset: 0 },
      });
    });
    await expect(editor).toContainText("Hanging quote.");
    await page.keyboard.press(`${mod}+x`);
    const afterHangingCut = await getEditorValue(page);
    expect(afterHangingCut.map((b) => b.type)).toEqual(["p", "p"]);
    expect(afterHangingCut.map((b) => getNodeText(b))).toEqual([
      "Paragraph before.",
      "Paragraph after.",
    ]);

    // 3. Cutting a partial selection inside a blockquote keeps the quote intact
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([
        { type: "p", children: [{ text: "Paragraph before." }] },
        {
          type: "blockquote",
          children: [{ type: "p", children: [{ text: "Quoted passage." }] }],
        },
        { type: "p", children: [{ text: "Paragraph after." }] },
      ]);
      ed.tf.focus();
      ed.tf.select({
        anchor: { path: [1, 0, 0], offset: 0 },
        focus: { path: [1, 0, 0], offset: "Quoted ".length },
      });
    });
    await expect(editor).toContainText("Quoted passage.");

    await page.keyboard.press(`${mod}+x`);

    const afterPartialCut = await getEditorValue(page);
    expect(afterPartialCut.map((b) => b.type)).toEqual(["p", "blockquote", "p"]);
    expect(getNodeText(afterPartialCut[1])).toBe("passage.");

    // 4. Cutting all text when a blockquote is the only block resets to an empty paragraph
    await page.evaluate(() => {
      const ed = window.waleEditor!;
      ed.tf.setValue([
        {
          type: "blockquote",
          children: [{ type: "p", children: [{ text: "Solo quote" }] }],
        },
      ]);
      ed.tf.focus();
      ed.tf.select({
        anchor: { path: [0, 0, 0], offset: 0 },
        focus: { path: [0, 0, 0], offset: "Solo quote".length },
      });
    });
    await expect(editor).toContainText("Solo quote");

    await page.keyboard.press(`${mod}+x`);

    const afterSoloCut = await getEditorValue(page);
    expect(afterSoloCut.every((b) => b.type === "p")).toBe(true);
    expect(getNodeText(afterSoloCut[0])).toBe("");
    await expect(editor.locator("blockquote")).toHaveCount(0);
  });
});
