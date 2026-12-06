import { expect, test, type Page } from "@playwright/test";
import {
  resetTemporaryDocuments,
  seedDocument,
  readStoredDocument,
} from "./helpers/storage";

/**
 * Programmatically selects a substring inside the read-only Plate editor DOM
 * (triggering `selectionchange` + `mouseup` just like a mouse drag).
 */
async function selectReadOnlyText(page: Page, targetText: string) {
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

test.describe("Reviewers Share Links & Per-Article Feedback Review", () => {
  test.afterEach(async () => {
    await resetTemporaryDocuments();
  });

  test("locks a frozen snapshot, isolates reviewers (including emoji surrogate offsets and denied cross-reviewer mutations), supports owner multi-reviewer triage on /d/[docId]/feedback, and handles deletion/revocation cleanly", async ({
    page,
    browser,
  }) => {
    // 31 ASCII chars after an emoji tests that the 32-code-unit prefix context
    // snaps to whole Unicode code points instead of producing an unpaired surrogate.
    const emojiPrefixed = "🚀1234567890123456789012345678901Original opening sentence with ";

    const doc = await seedDocument(
      [
        {
          id: "p_intro",
          type: "p",
          children: [
            { text: emojiPrefixed },
            {
              type: "a",
              url: "https://example.com/ref",
              children: [{ text: "a reference link" }],
            },
            { text: " and " },
            {
              text: "private noted phrase",
              comment: true,
              comment_c_priv1: true,
            },
            { text: "." },
          ],
        },
        {
          id: "bq_1",
          type: "blockquote",
          children: [
            {
              type: "p",
              children: [{ text: "A memorable pull quote for reviewers." }],
            },
          ],
        },
      ],
      "Essay Draft One",
    );

    // 1. Owner opens editor, creates a locked review link, then edits the live draft
    await page.goto(`/d/${doc.id}?tmp=true`);
    await page.waitForFunction(() => !!window.waleEditor);

    await page.getByTestId("share-button").click();
    await expect(page.getByTestId("share-links-modal")).toBeVisible();

    await page
      .getByTestId("share-link-label-input")
      .fill("Draft 1 — External Review");
    await page.getByTestId("create-share-link-button").click();

    const urlCode = page.locator('[data-testid^="share-link-url-"]').first();
    await expect(urlCode).toBeVisible();
    const shareUrl = (await urlCode.textContent())?.trim() ?? "";
    expect(shareUrl).toMatch(/\/s\/[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{24}$/);
    const sharePath = new URL(shareUrl).pathname;
    const shareToken = sharePath.replace(/^\/s\//, "");

    await page.keyboard.press("Escape");

    // Owner now edits the live document AFTER locking the snapshot
    await page.locator('[data-testid="plate-editor"]').click();
    await page.keyboard.press("Meta+End");
    await page.keyboard.type(" LIVE_ONLY_POST_SNAPSHOT_EDIT");
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 10_000,
    });

    const liveDocBeforeReviewers = JSON.stringify(
      await readStoredDocument(doc.id),
    );

    // 2. Anonymous Reviewer A ("Phil") opens the frozen link in an isolated context
    const philContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const philPage = await philContext.newPage();

    const shareRes = await philPage.goto(sharePath);
    expect(shareRes?.status()).toBe(200);
    await expect(philPage).toHaveTitle("Shared draft — Wale");
    expect(shareRes?.headers()["referrer-policy"]).toBe("same-origin");
    expect(shareRes?.headers()["x-robots-tag"]).toContain("noindex");

    const philEditor = philPage.getByTestId("readonly-plate-editor");
    await expect(philEditor).toContainText("Original opening sentence");
    await expect(philEditor).not.toContainText("LIVE_ONLY_POST_SNAPSHOT_EDIT");
    await expect(philEditor).toHaveAttribute("contenteditable", "false");
    await expect(philEditor.locator("[data-comment-id]")).toHaveCount(0);

    // Unauthenticated reviewer cannot access private owner APIs
    const unauthorizedRes = await philContext.request.get(
      `/api/document?id=${doc.id}&tmp=true`,
    );
    expect(unauthorizedRes.status()).toBe(401);

    // Phil identifies himself without creating an account
    await expect(philPage.getByTestId("reviewer-identity-modal")).toBeVisible();
    await philPage.getByTestId("reviewer-name-input").fill("Phil");
    await philPage.getByTestId("reviewer-identity-submit").click();
    await expect(philPage.getByTestId("reviewer-identity-chip")).toContainText(
      "Reviewing as Phil",
    );

    // Phil selects text 31 ASCII chars after an emoji and leaves a comment (surrogate-pair safe)
    await selectReadOnlyText(philPage, "Original opening sentence");
    await philPage.getByTestId("reviewer-comment-pill").click();
    const draftBubble = philPage.getByTestId("feedback-draft-bubble");
    await expect(draftBubble).toBeVisible();
    await draftBubble
      .locator("textarea")
      .fill("Tighten this opening sentence.");
    await philPage.getByTestId("feedback-draft-submit").click();

    const philBubble = philPage
      .locator('[data-testid^="feedback-bubble-"]')
      .first();
    await expect(philBubble).toBeVisible();
    await expect(philBubble).toContainText("Tighten this opening sentence.");
    const philCommentId = (
      await philBubble.getAttribute("data-testid")
    )?.replace("feedback-bubble-", "");
    expect(philCommentId).toMatch(/^rc_/);

    // Reloading preserves Phil's identity and isolated comment
    await philPage.reload();
    await expect(philPage.getByTestId("reviewer-identity-chip")).toContainText(
      "Reviewing as Phil",
    );
    await expect(
      philPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(1);

    // 3. Anonymous Reviewer B ("Sarah") opens the EXACT SAME share link
    const sarahContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const sarahPage = await sarahContext.newPage();
    await sarahPage.goto(sharePath);

    await expect(
      sarahPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(0);

    await sarahPage.getByTestId("reviewer-name-input").fill("Sarah");
    await sarahPage.getByTestId("reviewer-identity-submit").click();
    await expect(sarahPage.getByTestId("reviewer-identity-chip")).toContainText(
      "Reviewing as Sarah",
    );
    await expect(
      sarahPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(0);

    // Sarah cannot mutate Phil's comment even if she knows its ID
    const crossReviewerPatch = await sarahContext.request.patch(
      `/api/share/${shareToken}/comments/${philCommentId}`,
      {
        headers: { origin: new URL(shareUrl).origin },
        data: { message: "Forged reply" },
      },
    );
    expect(crossReviewerPatch.status()).toBe(404);

    // Sarah comments inside the blockquote
    await selectReadOnlyText(sarahPage, "memorable pull quote");
    await sarahPage.getByTestId("reviewer-comment-pill").click();
    await sarahPage
      .getByTestId("feedback-draft-bubble")
      .locator("textarea")
      .fill("Love this pull quote!");
    await sarahPage.getByTestId("feedback-draft-submit").click();
    const sarahBubble = sarahPage
      .locator('[data-testid^="feedback-bubble-"]')
      .first();
    await expect(sarahBubble).toBeVisible();
    const sarahCommentId = (
      await sarahBubble.getAttribute("data-testid")
    )?.replace("feedback-bubble-", "");
    expect(sarahCommentId).toMatch(/^rc_/);

    await expect(sarahPage.getByTestId("feedback-rail")).toContainText(
      "Love this pull quote!",
    );
    await expect(sarahPage.getByTestId("feedback-rail")).not.toContainText(
      "Tighten this opening sentence.",
    );

    // Phil reloads and still sees ONLY his own comment (never Sarah's)
    await philPage.reload();
    await expect(
      philPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(1);
    await expect(philPage.getByTestId("feedback-rail")).not.toContainText(
      "Love this pull quote!",
    );

    // 4. Owner sees the feedback badge in the editor and opens /d/[docId]/feedback
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("feedback-count-badge")).toHaveText("2");

    await page.getByTestId("feedback-button").click();
    await expect(page).toHaveURL(
      new RegExp(`/d/${doc.id}/feedback\\?tmp=true`),
    );

    const philFilter = page.locator('[data-participant-name="Phil"]');
    const sarahFilter = page.locator('[data-participant-name="Sarah"]');
    await expect(philFilter).toBeVisible();
    await expect(sarahFilter).toBeVisible();
    await expect(
      page.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(2);

    // Filtering by Phil shows only Phil's thread
    await philFilter.click();
    await expect(
      page.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(1);
    await expect(page.getByTestId("feedback-rail")).toContainText(
      "Tighten this opening sentence.",
    );

    // Owner sends a private reply to Phil and resolves Phil's thread
    const ownerPhilBubble = page.getByTestId(`feedback-bubble-${philCommentId}`);
    await ownerPhilBubble.click();
    await page
      .getByTestId(`feedback-reply-input-${philCommentId}`)
      .fill("Good catch, Phil — tightened!");
    await page.getByTestId(`feedback-reply-send-${philCommentId}`).click();
    await expect(ownerPhilBubble).toContainText("Good catch, Phil — tightened!");

    await page.getByTestId(`feedback-resolve-${philCommentId}`).click();
    await expect(
      page.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(0);

    // 5. Phil reloads, sees resolved reply, and replies to reopen it for the owner
    await philPage.reload();
    await expect(philPage.getByTestId("resolved-feedback-toggle")).toContainText(
      "Resolved by author (1)",
    );
    await philPage.getByTestId("resolved-feedback-toggle").click();
    await expect(philPage.getByTestId("resolved-feedback-section")).toContainText(
      "Good catch, Phil — tightened!",
    );

    // Phil replies on the resolved thread -> automatically reopens back into Open
    await philPage.getByTestId(`feedback-bubble-${philCommentId}`).click();
    await philPage
      .getByTestId(`feedback-reply-input-${philCommentId}`)
      .fill("One more tiny note!");
    await philPage.getByTestId(`feedback-reply-send-${philCommentId}`).click();
    await expect(
      philPage.getByTestId("resolved-feedback-section"),
    ).toHaveCount(0);
    await expect(
      philPage.getByTestId(`feedback-bubble-${philCommentId}`),
    ).toContainText("One more tiny note!");

    // 6. Owner deletes Sarah's thread (two-step confirm); Sarah replying gets a
    //    missing-comment error (NOT a false "revoked" banner) and keeps her typed text
    await page.getByTestId("participant-filter-all").click();
    await expect(
      page.getByTestId(`feedback-bubble-${sarahCommentId}`),
    ).toBeVisible();
    await page.getByTestId(`feedback-delete-${sarahCommentId}`).click();
    await page.getByTestId(`feedback-delete-confirm-${sarahCommentId}`).click();
    await expect(
      page.getByTestId(`feedback-bubble-${sarahCommentId}`),
    ).toHaveCount(0);

    await sarahPage.getByTestId(`feedback-bubble-${sarahCommentId}`).click();
    await sarahPage
      .getByTestId(`feedback-reply-input-${sarahCommentId}`)
      .fill("Draft reply after owner deleted thread");
    await sarahPage.getByTestId(`feedback-reply-send-${sarahCommentId}`).click();
    await expect(sarahPage.getByTestId("reviewer-action-error")).toContainText(
      "removed by the author",
    );
    await expect(sarahPage.getByTestId("revoked-banner")).toHaveCount(0);

    // 7. Owner revokes the share link (two-step confirm) -> reviewers get 404,
    //    owner keeps feedback with replies disabled
    await page.getByTestId("feedback-manage-links-button").click();
    await page.locator('[data-testid^="revoke-share-link-"]').first().click();
    await page
      .locator('[data-testid^="revoke-share-link-confirm-"]')
      .first()
      .click();
    await expect(
      page.locator('[data-testid^="share-link-item-"]').first(),
    ).toHaveAttribute("data-revoked", "true");
    await page.keyboard.press("Escape");

    const revokedRes = await philPage.goto(sharePath);
    expect(revokedRes?.status()).toBe(404);

    // Owner still sees Phil's reopened thread, now with replies disabled
    await page.getByTestId("status-filter-all").click();
    await expect(
      page.getByTestId(`feedback-bubble-${philCommentId}`),
    ).toContainText("Link revoked — replies disabled");

    // 8. Owner permanently deletes the past review (two-step confirm)
    await page.getByTestId("feedback-manage-links-button").click();
    await page.locator('[data-testid^="delete-share-link-"]').first().click();
    await page
      .locator('[data-testid^="delete-share-link-confirm-"]')
      .first()
      .click();
    await expect(
      page.locator('[data-testid^="share-link-item-"]'),
    ).toHaveCount(0);
    await page.keyboard.press("Escape");
    await expect(
      page.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(0);

    // Live document was never mutated by reviewer activity
    const liveDocAfterReviewers = JSON.stringify(
      await readStoredDocument(doc.id),
    );
    expect(liveDocAfterReviewers).toBe(liveDocBeforeReviewers);

    await philContext.close();
    await sarahContext.close();
  });
});
