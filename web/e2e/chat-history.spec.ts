import { streamText } from "ai";
import { createMockAssistantModel } from "../lib/assistant/mock-model";
import { prepareAssistantCall } from "../lib/assistant/run-assistant";
import { writeDocumentChatSession } from "../lib/document/storage";
import { test, expect } from "./helpers/test";
import {
  createParagraphDocument,
  getNodeText,
  readStoredChatSession,
  readStoredChatSessions,
  readStoredDocument,
  readStoredDocumentMeta,
  resetTestDatabase,
  seedDocument,
} from "./helpers/storage";

test.describe("Chat Sessions", () => {
  test.afterEach(async () => {
    await resetTestDatabase();
  });

  test("persists per-file chat sessions in Postgres across reloads, follow-ups, and file switches", async ({
    page,
  }) => {
    const d1 = await seedDocument(
      createParagraphDocument("Essay one"),
      "Essay One",
    );
    const d2 = await seedDocument(
      createParagraphDocument("Essay two"),
      "Essay Two",
    );

    await page.goto(`/d/${d1.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const resetButton = page.getByTestId("reset-session-button");
    await expect(resetButton).toBeDisabled();

    const composer = page.locator(".aui-composer-input").first();
    await composer.fill("Message for essay one");
    await composer.press("Enter");

    await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(resetButton).toBeEnabled();

    await expect(async () => {
      const session = await readStoredChatSession(d1.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    // Full page reload restores the exact saved session from Postgres
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(page.locator('[data-role="user"]')).toContainText([
      "Message for essay one",
    ]);
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1);

    // Follow-up message after reload continues the same session and persists
    await page.locator(".aui-composer-input").first().fill("Follow-up on essay one");
    await page.locator(".aui-composer-input").first().press("Enter");

    await expect(page.locator('[data-role="assistant"]')).toHaveCount(2, {
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(d1.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(4);
    }).toPass({ timeout: 5_000 });

    // Switching to another file starts its own independent session
    await page.getByTestId("file-explorer").getByText("Essay Two").click();
    await page.waitForURL(`**/d/${d2.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.getByTestId("reset-session-button")).toBeDisabled();

    await page.locator(".aui-composer-input").first().fill("Message for essay two");
    await page.locator(".aui-composer-input").first().press("Enter");
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(d2.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    // Switching back to Essay One restores its two-turn session intact
    await page.getByTestId("file-explorer").getByText("Essay One").click();
    await page.waitForURL(`**/d/${d1.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    await expect(page.locator('[data-role="user"]')).toContainText([
      "Message for essay one",
      "Follow-up on essay one",
    ]);
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(2);
  });

  test("resets a file's chat session in UI and Postgres via the New session button", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Draft paragraph"),
      "Resettable Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const composer = page.locator(".aui-composer-input").first();
    await composer.fill("First session question");
    await composer.press("Enter");

    await expect(page.locator('[data-role="assistant"]').first()).toBeVisible({
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    // Cancelling the inline confirmation leaves the session untouched
    await page.getByTestId("reset-session-button").click();
    await page.getByRole("button", { name: "Cancel" }).click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "First session question",
    ]);

    // Type a queued draft before resetting to confirm New session keeps it intact
    await composer.fill("Queued prompt for the fresh session");

    // Confirming clears the session in UI and Postgres without wiping the composer draft
    await page.getByTestId("reset-session-button").click();
    await page.getByTestId("confirm-reset-session").click();

    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(0);
    await expect(page.getByText("Hello there!")).toBeVisible();
    await expect(page.getByTestId("reset-session-button")).toBeDisabled();
    await expect(page.locator(".aui-composer-input").first()).toHaveValue(
      "Queued prompt for the fresh session",
    );

    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      expect(session.messages).toHaveLength(0);
    }).toPass({ timeout: 5_000 });

    // Reloading confirms the reset persisted in Postgres
    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.getByText("Hello there!")).toBeVisible();

    // Starting a brand-new session after reset saves cleanly
    await page.locator(".aui-composer-input").first().fill("Brand new session");
    await page.locator(".aui-composer-input").first().press("Enter");

    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(async () => {
      const session = await readStoredChatSession(doc.id);
      expect(session.messages.length).toBeGreaterThanOrEqual(2);
    }).toPass({ timeout: 5_000 });

    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Brand new session",
    ]);
    await expect(page.locator('[data-role="user"]')).toHaveCount(1);
  });

  test("supports multiple concurrent chat session tabs that persist across reloads until cleared or closed", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Long essay draft for multi-session work."),
      "Multi-Session Essay",
    );

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const tabs = page.getByTestId("chat-session-tab");
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toContainText("New chat");

    // 1. Send a message in Tab 1 -> the title model names the tab once the
    // reply settles (the mock keeps the prompt's first three words)
    const composer = page.locator(".aui-composer-input").first();
    await composer.fill("Note that tab one is for polish");
    await composer.press("Enter");
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });
    await expect(tabs.first()).toHaveText("Note that tab");

    // Queue a draft in Tab 1 before opening Tab 2
    await composer.fill("Queued tab one follow-up");

    // 2. Add Tab 2 via the "+" button
    await page.getByTestId("add-session-tab").click();
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);
    await expect(page.locator(".aui-composer-input").first()).toHaveValue("");

    // Send a separate conversation in Tab 2
    await page
      .locator(".aui-composer-input")
      .first()
      .fill("Note that tab two is for strategy");
    await page.locator(".aui-composer-input").first().press("Enter");
    await expect(page.locator('[data-role="assistant"]')).toHaveCount(1, {
      timeout: 15_000,
    });

    // Double-click Tab 2 to give it a custom name
    await tabs.nth(1).dblclick();
    const renameInput = page.getByTestId("rename-session-input");
    await expect(renameInput).toBeVisible();
    await renameInput.fill("Strategy");
    await renameInput.press("Enter");
    await expect(tabs.nth(1)).toContainText("Strategy");

    // Confirm both tabs persisted in Postgres
    await expect(async () => {
      const stored = await readStoredChatSessions(doc.id);
      expect(stored.sessions).toHaveLength(2);
      expect(stored.sessions[0].session.messages.length).toBeGreaterThanOrEqual(2);
      expect(stored.sessions[1].session.messages.length).toBeGreaterThanOrEqual(2);
      expect(stored.sessions[0]).toMatchObject({
        title: "Note that tab",
        generatedTitle: true,
      });
      expect(stored.sessions[1].title).toBe("Strategy");
    }).toPass({ timeout: 5_000 });

    // Switching back to Tab 1 restores both its history and queued composer draft
    await tabs.first().click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab one is for polish",
    ]);
    await expect(page.locator(".aui-composer-input").first()).toHaveValue(
      "Queued tab one follow-up",
    );

    // Switch back to Tab 2 ("Strategy") and reload the browser completely
    await tabs.nth(1).click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab two is for strategy",
    ]);

    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);

    // Both tabs, custom name, active tab selection, and both histories survive reload
    await expect(tabs).toHaveCount(2);
    await expect(tabs.nth(1)).toHaveAttribute("aria-selected", "true");
    await expect(tabs.nth(1)).toContainText("Strategy");
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab two is for strategy",
    ]);

    // Clearing Tab 2 wipes ONLY Tab 2 while keeping Tab 1 intact
    await page.getByTestId("reset-session-button").click();
    await page.getByTestId("confirm-reset-session").click();
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);

    await tabs.first().click();
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab one is for polish",
    ]);

    // Closing Tab 2 removes it permanently and survives reload
    await tabs.nth(1).hover();
    await tabs.nth(1).getByTestId("close-session-tab").click();
    await expect(tabs).toHaveCount(1);

    await expect(async () => {
      const stored = await readStoredChatSessions(doc.id);
      expect(stored.sessions).toHaveLength(1);
    }).toPass({ timeout: 5_000 });

    await page.reload();
    await page.waitForFunction(() => !!window.waleEditor);
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).toHaveText("Note that tab");
    await expect(page.locator('[data-role="user"]')).toContainText([
      "Note that tab one is for polish",
    ]);

    // Closing the last remaining tab starts a brand-new empty session
    const lastTabId = await tabs.first().getAttribute("data-session-id");
    await tabs.first().getByTestId("close-session-tab").click();
    await expect(tabs).toHaveCount(1);
    await expect(tabs.first()).not.toHaveAttribute(
      "data-session-id",
      lastTabId ?? "",
    );
    await expect(tabs.first()).toContainText("New chat");
    await expect(page.locator('[data-role="user"]')).toHaveCount(0);

    await expect(async () => {
      const stored = await readStoredChatSessions(doc.id);
      expect(stored.sessions).toHaveLength(1);
      expect(stored.sessions[0].session.messages).toHaveLength(0);
    }).toPass({ timeout: 5_000 });
  });

  test("stopping mid-run cancels cleanly, recovers incomplete tool calls, and records partial usage on abort", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Original paragraph."),
      "Abort Recovery Draft",
    );

    await test.step("Seed a cancelled turn with an incomplete tool call and stop an active stream", async () => {
      await writeDocumentChatSession(doc.id, {
        headId: "a-cancelled",
        messages: [
          {
            parentId: null,
            message: {
              id: "u-cancelled",
              role: "user",
              parts: [{ type: "text", text: "Read and edit this." }],
            },
          },
          {
            parentId: "u-cancelled",
            message: {
              id: "a-cancelled",
              role: "assistant",
              parts: [
                {
                  type: "tool-read_document",
                  toolCallId: "aborted-call-1",
                  state: "input-available",
                  input: { documentId: doc.id },
                } as unknown as { type: "text"; text: string },
              ],
            },
          },
        ],
      });

      await page.goto(`/d/${doc.id}`);
      await page.waitForFunction(() => !!window.waleEditor);

      // An interrupted tool call without a result renders as failed, not succeeded.
      const incompletePill = page.getByTestId("tool-status-read_document").first();
      await expect(incompletePill).toContainText("Couldn’t read document");
      await expect(incompletePill).toHaveAttribute("data-status", "complete");
      await expect(incompletePill).toHaveAttribute("data-failed", "true");

      let firstRequestSeen = false;
      let releaseFirstRequest: (() => void) | undefined;
      await page.route("**/api/chat", async (route) => {
        if (!firstRequestSeen) {
          firstRequestSeen = true;
          await new Promise<void>((resolve) => {
            releaseFirstRequest = resolve;
          });
          await route.abort("aborted").catch(() => {});
          return;
        }
        await route.continue();
      });

      const composer = page.getByLabel("Message input");
      await composer.fill('Please replace "Original" with "Cancelled".');
      await page.getByLabel("Send message").click();

      const stopBtn = page.getByRole("button", { name: "Stop generating" });
      await expect(stopBtn).toBeVisible();
      await stopBtn.click();
      releaseFirstRequest?.();
      await expect(page.getByLabel("Send message")).toBeVisible();
    });

    await test.step("Follow-up message in the same tab succeeds over incomplete tool history", async () => {
      const composer = page.getByLabel("Message input");
      await composer.fill('Please replace "Original" with "Recovered".');
      await page.getByLabel("Send message").click();

      await expect(
        page.getByText("Updated the document using the available tools."),
      ).toBeVisible();
      await expect(page.getByTestId("plate-editor")).toContainText(
        "Recovered paragraph.",
      );
      await expect(async () => {
        const session = await readStoredChatSession(doc.id);
        expect(session.messages.length).toBeGreaterThanOrEqual(4);
      }).toPass({ timeout: 5_000 });
    });

    await test.step("Aborting mid-tool-loop records completed-step usage and skips later edits", async () => {
      const abortDoc = await seedDocument(
        createParagraphDocument("Unchanged after abort."),
        "Abort Usage Draft",
      );
      const controller = new AbortController();
      const mockProvider = (() =>
        createMockAssistantModel()) as unknown as NonNullable<
        Parameters<typeof prepareAssistantCall>[1]
      >["provider"];

      const callOptions = await prepareAssistantCall(
        {
          mode: "chat",
          model: "mock-document-edit",
          document: { id: abortDoc.id },
          messages: [
            {
              id: "u1",
              role: "user",
              parts: [
                {
                  type: "text",
                  text: 'Please replace "Unchanged" with "Should never land".',
                },
              ],
            },
          ],
        },
        { abortSignal: controller.signal, provider: mockProvider },
      );

      const result = streamText(callOptions);
      let startSteps = 0;
      for await (const part of result.fullStream) {
        if (part.type === "start-step") {
          startSteps += 1;
          if (startSteps === 2) {
            controller.abort(new DOMException("User stopped", "AbortError"));
          }
        }
      }

      await expect
        .poll(async () => {
          const meta = await readStoredDocumentMeta(abortDoc.id);
          return meta.usage["mock-document-edit"]?.inputTokens ?? 0;
        })
        .toBe(100);

      const meta = await readStoredDocumentMeta(abortDoc.id);
      expect(meta.usage["mock-document-edit"]?.outputTokens).toBe(10);
      expect(meta.lastReplyUsage?.steps).toBe(1);
      expect(getNodeText(await readStoredDocument(abortDoc.id))).toBe(
        "Unchanged after abort.",
      );
    });
  });

  test("renders accurate failure labels and subtle styling for failed tool calls and activity groups", async ({
    page,
  }) => {
    const doc = await seedDocument(
      createParagraphDocument("Draft for failed tool pill rendering."),
      "Tool Failures Draft",
    );

    await writeDocumentChatSession(doc.id, {
      headId: "a-failed-tools",
      messages: [
        {
          parentId: null,
          message: {
            id: "u-failed-tools",
            role: "user",
            parts: [{ type: "text", text: "Check sources and add a comment." }],
          },
        },
        {
          parentId: "u-failed-tools",
          message: {
            id: "a-failed-tools",
            role: "assistant",
            parts: [
              {
                type: "tool-read_document",
                toolCallId: "tc-ok-read",
                state: "output-available",
                input: { documentId: doc.id },
                output: {
                  ok: true,
                  documentId: doc.id,
                  content: "a".repeat(4500),
                },
              } as unknown as { type: "text"; text: string },
              {
                type: "tool-read_webpage",
                toolCallId: "tc-fail-webpage",
                state: "output-available",
                input: { url: "https://example.com/blocked" },
                output: { ok: false, error: "Firecrawl error: HTTP 403" },
              } as unknown as { type: "text"; text: string },
              {
                type: "tool-add_comment",
                toolCallId: "tc-error-comment",
                state: "output-error",
                input: { documentId: doc.id, quotedText: "missing", comment: "Note" },
                errorText: "Comment anchor not found",
              } as unknown as { type: "text"; text: string },
              {
                type: "tool-read_feedback",
                toolCallId: "tc-fail-feedback",
                state: "output-available",
                input: { documentId: doc.id },
                output: { ok: false, error: "Could not load feedback" },
              } as unknown as { type: "text"; text: string },
              {
                type: "tool-update_memory",
                toolCallId: "tc-ok-memory",
                state: "output-available",
                input: {
                  action: "replace",
                  content: "private-memory-secret-never-shown",
                },
                output: { ok: true, message: "Updated memory." },
              } as unknown as { type: "text"; text: string },
              {
                type: "text",
                text: "I ran into a few tool errors while checking those sources.",
              },
            ],
          },
        },
      ],
    });

    await page.goto(`/d/${doc.id}`);
    await page.waitForFunction(() => !!window.waleEditor);

    const group = page.getByTestId("assistant-activity-group");
    await expect(group).toBeVisible();
    await expect(group).toHaveAttribute("data-status", "complete");
    await expect(group).toHaveAttribute("data-failed", "true");
    await expect(group.locator("button").first()).toContainText("3 failed");

    await group.locator("button").first().click();

    const readDocPill = page.getByTestId("tool-status-read_document");
    await expect(readDocPill).toContainText("Read document");
    await expect(readDocPill).toHaveAttribute("data-status", "complete");
    await expect(readDocPill).not.toHaveAttribute("data-failed", "true");

    const webpagePill = page.getByTestId("web-tool-read_webpage");
    await expect(webpagePill).toContainText("Couldn’t read example.com/blocked");
    await expect(webpagePill).toHaveAttribute("data-status", "complete");
    await expect(webpagePill).toHaveAttribute("data-failed", "true");

    const commentPill = page.getByTestId("tool-status-add_comment");
    await expect(commentPill).toContainText("Couldn’t add comment");
    await expect(commentPill).toHaveAttribute("data-status", "complete");
    await expect(commentPill).toHaveAttribute("data-failed", "true");

    const feedbackPill = page.getByTestId("tool-status-read_feedback");
    await expect(feedbackPill).toContainText("Couldn’t read feedback");
    await expect(feedbackPill).toHaveAttribute("data-status", "complete");
    await expect(feedbackPill).toHaveAttribute("data-failed", "true");

    // Tool call inspector stays unmounted until expanded, bounds large output,
    // surfaces failure messages, redacts memory content, and collapses cleanly.
    const inspectors = page.getByTestId("tool-call-inspector");
    await expect(inspectors).toHaveCount(0);

    await readDocPill.click();
    await expect(readDocPill).toHaveAttribute("aria-expanded", "true");
    await expect(inspectors).toHaveCount(1);
    await expect(
      inspectors.first().getByTestId("tool-call-inspector-input"),
    ).toContainText(doc.id);
    await expect(
      inspectors.first().getByTestId("tool-call-inspector-output"),
    ).toContainText("… (truncated)");
    await readDocPill.click();
    await expect(readDocPill).toHaveAttribute("aria-expanded", "false");
    await expect(inspectors).toHaveCount(0);

    await webpagePill.click();
    await expect(
      inspectors.first().getByTestId("tool-call-inspector-error"),
    ).toContainText("Firecrawl error: HTTP 403");
    await expect(
      inspectors.first().getByTestId("tool-call-inspector-input"),
    ).toContainText("https://example.com/blocked");
    await webpagePill.click();
    await expect(inspectors).toHaveCount(0);

    await commentPill.click();
    await expect(
      inspectors.first().getByTestId("tool-call-inspector-error"),
    ).toContainText("Comment anchor not found");
    await commentPill.click();

    const memoryPill = page.getByTestId("tool-status-update_memory");
    await memoryPill.click();
    await expect(
      inspectors.first().getByTestId("tool-call-inspector-input"),
    ).toContainText('"action": "replace"');
    await expect(
      inspectors.first().getByTestId("tool-call-inspector-output"),
    ).toContainText("Updated memory.");
    await expect(inspectors.first()).not.toContainText(
      "private-memory-secret-never-shown",
    );
    await memoryPill.click();
    await expect(inspectors).toHaveCount(0);
  });
});
