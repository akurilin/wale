import { test, expect, type Page } from "./helpers/test";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  createParagraphDocument,
  getNodeText,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

async function getEditorValue(page: Page): Promise<PlateValue> {
  return page.evaluate(
    () => (window.waleEditor?.children ?? []) as PlateValue,
  );
}

test.describe("Assistant Document Tools", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("reads and performs a semantic block edit through backend tools", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Original paragraph written by the user."),
      "Essay Draft",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.getByTestId("plate-editor")).toContainText(
      "Original paragraph written by the user.",
    );

    await page
      .getByLabel("Message input")
      .fill("Turn the first paragraph into a level 2 heading.");
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText("Updated the document using the available tools."),
    ).toBeVisible();
    await expect(page.getByTestId("tool-status-read_document")).toContainText(
      "Read document",
    );
    await expect(page.getByTestId("tool-status-edit_document")).toContainText(
      "Edited document",
    );

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(value[0]).toMatchObject({ type: "h2" });
      expect(getNodeText(value)).toContain(
        "Original paragraph written by the user.",
      );
    }).toPass({ timeout: 10_000 });
  });

  test("creates and reads inline margin comments through assistant tools", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument(
        "This opening sentence contains an overly verbose phrase to review carefully.",
      ),
      "Comment Tool Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // 1. Ask the chatbot to leave an inline margin comment on a specific phrase
    await page
      .getByLabel("Message input")
      .fill(
        'Leave a comment on "overly verbose phrase" saying: Consider tightening this wording.',
      );
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText("Added an inline comment on the document."),
    ).toBeVisible({ timeout: 15_000 });

    // Both the AI inline highlight and margin bubble appear live with assistant origin styling
    const aiHighlight = page.locator(
      '[data-comment-id][data-comment-origin="assistant"]',
    );
    await expect(aiHighlight).toHaveText("overly verbose phrase", {
      timeout: 10_000,
    });

    const aiBubble = page
      .getByTestId("comment-rail")
      .locator('[data-testid^="comment-bubble-"][data-comment-origin="assistant"]');
    await expect(aiBubble).toBeVisible({ timeout: 10_000 });
    await expect(aiBubble).toContainText("Wale");
    await expect(aiBubble).toContainText("Consider tightening this wording.");

    // Create a user-initiated comment on another phrase to verify distinct colors
    await page.evaluate(() => {
      const editor = window.waleEditor;
      if (!editor) throw new Error("Editor not mounted");
      const block = editor.children[0] as {
        children: Array<{ text?: string }>;
      };
      for (let i = 0; i < block.children.length; i++) {
        const text = block.children[i]?.text ?? "";
        const start = text.indexOf("review carefully");
        if (start !== -1) {
          editor.tf.focus({
            at: {
              anchor: { path: [0, i], offset: start },
              focus: {
                path: [0, i],
                offset: start + "review carefully".length,
              },
            },
          });
          return;
        }
      }
      throw new Error("Target phrase not found");
    });
    await page
      .getByTestId("floating-toolbar")
      .getByRole("button", { name: "Comment" })
      .click();
    const draft = page.getByTestId("draft-comment-bubble");
    await draft.getByLabel("New comment").fill("Double-check this ending");
    await draft.getByRole("button", { name: "Comment", exact: true }).click();

    const userHighlight = page.locator(
      '[data-comment-id][data-comment-origin="user"]',
    );
    const userBubble = page
      .getByTestId("comment-rail")
      .locator('[data-testid^="comment-bubble-"][data-comment-origin="user"]');
    await expect(userHighlight).toHaveText("review carefully");
    await expect(userBubble).toContainText("Double-check this ending");

    // Deselect active comment so both cards and highlights are compared in resting state
    await page.getByTestId("editor-canvas").click({ position: { x: 10, y: 10 } });

    const [aiHighlightColors, userHighlightColors, aiBubbleColors, userBubbleColors] =
      await Promise.all([
        aiHighlight.evaluate((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, border: s.borderBottomColor };
        }),
        userHighlight.evaluate((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, border: s.borderBottomColor };
        }),
        aiBubble.evaluate((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, border: s.borderColor };
        }),
        userBubble.evaluate((el) => {
          const s = getComputedStyle(el);
          return { bg: s.backgroundColor, border: s.borderColor };
        }),
      ]);

    expect(aiHighlightColors.bg).not.toBe(userHighlightColors.bg);
    expect(aiHighlightColors.border).not.toBe(userHighlightColors.border);
    expect(aiBubbleColors.bg).not.toBe(userBubbleColors.bg);
    expect(aiBubbleColors.border).not.toBe(userBubbleColors.border);

    // Replying as the user inside the AI-initiated thread preserves its AI origin color
    await aiBubble.click();
    await aiBubble.getByLabel("Reply to comment").fill("Good catch, thanks!");
    await aiBubble.getByLabel("Send reply").click();
    await expect(aiBubble).toContainText("Good catch, thanks!");
    await expect(aiBubble).toHaveAttribute("data-comment-origin", "assistant");
    await expect(aiHighlight).toHaveAttribute("data-comment-origin", "assistant");

    // 2. Ask the chatbot to read comments on the document
    await page.getByLabel("Message input").fill("Read the comments on this document.");
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText(
        'Found 2 comment(s): "overly verbose phrase": Consider tightening this wording.',
      ),
    ).toBeVisible({ timeout: 15_000 });

    // 3. Reloading preserves the agent-created and user-created comment origins
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(
      page.locator('[data-comment-id][data-comment-origin="assistant"]'),
    ).toHaveText("overly verbose phrase");
    await expect(
      page.locator('[data-comment-id][data-comment-origin="user"]'),
    ).toHaveText("review carefully");
    await expect(
      page
        .getByTestId("comment-rail")
        .locator(
          '[data-testid^="comment-bubble-"][data-comment-origin="assistant"]',
        ),
    ).toContainText("Consider tightening this wording.");
  });

  test("reviews multi-paragraph AI edits hunk-by-hunk, keeping one and rejecting another", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "p1",
          type: "p",
          children: [
            { text: "We are entering a playful DJ remix phase of software." },
          ],
        },
        {
          id: "p2",
          type: "p",
          children: [
            { text: "This middle paragraph stays " },
            { text: "untouched", bold: true },
            { text: "." },
          ],
        },
        {
          id: "p3",
          type: "p",
          children: [
            { text: "Later on, that DJ remix energy defines the whole scene." },
          ],
        },
      ],
      "Review Mode Draft",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Send with Cmd+Enter (Meta+Enter) to open diff-based review for this turn
    const composer = page.getByLabel("Message input");
    await composer.fill('Please replace all "DJ remix" with "SoundCloud era".');
    await composer.press("Meta+Enter");

    // Review surface opens with inline red/green diffs and composer disabled
    await expect(page.getByTestId("proposal-review-paper")).toBeVisible({
      timeout: 15_000,
    });
    await expect(
      page.getByTestId("tool-status-edit_document").last(),
    ).toContainText("Proposed edits for review");
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "2 of 2 changes to review",
    );
    await expect(composer).toBeDisabled();
    await expect(page.locator('[data-review-diff="removed"]')).toHaveCount(2);
    await expect(page.locator('[data-review-diff="added"]')).toHaveCount(2);

    // Reject the first hunk via mouse button, then accept the second via `y`
    await page.getByTestId("review-hunk-reject").click();
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "1 of 2 changes to review",
    );
    // The rejected change leaves the review surface as plain original prose
    await expect(page.locator('[data-review-diff="removed"]')).toHaveCount(1);
    await expect(page.locator("[data-review-hunk-id]")).toHaveCount(1);

    // Deciding the last change closes review and returns to the live editor
    await page.keyboard.press("y");
    await expect(page.getByTestId("proposal-review-paper")).toHaveCount(0);
    await expect(page.getByTestId("plate-editor")).toBeVisible();
    await expect(composer).toBeEnabled();

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value)).toContain("playful DJ remix phase");
      expect(getNodeText(value)).toContain("that SoundCloud era energy");
    }).toPass({ timeout: 10_000 });

    // Confirm the mixed review outcome persisted to Postgres across reload
    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 10_000,
    });
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);

    const persistedText = getNodeText(await getEditorValue(page));
    expect(persistedText).toContain("playful DJ remix phase");
    expect(persistedText).toContain("This middle paragraph stays untouched.");
    expect(persistedText).toContain("that SoundCloud era energy");

    // Plain Enter still follows the traditional immediate-edit flow (no review overlay)
    const composerAfterReload = page.getByLabel("Message input");
    await composerAfterReload.fill(
      'Please replace "untouched" with "unchanged".',
    );
    await composerAfterReload.press("Enter");

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value)).toContain(
        "This middle paragraph stays unchanged.",
      );
    }).toPass({ timeout: 15_000 });
    await expect(page.getByTestId("proposal-review-paper")).toHaveCount(0);
  });

  test("opens diff review when the agent calls edit_document with review: true on a plain Enter message", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "p1",
          type: "p",
          children: [
            { text: "The writing from the frontier labs all point to a shift." },
          ],
        },
        {
          id: "p2",
          type: "p",
          children: [
            {
              text: "Inevitably as more people get involved into a project, scope grows.",
            },
          ],
        },
      ],
      "Agent Triggered Review Draft",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // 1. User forgets Cmd+Enter and gets conversational feedback first
    const composer = page.getByLabel("Message input");
    await composer.fill("List grammar feedback for this draft.");
    await composer.press("Enter");

    await expect(
      page.getByText('Replace "all point" with "all points".'),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByLabel("Send message")).toBeVisible();
    await expect(page.getByTestId("proposal-review-paper")).toHaveCount(0);

    // 2. User asks in plain chat (plain Enter, not Cmd+Enter) to turn suggestions into a diff review
    await composer.fill(
      'Turn that into a diff review: replace "all point" with "all points".',
    );
    await composer.press("Enter");

    await expect(page.getByTestId("proposal-review-paper")).toBeVisible({
      timeout: 15_000,
    });
    await expect(page.getByTestId("proposal-review-rail")).toBeVisible();
    await expect(page.getByTestId("comment-rail")).toHaveCount(0);
    await expect(page.getByTestId("comments-toggle-button")).toBeDisabled();
    await expect(page.getByTestId("review-hunk-popover")).toBeVisible();
    await expect(async () => {
      const paperBox = await page.getByTestId("editor-paper").boundingBox();
      const popoverBox = await page
        .getByTestId("review-hunk-popover")
        .boundingBox();
      expect(paperBox).not.toBeNull();
      expect(popoverBox).not.toBeNull();
      expect(popoverBox!.x).toBeGreaterThanOrEqual(
        paperBox!.x + paperBox!.width - 1,
      );
    }).toPass({ timeout: 5_000 });
    await expect(page.getByTestId("tool-status-edit_document")).toContainText(
      "Proposed edits for review",
    );
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "1 of 1 change to review",
    );
    await expect(page.locator('[data-review-diff="removed"]')).toContainText(
      "point",
    );
    await expect(page.locator('[data-review-diff="added"]')).toContainText(
      "points",
    );

    // Keep the proposed change and confirm it persists in the live editor
    await page.getByTestId("review-hunk-accept").click();
    await expect(page.getByTestId("proposal-review-paper")).toHaveCount(0);
    await expect(page.getByTestId("plate-editor")).toContainText(
      "The writing from the frontier labs all points to a shift.",
    );
  });

  test("allows editing links and prose in non-pending blocks during diff review while keeping pending hunks locked", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "p1",
          type: "p",
          children: [{ text: "We are entering a playful DJ remix phase." }],
        },
        {
          id: "p2",
          type: "p",
          children: [
            { text: "Read our " },
            {
              type: "a",
              url: "https://example.com/old",
              children: [{ text: "launch notes" }],
            },
            { text: " for context." },
          ],
        },
        {
          id: "p3",
          type: "p",
          children: [
            { text: "Later on, that DJ remix energy defines the scene." },
          ],
        },
      ],
      "Editable Review Draft",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const composer = page.getByLabel("Message input");
    await composer.fill('Please replace all "DJ remix" with "SoundCloud era".');
    await composer.press("Meta+Enter");

    const reviewPaper = page.getByTestId("proposal-review-paper");
    await expect(reviewPaper).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "2 of 2 changes to review",
    );

    // 1. Edit a link inside the unchanged middle paragraph while 2 hunks are still pending
    await reviewPaper
      .locator('a[href="https://example.com/old"]')
      .click();
    await expect(page.getByTestId("link-preview-bar")).toBeVisible();
    await page.getByRole("button", { name: "Edit link" }).click();
    await expect(page.getByTestId("link-popover")).toBeVisible();
    await page.getByTestId("link-url-input").fill("https://example.com/new");
    await page.getByTestId("link-text-input").fill("release notes");
    await page.getByTestId("link-apply-button").click();

    await expect(
      reviewPaper.locator('a[href="https://example.com/new"]'),
    ).toHaveText("release notes");

    // 2. Pending hunk #1 stays locked against boundary Backspace from paragraph #2
    const unchangedPara = reviewPaper.locator("p", { hasText: "Read our" });
    await unchangedPara.click({ position: { x: 4, y: 10 } });
    await page.keyboard.press("Meta+ArrowLeft");
    await page.keyboard.press("Backspace");
    await expect(page.locator("[data-review-hunk-id]")).toHaveCount(2);
    await expect(unchangedPara).toContainText("Read our release notes for context.");

    // 3. Approve hunk #1 -> it immediately becomes editable prose (even with 'y'/'n' keys!)
    await page.getByTestId("review-hunk-accept").click();
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "1 of 2 changes to review",
    );
    await expect(page.getByTestId("review-reject-all")).toHaveText(
      "Reject remaining",
    );

    const approvedPara = reviewPaper.locator("p").first();
    await expect(approvedPara).toContainText(
      "We are entering a playful SoundCloud era phase.",
    );
    await approvedPara.click({ position: { x: 4, y: 10 } });
    await page.keyboard.press("Meta+ArrowLeft");
    await page.keyboard.type("Yes! ");
    await expect(approvedPara).toContainText(
      "Yes! We are entering a playful SoundCloud era phase.",
    );

    // Esc blurs typing back to review navigation without exiting review mode
    await page.keyboard.press("Escape");
    await expect(reviewPaper).toBeVisible();

    // 4. Review Undo reverts hunk #1 back to pending (wiping "Yes! ") while keeping our link edit in p2
    await page.getByTestId("review-undo").click();
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "2 of 2 changes to review",
    );
    await expect(
      reviewPaper.locator('a[href="https://example.com/new"]'),
    ).toHaveText("release notes");

    // 5. Re-accept hunk #1 via `y`, tweak it again, blur with Esc, then click Reject remaining
    await page.keyboard.press("y");
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "1 of 2 changes to review",
    );
    const reapprovedPara = reviewPaper.locator("p").first();
    await reapprovedPara.click({ position: { x: 4, y: 10 } });
    await page.keyboard.press("Meta+ArrowLeft");
    await page.keyboard.type("Confirmed: ");
    await page.keyboard.press("Escape");

    await page.getByTestId("review-reject-all").click();
    await expect(reviewPaper).toHaveCount(0);

    // Verify all edits (accepted+tweaked p1, updated link in p2, rejected p3) persisted cleanly
    await expect(async () => {
      const value = await getEditorValue(page);
      const serialized = JSON.stringify(value);
      expect(serialized).not.toContain("reviewHunkId");
      expect(serialized).not.toContain("reviewDecidedHunkId");
      expect(serialized).not.toContain("reviewSyntheticTrailing");
      expect(getNodeText(value)).toContain(
        "Confirmed: We are entering a playful SoundCloud era phase.",
      );
      expect(getNodeText(value)).toContain("Read our release notes for context.");
      expect(getNodeText(value)).toContain("that DJ remix energy defines the scene.");
    }).toPass({ timeout: 10_000 });

    await expect(
      page
        .getByTestId("plate-editor")
        .locator('a[href="https://example.com/new"]'),
    ).toHaveText("release notes");

    await expect(page.getByTestId("save-status")).toHaveText("Saved", {
      timeout: 10_000,
    });
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);

    const persistedText = getNodeText(await getEditorValue(page));
    expect(persistedText).toContain(
      "Confirmed: We are entering a playful SoundCloud era phase.",
    );
    expect(persistedText).toContain("Read our release notes for context.");
    expect(persistedText).toContain("that DJ remix energy defines the scene.");
    await expect(
      page
        .getByTestId("plate-editor")
        .locator('a[href="https://example.com/new"]'),
    ).toHaveText("release notes");
  });
});
