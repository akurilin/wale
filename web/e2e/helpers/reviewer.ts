import { expect, type Page } from "@playwright/test";

/**
 * Programmatically selects a substring inside the read-only Plate editor DOM
 * (triggering `selectionchange` + `mouseup` just like a mouse drag).
 */
export async function selectReadOnlyText(page: Page, targetText: string) {
  const selected = await page.evaluate((needle) => {
    const editor = document.querySelector('[data-testid="readonly-plate-editor"]');
    if (!editor) return false;

    const walker = document.createTreeWalker(editor, NodeFilter.SHOW_TEXT);
    let node: Node | null;
    while ((node = walker.nextNode())) {
      const value = node.nodeValue ?? "";
      const idx = value.indexOf(needle);
      if (idx !== -1) {
        const range = document.createRange();
        range.setStart(node, idx);
        range.setEnd(node, idx + needle.length);
        const sel = window.getSelection();
        if (!sel) return false;
        sel.removeAllRanges();
        sel.addRange(range);
        document.dispatchEvent(new Event("selectionchange"));
        document.dispatchEvent(new MouseEvent("mouseup", { bubbles: true }));
        return true;
      }
    }
    return false;
  }, targetText);

  expect(selected, `Could not find "${targetText}" in read-only editor`).toBe(
    true,
  );
}

/** Highlights a passage in the reviewer view and leaves a margin comment. */
export async function leaveReviewerComment(page: Page, passage: string, body: string) {
  const bubbles = page.locator('[data-testid^="feedback-bubble-"]');
  const before = await bubbles.count();
  await selectReadOnlyText(page, passage);
  await page.getByTestId("reviewer-comment-pill").click();
  await page.getByTestId("feedback-draft-bubble").locator("textarea").fill(body);
  await page.getByTestId("feedback-draft-submit").click();
  await expect(bubbles).toHaveCount(before + 1);
}
