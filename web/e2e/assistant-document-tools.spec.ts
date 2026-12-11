import { E2E_APP_URL } from "./helpers/env";
import { getSql } from "../lib/db/client";
import { test, expect, type Page } from "./helpers/test";
import type { PlateValue } from "../lib/document/plate-doc";
import {
  createParagraphDocument,
  getNodeText,
  readStoredChatSession,
  readStoredDocument,
  readStoredDocumentMeta,
  resetTestDatabase,
  seedDocument,
  updateSeededDocument,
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

  test("keeps review decisions when switching documents fails to save", async ({ page }) => {
    const draft = await seedDocument([
      ...createParagraphDocument("First DJ remix.", "p1"),
      ...createParagraphDocument("Interlude.", "p2"),
      ...createParagraphDocument("Last DJ remix.", "p3"),
    ], "Review draft");
    const next = await seedDocument(createParagraphDocument("Next"), "Next draft");
    const bar = page.getByTestId("proposal-review-bar");
    const switchDoc = page
      .locator(`[data-doc-id="${next.id}"]`)
      .getByRole("button", { name: next.title, exact: true });

    await test.step("Reject one change and leave the other pending", async () => {
      await page.goto(`/d/${draft.id}`);
      await page.waitForFunction(() => !!window.waleEditor);
      const composer = page.getByLabel("Message input");
      await composer.fill('Please replace all "DJ remix" with "SoundCloud era".');
      await composer.press("Meta+Enter");
      await page.getByTestId("review-hunk-reject").click();
      await expect(bar).toContainText("1 of 2 changes to review");
    });

    const endpoint = `**/api/document?id=${draft.id}`;
    await test.step("Keep the review open after the failed save", async () => {
      await page.route(endpoint, (route) =>
        route.request().method() === "PUT" ? route.abort() : route.continue(),
      );
      await switchDoc.click();
      await expect(page.getByTestId("save-status")).toContainText("Save failed");
      await expect(bar).toContainText("1 of 2 changes to review");
      await expect(page).toHaveURL(`/d/${draft.id}`);
    });

    await test.step("Save the mixed result and switch after recovery", async () => {
      await page.unroute(endpoint);
      await switchDoc.click();
      await expect(page).toHaveURL(`/d/${next.id}`);
      const text = getNodeText(await readStoredDocument(draft.id));
      expect(text).toContain("First DJ remix.");
      expect(text).toContain("Last SoundCloud era.");
    });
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

  test("supports bounded read_document slices by blockIds and startIndex/limit directly with edit_document", async ({
    request,
  }) => {
    const doc = await seedDocument(
      [
        { id: "b0", type: "p", children: [{ text: "Zero opening block." }] },
        { id: "b1", type: "p", children: [{ text: "First middle block." }] },
        { id: "b2", type: "p", children: [{ text: "Second middle block." }] },
        { id: "b3", type: "p", children: [{ text: "Third target block." }] },
        { id: "b4", type: "p", children: [{ text: "Fourth closing block." }] },
      ],
      "Bounded Read Draft",
    );

    const send = async (id: string, text: string) => {
      const response = await request.post("/api/chat", {
        headers: { origin: E2E_APP_URL },
        data: {
          document: { id: doc.id },
          messages: [{ id, role: "user", parts: [{ type: "text", text }] }],
        },
      });
      expect(response.ok()).toBe(true);
      return response.text();
    };

    await test.step("reads specific blockIds in document order with original indices and inserts via full revision", async () => {
      const reply = await send(
        "bounded-blocks",
        'Bounded read blocks [b3, b1, missing-id] and insert after last "Inserted after third."',
      );
      expect(reply).toContain(
        "BOUNDED_BLOCKS: ids=b1,b3 indices=1,3 missing=missing-id total=5 truncated=true editOk=true",
      );
      const stored = await readStoredDocument(doc.id);
      expect(stored.map((block) => getNodeText(block))).toEqual([
        "Zero opening block.",
        "First middle block.",
        "Second middle block.",
        "Third target block.",
        "Inserted after third.",
        "Fourth closing block.",
      ]);
    });

    await test.step("reads a startIndex/limit slice and edits it via full revision", async () => {
      const reply = await send(
        "bounded-range",
        'Bounded read range 1 2 and replace "Second middle" with "Revised second"',
      );
      expect(reply).toContain(
        "BOUNDED_RANGE: ids=b1,b2 indices=1,2 range=1-3 total=6 truncated=true editOk=true",
      );
      const stored = await readStoredDocument(doc.id);
      expect(stored.map((block) => getNodeText(block))).toEqual([
        "Zero opening block.",
        "First middle block.",
        "Revised second block.",
        "Third target block.",
        "Inserted after third.",
        "Fourth closing block.",
      ]);
    });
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

  test("preserves all anchors across parallel add_comment calls and deletes comments via delete_comment", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        { id: "p1", type: "p", children: [{ text: "First stanza line." }] },
        { id: "p2", type: "p", children: [{ text: "Second stanza line." }] },
        { id: "p3", type: "p", children: [{ text: "Third stanza line." }] },
      ],
      "Parallel Comments Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Issue 3 concurrent add_comment tool calls in a single model step
    await page
      .getByLabel("Message input")
      .fill("Leave parallel comments on every paragraph.");
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText("Added 3 parallel comments on the document."),
    ).toBeVisible({ timeout: 15_000 });

    const bubbles = page
      .getByTestId("comment-rail")
      .locator('[data-testid^="comment-bubble-"]');
    await expect(bubbles).toHaveCount(3, { timeout: 10_000 });
    await expect(page.locator("[data-comment-id]")).toHaveCount(3, {
      timeout: 10_000,
    });

    // Delete the first comment via the agent's delete_comment tool
    await page.getByLabel("Message input").fill("Delete the first comment.");
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText("Deleted the first comment from the document."),
    ).toBeVisible({ timeout: 15_000 });

    await expect(bubbles).toHaveCount(2, { timeout: 10_000 });
    await expect(page.locator("[data-comment-id]")).toHaveCount(2, {
      timeout: 10_000,
    });
  });

  test("adds and removes clickable hyperlinks through edit_document", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument(
        "Check out my GitHub profile for recent open-source projects.",
      ),
      "Hyperlink Tool Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await page
      .getByLabel("Message input")
      .fill('Link "my GitHub profile" to https://github.com/akurilin.');
    await page.getByLabel("Send message").click();

    const editorLink = page
      .getByTestId("plate-editor")
      .locator('a[href="https://github.com/akurilin"]');
    await expect(editorLink).toHaveText("my GitHub profile", {
      timeout: 15_000,
    });

    // Reloading preserves the agent-created hyperlink in Postgres
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(
      page
        .getByTestId("plate-editor")
        .locator('a[href="https://github.com/akurilin"]'),
    ).toHaveText("my GitHub profile");

    // Removing the link unwraps the anchor while preserving the text
    await page
      .getByLabel("Message input")
      .fill('Remove the link on "my GitHub profile".');
    await page.getByLabel("Send message").click();

    await expect(
      page
        .getByTestId("plate-editor")
        .locator('a[href="https://github.com/akurilin"]'),
    ).toHaveCount(0, { timeout: 15_000 });
    await expect(page.getByTestId("plate-editor")).toContainText(
      "Check out my GitHub profile for recent open-source projects.",
    );
  });

  test("compacts a long chat once and reuses its frozen draft only on the matching branch", async ({ request }) => {
    const doc = await seedDocument(createParagraphDocument("Draft at the checkpoint."));
    const message = (id: string, role: string, text: string) => ({
      id, role, parts: [{ type: "text", text }],
    });
    // Cross the mock model's input budget using a single completed exchange.
    const history = [
      message("opening", "user", "Remember the voice of this essay."),
      message("long", "assistant", "Long earlier discussion. ".repeat(16_000)),
      message("next", "user", "Report prompt diagnostics"),
    ];
    async function send(messages: typeof history) {
      const response = await request.post("/api/chat", {
        headers: { origin: E2E_APP_URL },
        data: { document: { id: doc.id }, messages },
      });
      expect(response.ok()).toBe(true);
      return response.text();
    }
    const checkpoint = async () => {
      const [row] = await getSql()`select snapshot, message_count from assistant_checkpoints where document_id = ${doc.id}`;
      return row;
    };
    await test.step("restart from notes and the current document", async () => {
      const reply = await send(history);
      expect(reply).toContain("compacted=true priorReplies=0");
      expect((await checkpoint()).message_count).toBe(2);
      expect((await checkpoint()).snapshot).toContain("Draft at the checkpoint.");
    });
    await test.step("append to the same checkpoint after the document changes", async () => {
      await updateSeededDocument(doc.id, createParagraphDocument("Later revision."));
      const reply = await send([...history, message("reply", "assistant", "OK"), message("more", "user", "Report prompt diagnostics")]);
      expect(reply).toContain("compacted=true priorReplies=1");
      expect((await checkpoint()).snapshot).toContain("Draft at the checkpoint.");
    });
    await test.step("finish an oversized tool read without saving a stale task", async () => {
      await updateSeededDocument(doc.id, createParagraphDocument("Long manuscript. ".repeat(24_000)));
      const reply = await send([...history, message("reply", "assistant", "OK"), message("oversized", "user", "Check my oversized draft")]);
      expect(reply).toMatch(/Resumed oversized task with toolChoice=none tools=[1-9]\d*\./);
      expect((await checkpoint()).snapshot).toContain("Draft at the checkpoint.");
    });
    await test.step("land gracefully on the final tool step with toolChoice=none and intact tools", async () => {
      await updateSeededDocument(doc.id, createParagraphDocument("Short draft for step limit."));
      const reply = await send([message("step-limit", "user", "Keep reading until the step limit")]);
      expect(reply).toMatch(/Graceful step-limit wrap-up: toolChoice=none tools=[1-9]\d* reads=19\./);
    });
    await test.step("surface actionable context-window errors instead of a generic stream failure", async () => {
      const reply = await send([
        message("oversized-single", "user", "Oversized single prompt. ".repeat(35_000)),
      ]);
      expect(reply).toContain(
        "This request is too large for this model’s context window. Start a new chat tab or switch to a model with a larger context window.",
      );
      expect(reply).not.toContain("The assistant hit an unexpected error.");
    });
    await test.step("record compaction into aggregate usage without overwriting lastReplyUsage", async () => {
      const beforeMeta = await readStoredDocumentMeta(doc.id);
      const priorLastReply = beforeMeta.lastReplyUsage;
      const priorInputTokens = beforeMeta.usage["mock-document-edit"]?.inputTokens ?? 0;
      expect(priorLastReply).toBeDefined();

      // Prior exchange compacts cleanly, then the oversized latest prompt fails
      // before the outer model runs — aggregate usage should accrue, lastReplyUsage must stay intact.
      const reply = await send([
        message("compact-only-root", "user", "Hi"),
        message("compact-only-reply", "assistant", "Hello"),
        message("compact-only-huge", "user", "Oversized latest turn. ".repeat(35_000)),
      ]);
      expect(reply).toContain(
        "This request is too large for this model’s context window.",
      );

      const afterMeta = await readStoredDocumentMeta(doc.id);
      expect(afterMeta.usage["mock-document-edit"]?.inputTokens).toBeGreaterThan(
        priorInputTokens,
      );
      expect(afterMeta.lastReplyUsage).toEqual(priorLastReply);
    });
    await test.step("ignore the summary after regenerating the earlier answer", async () => {
      const reply = await send([history[0], message("long", "assistant", "Short replacement"), history[2]]);
      expect(reply).toContain("compacted=false");
    });
    await test.step("prune orphaned sidebar and comment checkpoints on clear or delete", async () => {
      const sql = getSql();
      // Create a comment and seed its checkpoint row alongside the sidebar checkpoints.
      const createCommentRes = await request.post("/api/comments", {
        headers: { origin: E2E_APP_URL },
        data: {
          docId: doc.id,
          quotedText: "Short draft",
          initialMessage: "Check this",
        },
      });
      expect(createCommentRes.ok()).toBe(true);
      const { comment } = (await createCommentRes.json()) as { comment: { id: string } };
      await sql`
        insert into assistant_checkpoints (document_id, conversation, message_count, prefix_hash, summary, snapshot)
        values (${doc.id}, ${`comment:${comment.id}`}, 1, 'hash', 'summary', 'snapshot')
      `;

      // Persisting a session that keeps only "opening" prunes "compact-only-root"
      // while preserving "opening" and the inline comment checkpoint.
      const putRes = await request.put(`/api/files/messages?id=${doc.id}`, {
        headers: { origin: E2E_APP_URL },
        data: {
          sessions: {
            version: 2,
            activeSessionId: "tab-1",
            sessions: [
              {
                id: "tab-1",
                title: "Kept tab",
                createdAt: "2026-01-01T00:00:00.000Z",
                updatedAt: "2026-01-01T00:00:00.000Z",
                session: {
                  headId: "opening",
                  messages: [{ parentId: null, message: history[0] }],
                },
              },
            ],
          },
        },
      });
      expect(putRes.ok()).toBe(true);

      const afterPut = await sql<{ conversation: string }[]>`
        select conversation from assistant_checkpoints
        where document_id = ${doc.id}
        order by conversation asc
      `;
      expect(afterPut.map((r) => r.conversation)).toEqual([
        `comment:${comment.id}`,
        "opening",
      ]);

      // Clearing all chat sessions prunes remaining sidebar checkpoints but keeps comment checkpoints.
      const clearRes = await request.delete(`/api/files/messages?id=${doc.id}`, {
        headers: { origin: E2E_APP_URL },
      });
      expect(clearRes.ok()).toBe(true);

      const afterClear = await sql<{ conversation: string }[]>`
        select conversation from assistant_checkpoints
        where document_id = ${doc.id}
      `;
      expect(afterClear.map((r) => r.conversation)).toEqual([
        `comment:${comment.id}`,
      ]);

      // Deleting the comment removes its checkpoint too.
      const delCommentRes = await request.delete(`/api/comments/${comment.id}`, {
        headers: { origin: E2E_APP_URL },
      });
      expect(delCommentRes.ok()).toBe(true);

      const afterCommentDelete = await sql<{ conversation: string }[]>`
        select conversation from assistant_checkpoints
        where document_id = ${doc.id}
      `;
      expect(afterCommentDelete).toHaveLength(0);
    });
  });

  test("retains both document snapshots, preserves prompt caching, records step usage, and budgets long margin essays", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("First draft sentence for cache check."),
      "Context Hygiene Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Two sequential document-editing turns produce two read_document results in history.
    await page
      .getByLabel("Message input")
      .fill("Update the paragraph so it says exactly: Second draft sentence.");
    await page.getByLabel("Send message").click();
    await expect(
      page.getByText("Updated the document using the available tools.").first(),
    ).toBeVisible({ timeout: 15_000 });

    await page
      .getByLabel("Message input")
      .fill("Update the paragraph so it says exactly: Third draft sentence.");
    await page.getByLabel("Send message").click();
    await expect(
      page.getByText("Updated the document using the available tools."),
    ).toHaveCount(2, { timeout: 15_000 });

    // Both reads must still reach the model on the third turn.
    await page.getByLabel("Message input").fill("Report prompt diagnostics");
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText(
        "DIAGNOSTICS: systemClock=false userRequestContext=true allUsersHaveRequestContext=true readDocTotal=2 compacted=false",
      ),
    ).toBeVisible({ timeout: 15_000 });
    await expect(page.getByText("toolsSorted=true")).toBeVisible();

    // Persisted Postgres session keeps the full transcript and records step + cache usage.
    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      const serialized = JSON.stringify(session);
      expect(serialized).toContain("First draft sentence for cache check.");
      expect(serialized).toContain("Second draft sentence.");
      expect(Object.keys(session.requestContexts ?? {}).length).toBeGreaterThanOrEqual(3);

      const meta = await readStoredDocumentMeta(doc.id);
      const mockUsage = meta.usage["mock-document-edit"];
      expect(mockUsage).toBeDefined();
      expect(mockUsage.lastInputTokens).toBeGreaterThan(0);
      expect(mockUsage.peakInputTokens).toBeGreaterThan(0);
      expect(mockUsage.cacheTrackedInputTokens).toBeGreaterThan(0);
      expect(mockUsage.cacheReadTokens).toBeGreaterThan(0);
      expect(mockUsage.cacheWriteTokens).toBeGreaterThan(0);
      expect(meta.lastReplyUsage?.cacheReadTokens).toBe(70);
      expect(meta.lastReplyUsage?.cacheWriteTokens).toBe(10);
      expect(meta.lastReplyUsage?.cacheTrackedInputTokens).toBe(100);
    }).toPass({ timeout: 5_000 });

    // TokenUsage sits in the assistant footer showing only cost; clicking opens
    // an upward popover with the non-overlapping cache breakdown; Escape closes it.
    const pill = page.getByTestId("token-usage-pill");
    await expect(pill).toBeVisible({ timeout: 10_000 });
    await expect(pill).toHaveAttribute("data-expanded", "false");
    await pill.click();
    await expect(pill).toHaveAttribute("data-expanded", "true");
    await expect(page.getByTestId("last-reply-cache-pct")).toHaveText("70% cached");
    await expect(page.getByTestId("token-usage-last-reply")).toContainText("Cached");
    await expect(page.getByTestId("token-usage-last-reply")).toContainText("Written");
    await expect(page.getByTestId("token-usage-last-reply")).toContainText("Fresh");

    await page.keyboard.press("Escape");
    await expect(page.getByTestId("token-usage-pill")).toHaveAttribute(
      "data-expanded",
      "false",
    );

    // Long manuscript (~500k chars, larger than the 128k-token default window)
    // should be excerpted around the highlighted passage inside margin comments.
    const filler = "Long manuscript filler paragraph for context budgeting. ".repeat(
      200,
    );
    const longBlocks: PlateValue = [
      { id: "intro", type: "p", children: [{ text: "Opening thesis line." }] },
      ...Array.from({ length: 24 }, (_, idx) => ({
        id: `before-${idx}`,
        type: "p",
        children: [{ text: filler }],
      })),
      {
        id: "mid",
        type: "p",
        children: [{ text: "Target sentence with a pivotal phrase to review." }],
      },
      ...Array.from({ length: 24 }, (_, idx) => ({
        id: `after-${idx}`,
        type: "p",
        children: [{ text: filler }],
      })),
    ];
    const longDoc = await seedDocument(longBlocks, "Long Manuscript");

    const origin = new URL(page.url()).origin;
    const createRes = await page.request.post(`/api/comments`, {
      headers: { origin },
      data: {
        docId: longDoc.id,
        quotedText: "pivotal phrase",
        initialMessage: "Report comment essay diagnostics",
      },
    });
    expect(createRes.ok(), `status=${createRes.status()}`).toBeTruthy();
    const created = (await createRes.json()) as { comment: { id: string } };

    const chatRes = await page.request.post(
      `/api/comments/${created.comment.id}/chat`,
      {
        headers: { origin },
        data: { highlightedText: "pivotal phrase" },
      },
    );
    expect(chatRes.ok(), `status=${chatRes.status()}`).toBeTruthy();
    const chatBody = (await chatRes.json()) as {
      comment: { messages: Array<{ role: string; content: string }> };
    };
    const reply = chatBody.comment.messages.at(-1)?.content ?? "";
    expect(reply).toContain("COMMENT_DIAGNOSTICS:");
    expect(reply).toContain("systemClock=false");
    expect(reply).toContain("userRequestContext=true");
    expect(reply).toContain("allUsersHaveRequestContext=true");
    expect(reply).toContain("toolsSorted=true");
    expect(reply).toContain("truncated=true");

    // Backdate turn 1's stored createdAt and send a follow-up turn: turn 1 must
    // keep its exact historical timestamp in [Request context] for prefix cache reuse.
    const sql = getSql();
    await sql`
      update document_comments
      set messages = jsonb_set(messages, '{0,createdAt}', '"2026-01-15T08:05:42.000Z"'::jsonb)
      where id = ${created.comment.id}
    `;
    const followUpPatch = await page.request.patch(
      `/api/comments/${created.comment.id}`,
      {
        headers: { origin },
        data: { message: "Report comment essay diagnostics" },
      },
    );
    expect(followUpPatch.ok()).toBeTruthy();

    const followUpChat = await page.request.post(
      `/api/comments/${created.comment.id}/chat`,
      {
        headers: { origin },
        data: { highlightedText: "pivotal phrase" },
      },
    );
    expect(followUpChat.ok()).toBeTruthy();
    const followUpBody = (await followUpChat.json()) as {
      comment: { messages: Array<{ role: string; content: string }> };
    };
    const followUpReply = followUpBody.comment.messages.at(-1)?.content ?? "";
    expect(followUpReply).toContain("allUsersHaveRequestContext=true");
    expect(followUpReply).toContain("userTimestamps=2026-01-15T08:05:00.000Z,");
    expect(followUpReply).toContain("toolsSorted=true");
  });

  test("shows live thinking feedback and streams text progressively without gzip buffering", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Paragraph for streaming UX verification."),
      "Streaming Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Record live DOM snapshots during the stream so progressive arrival is verified
    // deterministically without depending on Playwright's polling interval.
    await page.evaluate(() => {
      const log: Array<{
        reasoningStatus: string | null;
        reasoningText: string;
        assistantText: string;
      }> = [];
      (window as unknown as { __streamSnapshots?: typeof log }).__streamSnapshots =
        log;
      const record = () => {
        const msg = document.querySelector('[data-role="assistant"]');
        if (!msg) return;
        const reasoningEl = msg.querySelector('[data-testid="assistant-reasoning"]');
        log.push({
          reasoningStatus: reasoningEl?.getAttribute("data-status") ?? null,
          reasoningText: reasoningEl?.textContent ?? "",
          assistantText: msg.textContent ?? "",
        });
      };
      const observer = new MutationObserver(record);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        characterData: true,
        attributes: true,
      });
    });

    const chatResponsePromise = page.waitForResponse(
      (res) => res.url().includes("/api/chat") && res.request().method() === "POST",
    );

    await page
      .getByLabel("Message input")
      .fill("Stream reasoning and text progressively");
    await page.getByLabel("Send message").click();

    const assistantMsg = page.locator('[data-role="assistant"]').first();
    const reasoning = page.getByTestId("assistant-reasoning");

    // Final text settles cleanly and reasoning collapses into expandable "Thought"
    await expect(assistantMsg).toContainText("and final streamed clause.", {
      timeout: 10_000,
    });
    await expect(reasoning).toHaveAttribute("data-status", "complete");
    await expect(reasoning).toContainText("Thought");

    // Verify both live thinking feedback AND progressive partial text appeared mid-stream
    const snapshots = await page.evaluate(
      () =>
        (
          window as unknown as {
            __streamSnapshots?: Array<{
              reasoningStatus: string | null;
              reasoningText: string;
              assistantText: string;
            }>;
          }
        ).__streamSnapshots ?? [],
    );

    expect(
      snapshots.some(
        (s) =>
          s.reasoningStatus === "running" && s.reasoningText.includes("Thinking…"),
      ),
    ).toBe(true);

    expect(
      snapshots.some(
        (s) =>
          s.assistantText.includes("First streamed clause") &&
          !s.assistantText.includes("and final streamed clause."),
      ),
    ).toBe(true);

    await reasoning.getByRole("button").click();
    await expect(reasoning).toContainText(
      "Inspecting the draft structure before composing a reply.",
    );

    // SSE headers explicitly forbid compression/buffering transforms
    const chatResponse = await chatResponsePromise;
    expect(chatResponse.headers()["cache-control"]).toContain("no-transform");
    expect(chatResponse.headers()["content-encoding"]).toBeUndefined();
  });

  test("flashes added and removed text briefly when the assistant edits prose via sidebar or margin comments", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "p-main",
          type: "p",
          children: [{ text: "The quick brown fox jumps over the lazy dog." }],
        },
        {
          id: "p-extra",
          type: "p",
          children: [{ text: "Removable trailing paragraph." }],
        },
      ],
      "Visual Edit Cues Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Record transient sub-second flash elements deterministically via MutationObserver.
    await page.evaluate(() => {
      const log: Array<{
        added: string[];
        removed: Array<{ text: string; kind: string | null }>;
      }> = [];
      (window as unknown as { __flashEvents?: typeof log }).__flashEvents = log;
      const capture = () => {
        const added = Array.from(
          document.querySelectorAll('[data-agent-edit-flash="added"]'),
        ).map((el) => el.textContent ?? "");
        const removed = Array.from(
          document.querySelectorAll('[data-agent-edit-flash="removed"]'),
        ).map((el) => ({
          text: el.textContent ?? "",
          kind: el.getAttribute("data-agent-edit-removed-kind"),
        }));
        if (added.length > 0 || removed.length > 0) {
          log.push({ added, removed });
        }
      };
      const observer = new MutationObserver(capture);
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
      });
    });

    // 1. Sidebar inline replacement + inline deletion
    await page
      .getByLabel("Message input")
      .fill(
        "Update the paragraph so it says exactly: The swift amber fox jumps over the dog.",
      );
    await page.getByLabel("Send message").click();

    await expect(page.getByTestId("plate-editor")).toContainText(
      "The swift amber fox jumps over the dog.",
      { timeout: 15_000 },
    );

    // Transient cues disappear automatically after the sub-second animation
    await expect(page.locator("[data-agent-edit-flash]")).toHaveCount(0, {
      timeout: 5_000,
    });

    const editEvents = await page.evaluate(
      () =>
        (
          window as unknown as {
            __flashEvents?: Array<{
              added: string[];
              removed: Array<{ text: string; kind: string | null }>;
            }>;
          }
        ).__flashEvents ?? [],
    );

    expect(
      editEvents.some((e) =>
        e.added.some((text) => text.includes("swift amber")),
      ),
    ).toBe(true);
    expect(
      editEvents.every((e) =>
        e.added.every((text) => !text.includes("fox jumps over")),
      ),
    ).toBe(true);
    expect(
      editEvents.some((e) =>
        e.removed.some((r) => r.text.includes("quick brown")),
      ),
    ).toBe(true);
    expect(
      editEvents.some((e) =>
        e.removed.some(
          (r) => r.text.includes("lazy") && r.kind === "inline-delete",
        ),
      ),
    ).toBe(true);

    // Decoration state never leaks into editor.children
    const editorJson = JSON.stringify(await getEditorValue(page));
    expect(editorJson).not.toContain("agentEditFlash");

    // 2. Sidebar full block deletion shows a block-level removal cue
    await page.evaluate(() => {
      const w = window as unknown as { __flashEvents?: unknown[] };
      if (w.__flashEvents) w.__flashEvents.length = 0;
    });
    await page.getByLabel("Message input").fill("Delete the second paragraph.");
    await page.getByLabel("Send message").click();

    await expect(page.getByTestId("plate-editor")).not.toContainText(
      "Removable trailing paragraph.",
      { timeout: 15_000 },
    );
    await expect(page.locator("[data-agent-edit-flash]")).toHaveCount(0, {
      timeout: 5_000,
    });

    const deleteBlockEvents = await page.evaluate(
      () =>
        (
          window as unknown as {
            __flashEvents?: Array<{
              added: string[];
              removed: Array<{ text: string; kind: string | null }>;
            }>;
          }
        ).__flashEvents ?? [],
    );
    expect(
      deleteBlockEvents.some((e) =>
        e.removed.some(
          (r) =>
            r.text.includes("Removable trailing paragraph.") &&
            r.kind === "block",
        ),
      ),
    ).toBe(true);

    // 3. Margin comment "Ask Wale" replacement flashes added & removed spans too
    await page.evaluate(() => {
      const w = window as unknown as { __flashEvents?: unknown[] };
      if (w.__flashEvents) w.__flashEvents.length = 0;

      const editor = window.waleEditor;
      if (!editor) throw new Error("Editor not mounted");
      const block = editor.children[0] as {
        children: Array<{ text?: string }>;
      };
      for (let i = 0; i < block.children.length; i++) {
        const text = block.children[i]?.text ?? "";
        const start = text.indexOf("swift amber");
        if (start !== -1) {
          editor.tf.focus({
            at: {
              anchor: { path: [0, i], offset: start },
              focus: {
                path: [0, i],
                offset: start + "swift amber".length,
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
    await draft.getByLabel("New comment").fill("Replace this with golden");
    await draft.getByRole("button", { name: "Ask Wale" }).click();

    await expect(page.getByTestId("plate-editor")).toContainText(
      "The golden fox jumps over the dog.",
      { timeout: 15_000 },
    );
    await expect(page.locator("[data-agent-edit-flash]")).toHaveCount(0, {
      timeout: 5_000,
    });

    const commentEditEvents = await page.evaluate(
      () =>
        (
          window as unknown as {
            __flashEvents?: Array<{
              added: string[];
              removed: Array<{ text: string; kind: string | null }>;
            }>;
          }
        ).__flashEvents ?? [],
    );
    expect(
      commentEditEvents.some((e) =>
        e.added.some((text) => text.includes("golden")),
      ),
    ).toBe(true);
    expect(
      commentEditEvents.some((e) =>
        e.removed.some((r) => r.text.includes("swift amber")),
      ),
    ).toBe(true);
  });

  test("applies surgical replace_substring edits while preserving bold marks and links", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "b1",
          type: "p",
          children: [
            { text: "In " },
            { text: "Paris", bold: true },
            { text: ", " },
            {
              type: "a",
              url: "https://example.com/guide",
              children: [{ text: "local writers" }],
            },
            { text: " say their going to publish tomorrow." },
          ],
        },
      ],
      "Surgical Copyedit Draft",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await page
      .getByLabel("Message input")
      .fill('Please replace "their going" with "they\'re going".');
    await page.getByLabel("Send message").click();

    await expect(
      page.getByText("Updated the document using the available tools."),
    ).toBeVisible({ timeout: 15_000 });

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(getNodeText(value)).toBe(
        "In Paris, local writers say they're going to publish tomorrow.",
      );
      expect(value[0]).toMatchObject({
        type: "p",
        children: [
          { text: "In " },
          { text: "Paris", bold: true },
          { text: ", " },
          {
            type: "a",
            url: "https://example.com/guide",
            children: [{ text: "local writers" }],
          },
          { text: " say they're going to publish tomorrow." },
        ],
      });
    }).toPass({ timeout: 10_000 });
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

  test("edits and reviews multi-paragraph blockquotes in place without appending stray leaves", async ({
    page,
  }) => {
    const doc = await seedDocument(
      [
        {
          id: "q1",
          type: "blockquote",
          children: [
            {
              type: "p",
              children: [
                {
                  text: "Why would I want my eng to spend time building a ",
                },
                { text: "new CRM", bold: true },
                { text: " from scratch? No way." },
              ],
            },
            {
              type: "p",
              children: [{ text: "-Series B founder/CEO" }],
            },
          ],
        },
        {
          id: "p2",
          type: "p",
          children: [{ text: "Founders repeat this objection every week." }],
        },
      ],
      "Multi-Paragraph Blockquote Draft",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    // Propose replacing the hyphen attribution with an em dash via diff review (Cmd+Enter)
    const composer = page.getByLabel("Message input");
    await composer.fill(
      'Please replace "-Series B founder/CEO" with "—Series B founder/CEO".',
    );
    await composer.press("Meta+Enter");

    const reviewPaper = page.getByTestId("proposal-review-paper");
    await expect(reviewPaper).toBeVisible({ timeout: 15_000 });
    await expect(page.getByTestId("proposal-review-bar")).toContainText(
      "1 of 1 change to review",
    );
    await expect(reviewPaper.locator("blockquote p")).toHaveCount(2);
    await expect(
      reviewPaper.locator('[data-review-diff="removed"]'),
    ).toHaveText("-");
    await expect(
      reviewPaper.locator('[data-review-diff="added"]'),
    ).toHaveText("—");

    // Accept the review hunk and verify exact Plate tree structure (2 <p> children, no stray text leaf)
    await page.getByTestId("review-hunk-accept").click();
    await expect(reviewPaper).toHaveCount(0);

    await expect(async () => {
      const value = await getEditorValue(page);
      expect(value).toHaveLength(2);
      expect(value[0]).toMatchObject({
        id: "q1",
        type: "blockquote",
        children: [
          {
            type: "p",
            children: [
              {
                text: "Why would I want my eng to spend time building a ",
              },
              { text: "new CRM", bold: true },
              { text: " from scratch? No way." },
            ],
          },
          {
            type: "p",
            children: [{ text: "—Series B founder/CEO" }],
          },
        ],
      });
    }).toPass({ timeout: 10_000 });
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
