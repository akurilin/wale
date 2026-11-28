import { test, expect, type Page } from "@playwright/test";
import os from "os";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  getNodeText,
  resetTemporaryDocuments,
  seedDocument,
} from "./helpers/storage";

const mod = os.platform() === "darwin" ? "Meta" : "Control";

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
    await resetTemporaryDocuments();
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

    await page.goto(`/?doc=${doc.id}&tmp=true`);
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

    // Explicitly click "Ask Wale" -> applies replacement immediately
    await bubble.getByRole("button", { name: "Ask Wale" }).click();
    await expect(bubble).toContainText("Edited highlighted text", {
      timeout: 10_000,
    });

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
  });

  test("handles boundary typing, full deletion, and Cmd+Z comment recovery", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [{ text: "Alpha target omega." }],
        },
      ],
      "Corner Cases",
    );

    await page.goto(`/?doc=${doc.id}&tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Comment on "target"
    await selectSubstring(page, "target");
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();
    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill("Check this word");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    const bubble = page
      .getByTestId("comment-rail")
      .locator('[data-testid^="comment-bubble-"]')
      .first();
    await expect(bubble).toBeVisible();

    // 1. Typing strictly inside "target" expands the commented text
    await page.getByTestId("plate-editor").click();
    await page.evaluate(() => {
      const editor = window.waleEditor!;
      const leafIndex = (
        editor.children[0] as { children: Array<{ text: string }> }
      ).children.findIndex((c) => c.text === "target");
      editor.tf.focus({
        at: {
          anchor: { path: [0, leafIndex], offset: 3 },
          focus: { path: [0, leafIndex], offset: 3 },
        },
      });
    });
    await page.keyboard.type("XX");
    await expect(page.locator("[data-comment-id]").first()).toContainText(
      "tarXXget",
    );

    // 2. Typing at the trailing outer edge does NOT bleed yellow highlight
    await page.evaluate(() => {
      const editor = window.waleEditor!;
      const leafIndex = (
        editor.children[0] as { children: Array<{ text: string }> }
      ).children.findIndex((c) => c.text === "tarXXget");
      editor.tf.select({
        anchor: { path: [0, leafIndex], offset: "tarXXget".length },
        focus: { path: [0, leafIndex], offset: "tarXXget".length },
      });
    });
    await page.waitForFunction(
      () => window.getSelection()?.anchorOffset === "tarXXget".length,
    );
    await page.keyboard.type(" trailing");
    await expect(page.locator("[data-comment-id]").first()).toHaveText(
      "tarXXget",
    );

    // 3. Deleting the entire commented text hides the bubble immediately
    await selectSubstring(page, "tarXXget");
    await page.keyboard.press("Backspace");
    await expect(bubble).not.toBeVisible();

    // 4. Cmd+Z restores both the text AND the yellow comment bubble
    await page.keyboard.press(`${mod}+z`);
    await expect(bubble).toBeVisible();
    await expect(page.locator("[data-comment-id]").first()).toHaveText(
      "tarXXget",
    );
  });
});
