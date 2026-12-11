import { test, expect, type Page } from "./helpers/test";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  getNodeText,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

async function selectSubstring(page: Page, target: string) {
  await page.evaluate((needle) => {
    const editor = window.waleEditor;
    if (!editor) throw new Error("Editor not mounted");
    for (let blockIdx = 0; blockIdx < editor.children.length; blockIdx++) {
      const block = editor.children[blockIdx] as {
        children?: Array<{ text?: string }>;
      };
      const leaves = block.children ?? [];
      for (let leafIdx = 0; leafIdx < leaves.length; leafIdx++) {
        const text = leaves[leafIdx]?.text ?? "";
        const start = text.indexOf(needle);
        if (start !== -1) {
          editor.tf.focus({
            at: {
              anchor: { path: [blockIdx, leafIdx], offset: start },
              focus: { path: [blockIdx, leafIdx], offset: start + needle.length },
            },
          });
          return;
        }
      }
    }
    throw new Error(`Substring not found: ${needle}`);
  }, target);
}

async function getEditorValue(page: Page): Promise<PlateValue> {
  return page.evaluate(
    () => (window.waleEditor?.children ?? []) as PlateValue,
  );
}

test.describe("Inline Comments", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("creates a margin comment without auto-reply, tracks vertical position, and lets Wale edit + undo", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [{ text: "Opening paragraph for vertical spacing." }],
        },
        {
          id: "b2",
          type: "p",
          children: [
            { text: "This sentence has a very wordy phrase inside it." },
          ],
        },
      ],
      "Essay With Comments",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Select a phrase and click Comment from the floating toolbar
    await selectSubstring(page, "very wordy phrase");
    const toolbar = page.getByTestId("floating-toolbar");
    await expect(toolbar).toBeVisible();
    await toolbar.getByRole("button", { name: "Comment" }).click();

    const draftBubble = page.getByTestId("draft-comment-bubble");
    await expect(draftBubble).toBeVisible();
    await expect(draftBubble.getByLabel("New comment")).toBeFocused();
    await page.keyboard.type("Replace this with crisp prose");
    await draftBubble
      .getByRole("button", { name: "Comment", exact: true })
      .click();

    // Margin bubble appears, does NOT auto-reply, and aligns near the anchor
    const rail = page.getByTestId("comment-rail");
    await expect(rail).toBeVisible();
    const bubble = rail.locator('[data-testid^="comment-bubble-"]').first();
    await expect(bubble).toBeVisible();
    await expect(bubble).toContainText("Replace this with crisp prose");
    await expect(bubble).not.toContainText("Edited highlighted text");
    await expect(bubble).not.toContainText("I updated");

    const anchorBox = await page
      .locator("[data-comment-id]")
      .first()
      .boundingBox();
    const bubbleBox = await bubble.boundingBox();
    expect(anchorBox).not.toBeNull();
    expect(bubbleBox).not.toBeNull();
    expect(Math.abs((bubbleBox?.y ?? 0) - (anchorBox?.y ?? 0))).toBeLessThan(
      32,
    );

    // Explicitly click "Ask Wale" -> applies replacement immediately and keeps user origin
    await bubble.getByRole("button", { name: "Ask Wale" }).click();
    await expect(bubble).toContainText("Edited highlighted text", {
      timeout: 10_000,
    });
    await expect(bubble).toHaveAttribute("data-comment-origin", "user");
    await expect(page.locator("[data-comment-id]").first()).toHaveAttribute(
      "data-comment-origin",
      "user",
    );

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value[1])).toBe(
        "This sentence has a crisp prose inside it.",
      );
    }).toPass({ timeout: 5000 });

    // One-click Undo restores the previous text while keeping the comment intact
    await bubble.getByRole("button", { name: "Undo" }).click();
    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value[1])).toBe(
        "This sentence has a very wordy phrase inside it.",
      );
    }).toPass({ timeout: 5000 });
    await expect(bubble).toBeVisible();

    // Once Wale has joined the thread, the separate "Ask Wale" button is gone
    // and pressing Enter in the reply input sends directly to Wale
    await expect(
      bubble.getByRole("button", { name: /Ask Wale/i }),
    ).toHaveCount(0);
    const replyInput = bubble.getByLabel("Reply to comment");
    await replyInput.fill("Replace this with clean phrasing");
    await replyInput.press("Enter");
    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value[1])).toBe(
        "This sentence has a clean phrasing inside it.",
      );
    }).toPass({ timeout: 10_000 });
  });
});

test.describe("Portrait editor", () => {
  test.use({ viewport: { width: 440, height: 956 }, isMobile: true, hasTouch: true });

  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("keeps prose full width while switching panels and commenting by touch", async ({ page }) => {
    const doc = await seedDocument(
      [{ id: "intro", type: "p", children: [{ text: "A very wordy introduction." }] }],
      "A long document title that should leave room for the controls",
    );
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const files = page.getByTestId("file-explorer");
    const assistant = page.getByTestId("assistant-panel-header");
    const paper = page.getByTestId("editor-paper");
    await expect(files).toBeHidden();
    await expect(assistant).toBeHidden();
    await expect(paper).toHaveCSS("width", "440px");
    await page.getByLabel("Toggle documents panel").tap();
    await expect(files).toBeVisible();
    await page.getByLabel("Toggle assistant panel").tap();
    await expect(files).toBeHidden();
    await expect(assistant).toBeVisible();
    await page.getByLabel("Toggle assistant panel").tap();

    await selectSubstring(page, "very wordy");
    await expect(page.getByTestId("floating-toolbar")).toBeVisible();
    await page.getByTestId("floating-toolbar").getByLabel("Comment").tap();
    await page.getByLabel("New comment").fill("Can we shorten this?");
    await expect(page.getByTestId("floating-toolbar")).toBeHidden();
    await page.getByTestId("draft-comment-bubble")
      .getByRole("button", { name: "Comment", exact: true }).tap();
    const rail = page.getByTestId("comment-rail");
    const thread = rail.locator('[data-testid^="comment-bubble-"]').first();
    await expect(thread).toContainText("Can we shorten this?");
    await page.getByLabel("Close comments").tap();
    await expect(rail).toBeHidden();
    await expect(paper).toHaveCSS("width", "440px");
    await page.locator("[data-comment-id]").first().tap();
    await expect(rail).toContainText("very wordy");
    await page.getByLabel("Reply to comment").fill("Try a shorter opening.");
    await page.getByLabel("Send reply").tap();
    await expect(thread).toContainText("Try a shorter opening.");
    await expect(rail).toBeVisible();
    await page.getByLabel("Close comments").tap();
    await page.getByLabel("Comments (1)").tap();
    await expect(rail).toBeVisible();

    // Returning to laptop width restores the two independent sidebars.
    await page.setViewportSize({ width: 1440, height: 900 });
    await expect(files).toBeVisible();
    await expect(assistant).toBeVisible();
    await expect(rail).toHaveCSS("width", "260px");
  });
});
