import { expect, test, type Page } from "@playwright/test";
import {
  resetTestDatabase,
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
    await resetTestDatabase();
  });

  test("stays live until first comment locks the snapshot, isolates reviewers (including emoji surrogate offsets and denied cross-reviewer mutations), supports owner multi-reviewer triage on /d/[docId]/feedback, and handles deletion/revocation cleanly", async ({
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

    // 1. Owner opens editor, creates a live review link, then edits BEFORE any comment
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await page.getByTestId("share-button").click();
    await expect(page.getByTestId("share-links-modal")).toBeVisible();

    await page
      .getByTestId("share-link-label-input")
      .fill("Draft 1 — External Review");
    await page.getByTestId("create-share-link-button").click();

    const firstLinkItem = page.locator('[data-testid^="share-link-item-"]').first();
    await expect(firstLinkItem).toHaveAttribute("data-locked", "false");

    const urlCode = page.locator('[data-testid^="share-link-url-"]').first();
    await expect(urlCode).toBeVisible();
    const shareUrl = (await urlCode.textContent())?.trim() ?? "";
    expect(shareUrl).toMatch(/\/s\/[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{24}$/);
    const sharePath = new URL(shareUrl).pathname;
    const shareToken = sharePath.replace(/^\/s\//, "");

    await page.keyboard.press("Escape");

    // Owner edits the live document BEFORE any reviewer comments -> reviewers MUST see this edit
    await page.locator('[data-testid="plate-editor"]').click();
    await page.keyboard.press("Meta+End");
    await page.keyboard.type(" LIVE_PRE_LOCK_EDIT");
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 10_000,
    });

    // 2. Anonymous Reviewer A ("Phil") opens the live link in an isolated context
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
    await expect(philEditor).toContainText("LIVE_PRE_LOCK_EDIT");
    await expect(philEditor).toHaveAttribute("contenteditable", "false");
    await expect(philEditor.locator("[data-comment-id]")).toHaveCount(0);
    await expect(philPage.getByTestId("snapshot-locked-badge")).toHaveAttribute(
      "data-locked",
      "false",
    );

    // Unauthenticated reviewer cannot access private owner APIs
    const unauthorizedRes = await philContext.request.get(
      `/api/document?id=${doc.id}`,
    );
    expect(unauthorizedRes.status()).toBe(401);

    // Phil identifies himself without creating an account
    await expect(philPage.getByTestId("reviewer-identity-modal")).toBeVisible();
    await philPage.getByTestId("reviewer-name-input").fill("Phil");
    await philPage.getByTestId("reviewer-identity-submit").click();
    await expect(philPage.getByTestId("reviewer-identity-chip")).toContainText(
      "Reviewing as Phil",
    );

    // Phil selects text 31 ASCII chars after an emoji and leaves the first comment -> locks snapshot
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
    await expect(philPage.getByTestId("snapshot-locked-badge")).toHaveAttribute(
      "data-locked",
      "true",
    );
    const philCommentId = (
      await philBubble.getAttribute("data-testid")
    )?.replace("feedback-bubble-", "");
    expect(philCommentId).toMatch(/^rc_/);

    // Owner now edits the live document AFTER Phil's first comment locked the snapshot
    await page.locator('[data-testid="plate-editor"]').click();
    await page.keyboard.press("Meta+End");
    await page.keyboard.type(" LIVE_ONLY_POST_LOCK_EDIT");
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 10_000,
    });

    const liveDocBeforeReviewers = JSON.stringify(
      await readStoredDocument(doc.id),
    );

    // Reloading preserves Phil's identity, isolated comment, and locked prose (no post-lock edit)
    await philPage.reload();
    await expect(philPage.getByTestId("reviewer-identity-chip")).toContainText(
      "Reviewing as Phil",
    );
    await expect(philPage.getByTestId("readonly-plate-editor")).toContainText(
      "LIVE_PRE_LOCK_EDIT",
    );
    await expect(
      philPage.getByTestId("readonly-plate-editor"),
    ).not.toContainText("LIVE_ONLY_POST_LOCK_EDIT");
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
      new RegExp(`/d/${doc.id}/feedback`),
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

    // 4b. Export / copy review comments (including resolved) while status filter is still "Open"
    await page
      .context()
      .grantPermissions(["clipboard-read", "clipboard-write"]);
    await page.getByTestId("feedback-copy-comments-button").click();
    await expect(page.getByTestId("feedback-copy-comments-button")).toContainText(
      "Copied",
    );
    const philExport = await page.evaluate(() =>
      navigator.clipboard.readText(),
    );
    expect(philExport).toContain(
      'Feedback on "Essay Draft One" (Draft 1 — External Review)',
    );
    expect(philExport).toContain("Reviewer: Phil");
    expect(philExport).toContain('"Original opening sentence" [Resolved]');
    expect(philExport).toContain("Phil: Tighten this opening sentence.");
    expect(philExport).toContain("Me: Good catch, Phil — tightened!");
    expect(philExport).not.toContain("Love this pull quote!");

    // With All reviewers selected, Copy comments opens a reviewer picker & preview modal
    await page.getByTestId("participant-filter-all").click();
    await page.getByTestId("feedback-copy-comments-button").click();
    await expect(page.getByTestId("feedback-copy-menu")).toBeVisible();
    await expect(
      page.getByTestId("feedback-copy-include-resolved"),
    ).toBeChecked();

    // Preview modal shows all reviewers (including resolved) and responds to the toggle
    await page.getByTestId("feedback-export-preview-button").click();
    await expect(page.getByTestId("feedback-export-modal")).toBeVisible();
    const previewTextarea = page.getByTestId("feedback-export-textarea");
    await expect(previewTextarea).toHaveValue(
      /Phil: Tighten this opening sentence\./,
    );
    await expect(previewTextarea).toHaveValue(/Me: Good catch, Phil — tightened!/);
    await expect(previewTextarea).toHaveValue(/Sarah: Love this pull quote!/);

    await page.getByTestId("feedback-export-modal-include-resolved").uncheck();
    await expect(previewTextarea).not.toHaveValue(
      /Phil: Tighten this opening sentence\./,
    );
    await expect(previewTextarea).toHaveValue(/Sarah: Love this pull quote!/);

    await page.getByTestId("feedback-export-modal-include-resolved").check();
    await expect(previewTextarea).toHaveValue(
      /Phil: Tighten this opening sentence\./,
    );
    await page.keyboard.press("Escape");
    await expect(page.getByTestId("feedback-export-modal")).toBeHidden();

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

  test("supports desktop side-by-side editing (comment-free, synced scroll, preserved marks) and mobile flip with scroll alignment on /d/[docId]/feedback", async ({
    page,
    browser,
  }) => {
    // Seed a multi-paragraph article with an existing inline comment mark so we
    // can test scroll alignment and verify inline comments stay hidden yet intact.
    const blocks = Array.from({ length: 28 }, (_, i) => ({
      id: `blk_${i + 1}`,
      type: "p",
      children:
        i === 0
          ? [
              { text: "Opening line with " },
              {
                text: "private author note",
                comment: true,
                comment_c_keep1: true,
              },
              { text: " in the live draft." },
            ]
          : [
              {
                text: `Paragraph ${i + 1}: Long-form essay prose about personal software, craftsmanship, and rapid iteration across multiple lines so the article scrolls comfortably on both desktop and mobile viewports.`,
              },
            ],
    }));

    const doc = await seedDocument(blocks, "Side-by-Side Essay");

    // Create a locked share link and have a reviewer leave a comment.
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await page.getByTestId("share-button").click();
    await page.getByTestId("share-link-label-input").fill("Ibrahim");
    await page.getByTestId("create-share-link-button").click();
    const shareUrl =
      (await page.locator('[data-testid^="share-link-url-"]').first().textContent())?.trim() ??
      "";
    const sharePath = new URL(shareUrl).pathname;
    await page.keyboard.press("Escape");

    const reviewerContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const reviewerPage = await reviewerContext.newPage();
    await reviewerPage.goto(sharePath);
    await reviewerPage.getByTestId("reviewer-name-input").fill("Ibrahim");
    await reviewerPage.getByTestId("reviewer-identity-submit").click();
    await selectReadOnlyText(reviewerPage, "Paragraph 14:");
    await reviewerPage.getByTestId("reviewer-comment-pill").click();
    await reviewerPage
      .getByTestId("feedback-draft-bubble")
      .locator("textarea")
      .fill("Expand on this middle paragraph.");
    await reviewerPage.getByTestId("feedback-draft-submit").click();
    await expect(
      reviewerPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(1);
    await reviewerContext.close();

    // 1. Desktop feedback page starts in Reviewer-only view
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto(`/d/${doc.id}/feedback`);
    await expect(page.getByTestId("feedback-main-canvas")).toBeVisible();
    await expect(page.getByTestId("feedback-editor-canvas")).toBeHidden();
    await expect(page.getByTestId("feedback-filter-sidebar")).toBeVisible();

    // Scroll reviewer view down to Paragraph 14 before toggling to Side by side
    await expect(
      page
        .getByTestId("feedback-main-canvas")
        .locator('[data-block-id="blk_14"]'),
    ).toBeVisible();
    const initialReviewScrollTop = await page.evaluate(() => {
      const review = document.querySelector<HTMLElement>(
        '[data-testid="feedback-main-canvas"]',
      )!;
      const blk = review.querySelector<HTMLElement>('[data-block-id="blk_14"]')!;
      const delta =
        blk.getBoundingClientRect().top - review.getBoundingClientRect().top;
      review.scrollTop += delta;
      return review.scrollTop;
    });
    expect(initialReviewScrollTop).toBeGreaterThan(100);

    // 2. Toggle to Side by side: active editor appears on the left, synced to blk_14
    await page.getByTestId("feedback-view-split").click();
    await expect(page.getByTestId("feedback-editor-canvas")).toBeVisible();
    await expect(page.getByTestId("feedback-main-canvas")).toBeVisible();
    // Filter sidebar collapses automatically in split mode and opens on demand
    await expect(page.getByTestId("feedback-filter-sidebar")).toBeHidden();
    await page.getByTestId("feedback-filters-toggle").click();
    await expect(page.getByTestId("feedback-filter-sidebar")).toBeVisible();
    await page.getByTestId("feedback-filters-toggle").click();
    await expect(page.getByTestId("feedback-filter-sidebar")).toBeHidden();

    // Verify active document on the left is to the left of reviewer view and aligned near blk_14
    const splitMetrics = await page.evaluate(() => {
      const editorCanvas = document.querySelector<HTMLElement>(
        '[data-testid="feedback-editor-canvas"]',
      )!;
      const reviewCanvas = document.querySelector<HTMLElement>(
        '[data-testid="feedback-main-canvas"]',
      )!;
      const editorBlk = editorCanvas.querySelector<HTMLElement>(
        '[data-block-id="blk_14"]',
      )!;
      const reviewBlk = reviewCanvas.querySelector<HTMLElement>(
        '[data-block-id="blk_14"]',
      )!;
      return {
        editorLeft: editorCanvas.getBoundingClientRect().left,
        reviewLeft: reviewCanvas.getBoundingClientRect().left,
        editorScrollTop: editorCanvas.scrollTop,
        editorBlkOffset:
          editorBlk.getBoundingClientRect().top -
          editorCanvas.getBoundingClientRect().top,
        reviewBlkOffset:
          reviewBlk.getBoundingClientRect().top -
          reviewCanvas.getBoundingClientRect().top,
      };
    });
    expect(splitMetrics.editorLeft).toBeLessThan(splitMetrics.reviewLeft);
    expect(splitMetrics.editorScrollTop).toBeGreaterThan(100);
    expect(
      Math.abs(splitMetrics.editorBlkOffset - splitMetrics.reviewBlkOffset),
    ).toBeLessThan(40);

    // Inline comments are hidden in the active editor on the left
    const activeEditor = page
      .getByTestId("feedback-active-editor-paper")
      .getByTestId("plate-editor");
    await expect(activeEditor.locator("[data-comment-id]")).toHaveCount(0);

    // Live scroll sync: scrolling reviewer pane to blk_20 syncs the left editor to blk_20
    await page.evaluate(() => {
      const review = document.querySelector<HTMLElement>(
        '[data-testid="feedback-main-canvas"]',
      )!;
      const blk = review.querySelector<HTMLElement>('[data-block-id="blk_20"]')!;
      review.scrollTop +=
        blk.getBoundingClientRect().top - review.getBoundingClientRect().top;
    });
    await expect
      .poll(async () => {
        return page.evaluate(() => {
          const editorCanvas = document.querySelector<HTMLElement>(
            '[data-testid="feedback-editor-canvas"]',
          )!;
          const reviewCanvas = document.querySelector<HTMLElement>(
            '[data-testid="feedback-main-canvas"]',
          )!;
          const editorBlk = editorCanvas.querySelector<HTMLElement>(
            '[data-block-id="blk_20"]',
          )!;
          const reviewBlk = reviewCanvas.querySelector<HTMLElement>(
            '[data-block-id="blk_20"]',
          )!;
          return Math.abs(
            editorBlk.getBoundingClientRect().top -
              editorCanvas.getBoundingClientRect().top -
              (reviewBlk.getBoundingClientRect().top -
                reviewCanvas.getBoundingClientRect().top),
          );
        });
      })
      .toBeLessThan(40);

    // Edit the active document on the left; autosaves without mutating the frozen snapshot
    await activeEditor.click();
    await page.keyboard.press("Meta+ArrowUp");
    await page.keyboard.type("APPLIED_FEEDBACK_EDIT ");
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 10_000,
    });
    await expect(page.getByTestId("readonly-plate-editor")).not.toContainText(
      "APPLIED_FEEDBACK_EDIT",
    );

    // Verify stored document has the edit AND preserved the hidden inline comment mark
    const storedAfterEdit = JSON.stringify(await readStoredDocument(doc.id));
    expect(storedAfterEdit).toContain("APPLIED_FEEDBACK_EDIT");
    expect(storedAfterEdit).toContain("comment_c_keep1");

    // 3. Mobile viewport: quick flip between Reviewer and My draft keeps scroll position
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(page.getByTestId("feedback-mobile-view-toggle")).toBeVisible();
    await expect(page.getByTestId("feedback-main-canvas")).toBeVisible();
    await expect(page.getByTestId("feedback-editor-canvas")).toBeHidden();

    // Scroll Reviewer pane down to blk_15, then flip to My draft
    await page.evaluate(() => {
      const review = document.querySelector<HTMLElement>(
        '[data-testid="feedback-main-canvas"]',
      )!;
      const blk = review.querySelector<HTMLElement>('[data-block-id="blk_15"]')!;
      review.scrollTop +=
        blk.getBoundingClientRect().top - review.getBoundingClientRect().top;
    });

    await page.getByTestId("feedback-mobile-tab-editor").click();
    await expect(page.getByTestId("feedback-editor-canvas")).toBeVisible();
    await expect(page.getByTestId("feedback-main-canvas")).toBeHidden();

    const mobileEditorAligned = await page.evaluate(() => {
      const editorCanvas = document.querySelector<HTMLElement>(
        '[data-testid="feedback-editor-canvas"]',
      )!;
      const blk = editorCanvas.querySelector<HTMLElement>(
        '[data-block-id="blk_15"]',
      )!;
      return {
        scrollTop: editorCanvas.scrollTop,
        blkOffset:
          blk.getBoundingClientRect().top -
          editorCanvas.getBoundingClientRect().top,
      };
    });
    expect(mobileEditorAligned.scrollTop).toBeGreaterThan(200);
    expect(Math.abs(mobileEditorAligned.blkOffset)).toBeLessThan(40);

    // Scroll My draft further down to blk_22, then flip back to Reviewer
    await page.evaluate(() => {
      const editorCanvas = document.querySelector<HTMLElement>(
        '[data-testid="feedback-editor-canvas"]',
      )!;
      const blk = editorCanvas.querySelector<HTMLElement>(
        '[data-block-id="blk_22"]',
      )!;
      editorCanvas.scrollTop +=
        blk.getBoundingClientRect().top -
        editorCanvas.getBoundingClientRect().top;
    });

    await page.getByTestId("feedback-mobile-tab-review").click();
    await expect(page.getByTestId("feedback-main-canvas")).toBeVisible();

    const mobileReviewAligned = await page.evaluate(() => {
      const reviewCanvas = document.querySelector<HTMLElement>(
        '[data-testid="feedback-main-canvas"]',
      )!;
      const blk = reviewCanvas.querySelector<HTMLElement>(
        '[data-block-id="blk_22"]',
      )!;
      return {
        scrollTop: reviewCanvas.scrollTop,
        blkOffset:
          blk.getBoundingClientRect().top -
          reviewCanvas.getBoundingClientRect().top,
      };
    });
    expect(mobileReviewAligned.scrollTop).toBeGreaterThan(400);
    expect(Math.abs(mobileReviewAligned.blkOffset)).toBeLessThan(40);

    // Clicking Back to Editor returns to /d/[docId] with our edits visible
    await page.getByTestId("feedback-back-to-editor").click();
    await expect(page).toHaveURL(new RegExp(`/d/${doc.id}$`));
    await expect(page.getByTestId("plate-editor")).toContainText(
      "APPLIED_FEEDBACK_EDIT",
    );
  });

  test("guards against stale-revision comments (including same-length replacement after lock), preserves typed draft on reload, keeps link locked after deleting only comment, and shows revoked-before-feedback state", async ({
    page,
    browser,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "p_decision",
          type: "p",
          children: [{ text: "We should accept the proposal today." }],
        },
      ],
      "Decision Memo",
    );

    // Create two live links: one to test stale-revision locking, one to revoke unlocked.
    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    await page.getByTestId("share-button").click();

    await page.getByTestId("share-link-label-input").fill("Main Review");
    await page.getByTestId("create-share-link-button").click();
    const mainShareUrl =
      (
        await page
          .locator('[data-testid^="share-link-url-"]')
          .first()
          .textContent()
      )?.trim() ?? "";
    const mainSharePath = new URL(mainShareUrl).pathname;
    const mainShareToken = mainSharePath.replace(/^\/s\//, "");

    await page.getByTestId("share-link-label-input").fill("Unused Link");
    await page.getByTestId("create-share-link-button").click();
    const unusedItem = page
      .locator('[data-testid^="share-link-item-"]')
      .filter({ hasText: "Unused Link" });
    await expect(unusedItem).toBeVisible();
    // Revoke the unused live link before anyone comments on it
    await unusedItem.locator('[data-testid^="revoke-share-link-"]').click();
    await unusedItem
      .locator('[data-testid^="revoke-share-link-confirm-"]')
      .click();
    await expect(unusedItem).toHaveAttribute("data-revoked", "true");
    await page.keyboard.press("Escape");

    // Both Phil and Sarah open the live link at revision A ("accept")
    const philContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const sarahContext = await browser.newContext({
      storageState: { cookies: [], origins: [] },
    });
    const philPage = await philContext.newPage();
    const sarahPage = await sarahContext.newPage();

    await philPage.goto(mainSharePath);
    await philPage.getByTestId("reviewer-name-input").fill("Phil");
    await philPage.getByTestId("reviewer-identity-submit").click();

    await sarahPage.goto(mainSharePath);
    await sarahPage.getByTestId("reviewer-name-input").fill("Sarah");
    await sarahPage.getByTestId("reviewer-identity-submit").click();

    // Invalid POST (valid revision, out-of-bounds anchor) must return 400 and NOT lock the link
    const pollBeforeInvalid = (await (
      await philContext.request.get(`/api/share/${mainShareToken}/comments`)
    ).json()) as { revision: string; lockedAt: string | null };
    expect(pollBeforeInvalid.lockedAt).toBeNull();

    const invalidPostRes = await philContext.request.post(
      `/api/share/${mainShareToken}/comments`,
      {
        headers: { origin: new URL(mainShareUrl).origin },
        data: {
          segments: [{ blockId: "nonexistent", start: 0, end: 5 }],
          message: "Invalid anchor",
          expectedRevision: pollBeforeInvalid.revision,
        },
      },
    );
    expect(invalidPostRes.status()).toBe(400);

    const linksBeforeComment = (await (
      await page.request.get(`/api/share-links?docId=${doc.id}`)
    ).json()) as { links: Array<{ label: string; lockedAt: string | null }> };
    expect(
      linksBeforeComment.links.find((l) => l.label === "Main Review")?.lockedAt,
    ).toBeNull();

    // Owner replaces "accept" with same-length "reject" (revision B)
    await page.evaluate(() => {
      const editor = window.waleEditor;
      if (!editor) throw new Error("Missing editor");
      editor.tf.setValue([
        {
          id: "p_decision",
          type: "p",
          children: [{ text: "We should reject the proposal today." }],
        },
      ]);
    });
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 10_000,
    });

    // Phil reloads to revision B ("reject") and posts the first comment -> locks snapshot at B
    await philPage.reload();
    await expect(philPage.getByTestId("readonly-plate-editor")).toContainText(
      "We should reject the proposal today.",
    );
    await selectReadOnlyText(philPage, "reject");
    await philPage.getByTestId("reviewer-comment-pill").click();
    await philPage
      .getByTestId("feedback-draft-bubble")
      .locator("textarea")
      .fill("Why reject?");
    await philPage.getByTestId("feedback-draft-submit").click();
    await expect(
      philPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(1);

    // Sarah is STILL on revision A ("accept") — posting must return 409 and NOT attach to "reject"
    await selectReadOnlyText(sarahPage, "accept");
    await sarahPage.getByTestId("reviewer-comment-pill").click();
    await sarahPage
      .getByTestId("feedback-draft-bubble")
      .locator("textarea")
      .fill("Keep accept here");
    await sarahPage.getByTestId("feedback-draft-submit").click();

    await expect(sarahPage.getByTestId("draft-updated-banner")).toBeVisible();
    await expect(
      sarahPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(0);

    // Clicking Refresh reloads Sarah to the locked snapshot ("reject") and pre-fills her typed comment
    await sarahPage.getByTestId("refresh-latest-draft-button").click();
    await expect(sarahPage.getByTestId("readonly-plate-editor")).toContainText(
      "We should reject the proposal today.",
    );
    await expect(sarahPage.getByTestId("restored-draft-banner")).toBeVisible();

    await selectReadOnlyText(sarahPage, "reject");
    await sarahPage.getByTestId("reviewer-comment-pill").click();
    await expect(
      sarahPage.getByTestId("feedback-draft-bubble").locator("textarea"),
    ).toHaveValue("Keep accept here");

    // Deleting Phil's only comment keeps the link permanently locked
    const philCommentBubble = philPage
      .locator('[data-testid^="feedback-bubble-"]')
      .first();
    const philCommentId = (
      await philCommentBubble.getAttribute("data-testid")
    )?.replace("feedback-bubble-", "");
    await philCommentBubble.click();
    await philPage.getByTestId(`feedback-delete-${philCommentId}`).click();
    await philPage
      .getByTestId(`feedback-delete-confirm-${philCommentId}`)
      .click();
    await expect(
      philPage.locator('[data-testid^="feedback-bubble-"]'),
    ).toHaveCount(0);

    const linksAfterDelete = (await (
      await page.request.get(`/api/share-links?docId=${doc.id}`)
    ).json()) as { links: Array<{ label: string; lockedAt: string | null }> };
    expect(
      linksAfterDelete.links.find((l) => l.label === "Main Review")?.lockedAt,
    ).not.toBeNull();

    // Owner feedback page shows explicit "Revoked before feedback" state for the unused revoked link
    await page.goto(`/d/${doc.id}/feedback`);
    await page.getByRole("button", { name: /Unused Link/ }).click();
    await expect(
      page.getByTestId("feedback-revoked-unlocked-state"),
    ).toBeVisible();

    await philContext.close();
    await sarahContext.close();
  });
});
