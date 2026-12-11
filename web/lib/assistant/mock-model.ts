import type {
  LanguageModelV4Prompt,
  LanguageModelV4ToolResultPart,
} from "@ai-sdk/provider";
import { simulateReadableStream } from "ai";
import { MockLanguageModelV4 } from "ai/test";
import {
  ACTIVE_DOCUMENT_ID_PREFIX,
  HIGHLIGHTED_TEXT_HEADING,
  REQUEST_CONTEXT_HEADER,
} from "./prompt";

/**
 * Builds the minimal token accounting payload the mock streaming responses need
 * in order to resemble real AI SDK responses.
 */
function createUsage() {
  return {
    inputTokens: {
      total: 100,
      noCache: 30,
      cacheRead: 70,
      cacheWrite: 10,
    },
    outputTokens: {
      total: 10,
      text: 10,
      reasoning: undefined,
    },
  };
}

let mockToolCallSequence = 0;

function nextMockToolCallId(prefix: string): string {
  mockToolCallSequence += 1;
  return `${prefix}-${mockToolCallSequence}`;
}

/**
 * Simulates a model step that decides to call a tool and then stops so the
 * outer assistant loop can execute that tool result.
 */
function createToolStep(toolCallId: string, toolName: string, input: unknown) {
  return createMultiToolStep([
    { toolCallId: nextMockToolCallId(toolCallId), toolName, input },
  ]);
}

/**
 * Simulates a single model step issuing multiple tool calls in parallel.
 */
function createMultiToolStep(
  calls: Array<{ toolCallId: string; toolName: string; input: unknown }>,
) {
  return {
    stream: simulateReadableStream({
      chunks: [
        ...calls.map((call) => ({
          type: "tool-call" as const,
          toolCallId: call.toolCallId,
          toolName: call.toolName,
          input: JSON.stringify(call.input),
        })),
        {
          type: "finish" as const,
          finishReason: { unified: "tool-calls" as const, raw: "tool-calls" },
          usage: createUsage(),
        },
      ],
    }),
  };
}

/**
 * Simulates the final text response after the mock tool flow completes.
 */
function createTextStep(text: string) {
  return {
    stream: simulateReadableStream({
      chunks: [
        { type: "text-start" as const, id: "text-1" },
        { type: "text-delta" as const, id: "text-1", delta: text },
        { type: "text-end" as const, id: "text-1" },
        {
          type: "finish" as const,
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: createUsage(),
        },
      ],
    }),
  };
}

function getSystemText(prompt: LanguageModelV4Prompt): string {
  return prompt
    .filter(
      (message): message is Extract<(typeof prompt)[number], { role: "system" }> =>
        message.role === "system",
    )
    .map((message) => message.content)
    .join("\n");
}

/**
 * Extracts the latest user-authored text from the prompt transcript.
 * The mock model only needs a tiny slice of the conversation so the tests can
 * steer what rewrite should be requested.
 */
function getLastUserText(prompt: LanguageModelV4Prompt): string {
  const userMessages = prompt.filter(
    (message): message is Extract<(typeof prompt)[number], { role: "user" }> =>
      message.role === "user",
  );

  const lastUserMessage = userMessages.at(-1);
  if (!lastUserMessage) {
    return "";
  }

  return lastUserMessage.content
    .filter(
      (
        part,
      ): part is Extract<
        (typeof lastUserMessage.content)[number],
        { type: "text" }
      > =>
        part.type === "text" &&
        !part.text.trimStart().startsWith(REQUEST_CONTEXT_HEADER),
    )
    .map((part) => part.text)
    .join("\n");
}

function inspectMemory(prompt: LanguageModelV4Prompt, userText: string) {
  const question = userText.match(/^Show saved preferences(?: about (.+))?$/);
  if (!question) return;
  const saved = getSystemText(prompt).match(/<saved_memory>\n([\s\S]*?)\n<\/saved_memory>/);
  if (!saved) return "Memory unavailable";
  const topic = question[1];
  if (!topic) return `Saved preferences: ${saved[1] || "empty"}`;
  const matches = saved[1].split("\n").filter((line) => line.includes(topic));
  return matches.length ? matches.join("\n") : `Nothing saved about ${topic}.`;
}

function getLastUserRawText(prompt: LanguageModelV4Prompt): string {
  const userMessages = prompt.filter(
    (message): message is Extract<(typeof prompt)[number], { role: "user" }> =>
      message.role === "user",
  );
  const lastUserMessage = userMessages.at(-1);
  if (!lastUserMessage) return "";
  return lastUserMessage.content
    .filter((part) => part.type === "text")
    .map((part) => part.text)
    .join("\n");
}

/**
 * Scans backwards through the prompt to find the most recent result for a
 * specific tool call. That mirrors how the real model would see tool outputs in
 * later reasoning steps.
 */
function getToolResult<T>(
  prompt: LanguageModelV4Prompt,
  toolName: string,
): T | undefined {
  for (
    let messageIndex = prompt.length - 1;
    messageIndex >= 0;
    messageIndex--
  ) {
    const message = prompt[messageIndex];
    if (!Array.isArray(message.content)) {
      continue;
    }

    const toolResult = message.content.find(
      (part): part is LanguageModelV4ToolResultPart =>
        part.type === "tool-result" && part.toolName === toolName,
    );

    if (toolResult) {
      return toolResult.output.type === "json"
        ? (toolResult.output.value as T)
        : undefined;
    }
  }

  return undefined;
}

/**
 * Pulls a requested replacement phrase out of the latest user message using a
 * couple of lightweight patterns. The heuristic stays intentionally tiny
 * because its job is only to keep tests readable, not to be clever.
 */
function extractRequestedRewrite(userText: string): string {
  const exactRewriteMatch = userText.match(/says exactly:\s*(.+)$/i);
  if (exactRewriteMatch) {
    return exactRewriteMatch[1].trim().replace(/^"(.*)"$/, "$1");
  }

  const sayRewriteMatch = userText.match(/to say:\s*(.+)$/i);
  if (sayRewriteMatch) {
    return sayRewriteMatch[1].trim().replace(/^"(.*)"$/, "$1");
  }

  return "Updated by the mock assistant.";
}

/**
 * Scans backwards through the prompt since the latest user turn to find the
 * most recent result for a specific tool call.
 */
function getToolResultSinceLastUser<T>(
  prompt: LanguageModelV4Prompt,
  toolName: string,
): T | undefined {
  for (
    let messageIndex = prompt.length - 1;
    messageIndex >= 0;
    messageIndex--
  ) {
    const message = prompt[messageIndex];
    if (message.role === "user") {
      break;
    }
    if (!Array.isArray(message.content)) {
      continue;
    }

    const toolResult = message.content.find(
      (part): part is LanguageModelV4ToolResultPart =>
        part.type === "tool-result" && part.toolName === toolName,
    );

    if (toolResult) {
      return toolResult.output.type === "json"
        ? (toolResult.output.value as T)
        : undefined;
    }
  }

  return undefined;
}

function getActiveDocumentId(prompt: LanguageModelV4Prompt): string {
  const escaped = ACTIVE_DOCUMENT_ID_PREFIX.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  const pattern = new RegExp(`${escaped}([a-zA-Z0-9_-]+)`);
  const fromUser = getLastUserRawText(prompt).match(pattern)?.[1];
  if (fromUser) return fromUser;
  const fromSystem = getSystemText(prompt).match(pattern)?.[1];
  if (fromSystem) return fromSystem;
  return "";
}

type ReadDocumentResult = {
  ok?: boolean;
  documentId?: string;
  title?: string;
  revision: string;
  totalBlocks?: number;
  truncated?: boolean;
  range?: { startIndex: number; endIndex: number };
  missingBlockIds?: string[];
  blocks: Array<{ id: string; index?: number; type: string; text: string }>;
};

type ListArticlesResult = {
  ok: boolean;
  articles: Array<{
    documentId: string;
    title: string;
    isCurrent: boolean;
    deleted?: boolean;
  }>;
};

type CreateArticleResult = {
  ok: boolean;
  documentId: string;
  title: string;
  revision: string;
  url: string;
  emptyBlockId?: string;
};

type SearchArticlesResult = {
  ok: boolean;
  searchedArticleCount: number;
  results: Array<{
    documentId: string;
    title: string;
    matches: Array<{ blockId: string; snippet: string }>;
  }>;
};

function mockMultiArticleStep(
  prompt: LanguageModelV4Prompt,
  userText: string,
  activeDocId: string,
) {
  const scopedSearchMatch = userText.match(
    /^search in "([^"]+)" for "([^"]+)"/i,
  );
  if (scopedSearchMatch) {
    const targetTitles = scopedSearchMatch[1]
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean);
    const query = scopedSearchMatch[2];
    const list = getToolResultSinceLastUser<ListArticlesResult>(
      prompt,
      "list_articles",
    );
    if (!list) {
      return createToolStep("tool-list-articles", "list_articles", {});
    }
    const search = getToolResultSinceLastUser<SearchArticlesResult>(
      prompt,
      "search_articles",
    );
    if (!search) {
      const ids = list.articles
        .filter((a) => targetTitles.includes(a.title))
        .map((a) => a.documentId);
      return createToolStep("tool-search-articles", "search_articles", {
        query,
        documentIds: ids,
      });
    }
    const summary = search.results
      .map((r) => `${r.title} (${r.matches[0]?.snippet ?? "title match"})`)
      .join(" | ");
    return createTextStep(
      `Scoped search (${search.searchedArticleCount} searched): ${summary || "no matches"}`,
    );
  }

  const allSearchMatch = userText.match(/^search articles for "([^"]+)"/i);
  if (allSearchMatch) {
    const query = allSearchMatch[1];
    const search = getToolResultSinceLastUser<SearchArticlesResult>(
      prompt,
      "search_articles",
    );
    if (!search) {
      return createToolStep("tool-search-articles", "search_articles", {
        query,
      });
    }
    const summary = search.results
      .map((r) => `${r.title} (${r.matches[0]?.snippet ?? "title match"})`)
      .join(" | ");
    return createTextStep(
      `Found ${search.results.length} matching article(s): ${summary || "none"}`,
    );
  }
  const splitMatch = userText.match(/^split into "([^"]+)"/i);
  if (splitMatch) {
    const newTitle = splitMatch[1];
    const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
      prompt,
      "read_document",
    );
    if (!readResult) {
      return createToolStep("tool-read-document", "read_document", {
        documentId: activeDocId,
      });
    }
    const created = getToolResultSinceLastUser<CreateArticleResult>(
      prompt,
      "create_article",
    );
    if (!created) {
      return createToolStep("tool-create-article", "create_article", {
        title: newTitle,
      });
    }
    const editResult = getToolResultSinceLastUser<{ ok: boolean }>(
      prompt,
      "edit_document",
    );
    if (!editResult) {
      const blocksToMove = readResult.blocks.slice(1).map((b) => b.id);
      return createToolStep("tool-move-blocks", "edit_document", {
        documentId: created.documentId,
        baseRevision: created.revision,
        operations: [
          {
            type: "move_blocks",
            index: 0,
            sourceDocumentId: activeDocId,
            blockIds: blocksToMove.length > 0 ? blocksToMove : [readResult.blocks[0].id],
          },
          ...(created.emptyBlockId
            ? [{ type: "delete_block" as const, blockId: created.emptyBlockId }]
            : []),
        ],
      });
    }
    return createTextStep(
      `Split the rest of the draft into [${created.title}](${created.url}).`,
    );
  }

  const renameActiveMatch = userText.match(/^rename this article to "([^"]+)"/i);
  if (renameActiveMatch) {
    const renamed = getToolResultSinceLastUser<{ ok: boolean; title?: string }>(
      prompt,
      "rename_article",
    );
    if (!renamed) {
      return createToolStep("tool-rename-article", "rename_article", {
        documentId: activeDocId,
        title: renameActiveMatch[1],
      });
    }
    return createTextStep(`Renamed this article to "${renamed.title ?? renameActiveMatch[1]}".`);
  }

  const renameOtherMatch = userText.match(
    /^rename article "([^"]+)" to "([^"]+)"/i,
  );
  if (renameOtherMatch) {
    const list = getToolResultSinceLastUser<ListArticlesResult>(
      prompt,
      "list_articles",
    );
    if (!list) {
      return createToolStep("tool-list-articles", "list_articles", {});
    }
    const renamed = getToolResultSinceLastUser<{
      ok: boolean;
      documentId?: string;
      title?: string;
    }>(prompt, "rename_article");
    if (!renamed) {
      const target = list.articles.find((a) => a.title === renameOtherMatch[1]);
      return createToolStep("tool-rename-article", "rename_article", {
        documentId: target?.documentId ?? "missing",
        title: renameOtherMatch[2],
      });
    }
    return createTextStep(
      `Renamed it to [${renamed.title}](/d/${renamed.documentId}).`,
    );
  }

  if (/^delete this article\b/i.test(userText)) {
    const deleted = getToolResultSinceLastUser<{ ok: boolean; error?: string }>(
      prompt,
      "delete_article",
    );
    if (!deleted) {
      return createToolStep("tool-delete-article", "delete_article", {
        documentId: activeDocId,
      });
    }
    return createTextStep(
      deleted.ok
        ? "Deleted the article."
        : `Could not delete: ${deleted.error ?? "not allowed"}`,
    );
  }

  const deleteOtherMatch = userText.match(/^delete article "([^"]+)"/i);
  if (deleteOtherMatch) {
    const list = getToolResultSinceLastUser<ListArticlesResult>(
      prompt,
      "list_articles",
    );
    if (!list) {
      return createToolStep("tool-list-articles", "list_articles", {});
    }
    const deleted = getToolResultSinceLastUser<{
      ok: boolean;
      title?: string;
      error?: string;
    }>(prompt, "delete_article");
    if (!deleted) {
      const target = list.articles.find((a) => a.title === deleteOtherMatch[1]);
      return createToolStep("tool-delete-article", "delete_article", {
        documentId: target?.documentId ?? "missing",
      });
    }
    return createTextStep(
      deleted.ok
        ? `Deleted "${deleted.title ?? deleteOtherMatch[1]}".`
        : `Could not delete: ${deleted.error ?? "failed"}`,
    );
  }

  const inspectDeletedMatch = userText.match(
    /^inspect deleted article "([^"]+)"/i,
  );
  if (inspectDeletedMatch) {
    const list = getToolResultSinceLastUser<ListArticlesResult>(
      prompt,
      "list_articles",
    );
    if (!list) {
      return createToolStep("tool-list-articles", "list_articles", {
        includeDeleted: true,
      });
    }
    const read = getToolResultSinceLastUser<ReadDocumentResult>(
      prompt,
      "read_document",
    );
    if (!read) {
      const target = list.articles.find(
        (a) => a.title === inspectDeletedMatch[1] && a.deleted,
      );
      return createToolStep("tool-read-document", "read_document", {
        documentId: target?.documentId ?? "missing",
        includeDeleted: true,
      });
    }
    return createTextStep(
      `Deleted article "${read.title}" contains: ${read.blocks.map((b) => b.text).join(" ")}`,
    );
  }

  const appendOtherMatch = userText.match(
    /^append markdown to "([^"]+)":\s*([\s\S]+)$/i,
  );
  if (appendOtherMatch) {
    const list = getToolResultSinceLastUser<ListArticlesResult>(
      prompt,
      "list_articles",
    );
    if (!list) {
      return createToolStep("tool-list-articles", "list_articles", {});
    }
    const target = list.articles.find((a) => a.title === appendOtherMatch[1]);
    const read = getToolResultSinceLastUser<ReadDocumentResult>(
      prompt,
      "read_document",
    );
    if (!read) {
      return createToolStep("tool-read-document", "read_document", {
        documentId: target?.documentId ?? "missing",
      });
    }
    const edit = getToolResultSinceLastUser<{
      ok: boolean;
      documentId?: string;
      title?: string;
    }>(prompt, "edit_document");
    if (!edit) {
      return createToolStep("tool-edit-document", "edit_document", {
        documentId: target?.documentId ?? "missing",
        baseRevision: read.revision,
        operations: [
          {
            type: "insert_markdown",
            index: read.blocks.length,
            markdown: appendOtherMatch[2].trim(),
          },
        ],
      });
    }
    return createTextStep(
      `Appended markdown to [${edit.title ?? appendOtherMatch[1]}](/d/${edit.documentId}).`,
    );
  }

  return undefined;
}

type ChecklistResult = {
  ok: boolean;
  tasks: Array<{ id: string; text: string; done: boolean }>;
};

/**
 * Checklist flows for e2e tests:
 * - a message sent via "Send to assistant" (its request context names the
 *   task id) is marked done;
 * - "add checklist tasks: A; B" appends A and B;
 * - "remove the checklist task X" reads the list and deletes X.
 */
function mockChecklistStep(
  prompt: LanguageModelV4Prompt,
  userText: string,
  activeDocId: string,
) {
  const sentTaskId = getLastUserRawText(prompt).match(
    /Checklist task: .*\(task id "([^"]+)"\)/,
  )?.[1];
  if (sentTaskId) {
    if (!getToolResultSinceLastUser(prompt, "update_checklist_task")) {
      return createToolStep("tool-complete-task", "update_checklist_task", {
        documentId: activeDocId,
        taskId: sentTaskId,
        done: true,
      });
    }
    return createTextStep("Done — I ticked that task off your checklist.");
  }

  const addMatch = userText.match(/^add checklist tasks:\s*(.+)$/i);
  if (addMatch) {
    if (!getToolResultSinceLastUser(prompt, "add_checklist_tasks")) {
      return createToolStep("tool-add-tasks", "add_checklist_tasks", {
        documentId: activeDocId,
        tasks: addMatch[1].split(";").map((text) => text.trim()),
      });
    }
    return createTextStep("Added them to your checklist.");
  }

  const removeMatch = userText.match(/^remove the checklist task "([^"]+)"/i);
  if (removeMatch) {
    const list = getToolResultSinceLastUser<ChecklistResult>(prompt, "read_checklist");
    if (!list) {
      return createToolStep("tool-read-checklist", "read_checklist", {
        documentId: activeDocId,
      });
    }
    if (!getToolResultSinceLastUser(prompt, "delete_checklist_task")) {
      const task = list.tasks.find((item) => item.text === removeMatch[1]);
      return createToolStep("tool-delete-task", "delete_checklist_task", {
        documentId: activeDocId,
        taskId: task?.id ?? "missing",
      });
    }
    return createTextStep("Removed it from your checklist.");
  }
  return undefined;
}

/**
 * Hugo front matter flow for e2e tests: "fill in the hugo metadata" reads
 * the current fields, then writes a fixed description, tagline and tags.
 */
export const MOCK_HUGO_FILL = {
  description: "How a single export keeps a Hugo post in sync.",
  tagline: "One export, no hand edits",
  tags: ["writing", "hugo"],
};

function mockHugoStep(
  prompt: LanguageModelV4Prompt,
  userText: string,
  activeDocId: string,
) {
  if (!/^fill in the hugo metadata/i.test(userText)) return undefined;
  if (!getToolResultSinceLastUser(prompt, "read_hugo_metadata")) {
    return createToolStep("tool-read-hugo", "read_hugo_metadata", {
      documentId: activeDocId,
    });
  }
  if (!getToolResultSinceLastUser(prompt, "update_hugo_metadata")) {
    return createToolStep("tool-update-hugo", "update_hugo_metadata", {
      documentId: activeDocId,
      ...MOCK_HUGO_FILL,
    });
  }
  return createTextStep("Filled in the Hugo front matter.");
}

type ReadCommentsResult = {
  comments: Array<{
    id: string;
    quotedText: string;
    currentText: string;
    messages: Array<{ role: string; content: string }>;
  }>;
};

/**
 * Keeps the mock model deterministic while still exercising the semantic tool
 * contract the real assistant will use for structured document edits.
 */
function buildRequestedOperations(
  userText: string,
  readResult: ReadDocumentResult,
) {
  const targetBlock =
    readResult.blocks.find((block) => block.type === "p") ??
    readResult.blocks[0];

  const replaceAllMatch = userText.match(
    /replace all "([^"]+)" with "([^"]*)"/i,
  );
  if (replaceAllMatch) {
    const target = replaceAllMatch[1];
    const replacement = replaceAllMatch[2];
    const matchingBlocks = readResult.blocks.filter((block) =>
      block.text.includes(target),
    );
    if (matchingBlocks.length > 0) {
      return matchingBlocks.map((block) => ({
        type: "replace_substring" as const,
        blockId: block.id,
        target,
        replacement,
      }));
    }
  }

  const replaceSubstringMatch = userText.match(
    /replace "([^"]+)" with "([^"]*)"/i,
  );
  if (replaceSubstringMatch) {
    const target = replaceSubstringMatch[1];
    const replacement = replaceSubstringMatch[2];
    const blockWithText =
      readResult.blocks.find((block) => block.text.includes(target)) ??
      targetBlock;
    return [
      {
        type: "replace_substring" as const,
        blockId: blockWithText?.id ?? "0",
        target,
        replacement,
      },
    ];
  }

  const linkMatch = userText.match(/link "([^"]+)" to (\S+)/i);
  if (linkMatch) {
    const linkText = linkMatch[1];
    const url = linkMatch[2].replace(/[.,!?;:]+$/, "");
    const blockWithText =
      readResult.blocks.find((block) => block.text.includes(linkText)) ??
      targetBlock;
    return [
      {
        type: "set_link" as const,
        blockId: blockWithText?.id ?? "0",
        text: linkText,
        url,
      },
    ];
  }

  const removeLinkMatch = userText.match(/remove the link on "([^"]+)"/i);
  if (removeLinkMatch) {
    const linkText = removeLinkMatch[1];
    const blockWithText =
      readResult.blocks.find((block) => block.text.includes(linkText)) ??
      targetBlock;
    return [
      {
        type: "remove_link" as const,
        blockId: blockWithText?.id ?? "0",
        text: linkText,
      },
    ];
  }

  const headingMatch = userText.match(
    /turn the first paragraph into a level\s*(\d)\s*heading/i,
  );
  if (headingMatch) {
    const level = Number(headingMatch[1]);
    const blockType =
      level === 2 ? ("h2" as const) : level === 3 ? ("h3" as const) : ("h1" as const);
    return [
      {
        type: "set_block_type" as const,
        blockId: targetBlock?.id ?? "0",
        blockType,
      },
    ];
  }

  const deleteSecondMatch = userText.match(/delete the second paragraph/i);
  if (deleteSecondMatch && readResult.blocks[1]) {
    return [
      {
        type: "delete_block" as const,
        blockId: readResult.blocks[1].id,
      },
    ];
  }

  return [
    {
      type: "replace_text" as const,
      blockId: targetBlock?.id ?? "0",
      expectedText: targetBlock?.text ?? "",
      newText: extractRequestedRewrite(userText),
    },
  ];
}

/**
 * Creates a deterministic assistant model for unit tests.
 * The mock always follows the same read -> apply edits -> confirm flow so the
 * surrounding tool wiring can be tested without a live model backend.
 */
export function createMockAssistantModel() {
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: "mock-document-edit",
    doGenerate: async ({ prompt, tools }) => {
      if (getSystemText(prompt).startsWith("Summarize this writing conversation")) {
        return {
          content: [{ type: "text" as const, text: "Mock continuation notes" }],
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: createUsage(),
          warnings: [],
        };
      }
      const hasEditDocResult = Boolean(
        getToolResultSinceLastUser(prompt, "edit_document"),
      );
      if (hasEditDocResult) {
        return {
          content: [
            {
              type: "text" as const,
              text: "Merged the highlighted passage into the paragraph above.",
            },
          ],
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: createUsage(),
          warnings: [],
        };
      }

      const hasToolResult = Boolean(
        getToolResult(prompt, "replace_highlighted_text"),
      );
      if (hasToolResult) {
        return {
          content: [
            {
              type: "text" as const,
              text: "I updated the highlighted passage as requested.",
            },
          ],
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: createUsage(),
          warnings: [],
        };
      }

      const userText = getLastUserText(prompt);
      const inspection = inspectMemory(prompt, userText);
      if (inspection) {
        return {
          content: [{ type: "text" as const, text: inspection }],
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: createUsage(),
          warnings: [],
        };
      }
      if (/merge this into the paragraph above/i.test(userText)) {
        const activeDocId = getActiveDocumentId(prompt);
        const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
          prompt,
          "read_document",
        );
        if (!readResult) {
          return {
            content: [
              {
                type: "tool-call" as const,
                toolCallId: nextMockToolCallId("tool-comment-read-doc"),
                toolName: "read_document",
                input: JSON.stringify({ documentId: activeDocId }),
              },
            ],
            finishReason: { unified: "tool-calls" as const, raw: "tool-calls" },
            usage: createUsage(),
            warnings: [],
          };
        }

        const firstBlock = readResult.blocks[0];
        const secondBlock = readResult.blocks[1];
        if (firstBlock && secondBlock) {
          return {
            content: [
              {
                type: "tool-call" as const,
                toolCallId: nextMockToolCallId("tool-comment-edit-doc"),
                toolName: "edit_document",
                input: JSON.stringify({
                  documentId: activeDocId,
                  baseRevision: readResult.revision,
                  operations: [
                    {
                      type: "replace_text",
                      blockId: firstBlock.id,
                      expectedText: firstBlock.text,
                      newText: `${firstBlock.text} ${secondBlock.text}`,
                    },
                    {
                      type: "delete_block",
                      blockId: secondBlock.id,
                    },
                  ],
                }),
              },
            ],
            finishReason: { unified: "tool-calls" as const, raw: "tool-calls" },
            usage: createUsage(),
            warnings: [],
          };
        }
      }
      if (/^report comment essay diagnostics\b/i.test(userText)) {
        const systemText = getSystemText(prompt);
        const lastUserRaw = getLastUserRawText(prompt);
        const userMessages = prompt.filter(
          (
            message,
          ): message is Extract<(typeof prompt)[number], { role: "user" }> =>
            message.role === "user",
        );
        const allUsersHaveRequestContext =
          userMessages.length > 0 &&
          userMessages.every((message) =>
            message.content.some(
              (part) =>
                part.type === "text" &&
                part.text.includes(REQUEST_CONTEXT_HEADER),
            ),
          );
        const userTimestamps = userMessages.map((message) => {
          const text = message.content
            .filter((part) => part.type === "text")
            .map((part) => part.text)
            .join("\n");
          return text.match(/Current time:\s*(\S+)/)?.[1] ?? "none";
        });
        const toolNames = (tools ?? []).map((t) => t.name);
        const toolsSorted =
          toolNames.length > 0 &&
          toolNames.every(
            (name, index) => index === 0 || toolNames[index - 1] <= name,
          );
        const hasClockInSystem = systemText.includes("Current time:");
        const hasRequestContextInUser = lastUserRaw.includes(
          REQUEST_CONTEXT_HEADER,
        );
        const truncated = systemText.includes(
          "omitted to fit context window",
        );
        return {
          content: [
            {
              type: "text" as const,
              text: `COMMENT_DIAGNOSTICS: systemClock=${hasClockInSystem} userRequestContext=${hasRequestContextInUser} allUsersHaveRequestContext=${allUsersHaveRequestContext} userTimestamps=${userTimestamps.join(",")} toolsSorted=${toolsSorted} truncated=${truncated} systemChars=${systemText.length}`,
            },
          ],
          finishReason: { unified: "stop" as const, raw: "stop" },
          usage: createUsage(),
          warnings: [],
        };
      }

      const githubLinkMatch = userText.match(/link.*github.*project\s+([a-z0-9_-]+)/i);
      if (githubLinkMatch) {
        const projectSlug = githubLinkMatch[1].toLowerCase();
        const systemText = getSystemText(prompt);
        const profileMatch = systemText.match(/https:\/\/github\.com\/[a-z0-9_-]+/i);
        const highlightedMatch = systemText.match(
          new RegExp(`${HIGHLIGHTED_TEXT_HEADING}\\n"""\\n([\\s\\S]*?)\\n"""`),
        );
        const label = highlightedMatch?.[1]?.trim() || projectSlug;
        if (profileMatch) {
          const url = `${profileMatch[0]}/${projectSlug}`;
          return {
            content: [
              {
                type: "tool-call" as const,
                toolCallId: "tool-replace-highlighted-link",
                toolName: "replace_highlighted_text",
                input: JSON.stringify({
                  newText: `[${label}](${url})`,
                  summary: `Linked "${label}" to ${url}`,
                }),
              },
            ],
            finishReason: { unified: "tool-calls" as const, raw: "tool-calls" },
            usage: createUsage(),
            warnings: [],
          };
        }
      }

      const rewriteMatch = userText.match(
        /(?:replace|rewrite|change)\s+(?:this\s+)?(?:to|with)\s*:?\s*(.+)$/i,
      );
      if (rewriteMatch) {
        const newText = rewriteMatch[1].trim().replace(/^"(.*)"$/, "$1");
        return {
          content: [
            {
              type: "tool-call" as const,
              toolCallId: "tool-replace-highlighted",
              toolName: "replace_highlighted_text",
              input: JSON.stringify({
                newText,
                summary: "Revised the highlighted text",
              }),
            },
          ],
          finishReason: { unified: "tool-calls" as const, raw: "tool-calls" },
          usage: createUsage(),
          warnings: [],
        };
      }

      return {
        content: [
          {
            type: "text" as const,
            text: "Mock feedback on the highlighted passage.",
          },
        ],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: createUsage(),
        warnings: [],
      };
    },
    doStream: async ({ prompt, tools, toolChoice }) => {
      const userText = getLastUserText(prompt);
      const memory = getToolResultSinceLastUser<{ message: string }>(prompt, "update_memory");
      if (memory) return createTextStep(memory.message);
      const inspection = inspectMemory(prompt, userText);
      if (inspection) return createTextStep(inspection);
      const preference = userText.match(/^Remember my preference: ([\s\S]+)$/);
      if (preference) {
        return createToolStep("memory", "update_memory", {
          action: "replace", content: preference[1],
        });
      }
      if (userText === "Undo memory" || userText === "Forget everything") {
        return createToolStep("memory", "update_memory", {
          action: userText === "Undo memory" ? "undo" : "clear",
        });
      }
      if (userText.startsWith("[Conversation checkpoint]") && userText.includes("Check my oversized draft")) {
        return createTextStep(
          `Resumed oversized task with toolChoice=${toolChoice?.type ?? "auto"} tools=${tools?.length ?? 0}.`,
        );
      }
      if (userText.startsWith("[System note]") && /tool-call budget/i.test(userText)) {
        const reads = prompt
          .filter((m) => m.role === "tool")
          .flatMap((m) => m.content)
          .filter((part) => part.type === "tool-result" && part.toolName === "read_document");
        return createTextStep(
          `Graceful step-limit wrap-up: toolChoice=${toolChoice?.type ?? "auto"} tools=${tools?.length ?? 0} reads=${reads.length}.`,
        );
      }
      if (/^keep reading until the step limit\b/i.test(userText)) {
        return createToolStep("tool-read-step", "read_document", {
          documentId: getActiveDocumentId(prompt),
        });
      }

      if (/^report prompt diagnostics\b/i.test(userText)) {
        const systemText = getSystemText(prompt);
        const lastUserRaw = getLastUserRawText(prompt);
        const userMessages = prompt.filter(
          (
            message,
          ): message is Extract<(typeof prompt)[number], { role: "user" }> =>
            message.role === "user",
        );
        const allUsersHaveRequestContext =
          userMessages.length > 0 &&
          userMessages.every((message) =>
            message.content.some(
              (part) =>
                part.type === "text" &&
                part.text.includes(REQUEST_CONTEXT_HEADER),
            ),
          );
        const reads = prompt.filter(m => m.role === "tool").flatMap(m => m.content)
          .filter(part => part.type === "tool-result" && part.toolName === "read_document");
        const transcript = JSON.stringify(prompt);
        const hasClockInSystem = systemText.includes("Current time:");
        const hasRequestContextInUser = lastUserRaw.includes(
          REQUEST_CONTEXT_HEADER,
        );
        const toolNames = (tools ?? []).map((t) => t.name);
        const toolsSorted =
          toolNames.length > 0 &&
          toolNames.every(
            (name, index) => index === 0 || toolNames[index - 1] <= name,
          );
        return createTextStep(
          `DIAGNOSTICS: systemClock=${hasClockInSystem} userRequestContext=${hasRequestContextInUser} allUsersHaveRequestContext=${allUsersHaveRequestContext} readDocTotal=${reads.length} compacted=${transcript.includes("Mock continuation notes")} priorReplies=${prompt.filter(m => m.role === "assistant").length} toolsSorted=${toolsSorted}`,
        );
      }

      const invokedSkillMatch = getLastUserRawText(prompt).match(
        /Invoked skill \(\/([a-z0-9_-]+)\):[\s\S]*?"""\n([\s\S]*?)\n"""/,
      );
      if (invokedSkillMatch) {
        const [, skillCommand, skillPrompt] = invokedSkillMatch;
        return createTextStep(
          `Applied skill /${skillCommand} (${skillPrompt.trim()}) to: ${userText.trim()}`,
        );
      }

      if (/^stream reasoning and text progressively\b/i.test(userText)) {
        const chunks = [
          { type: "reasoning-start" as const, id: "reason-1" },
          {
            type: "reasoning-delta" as const,
            id: "reason-1",
            delta: "Inspecting the draft structure ",
          },
          {
            type: "reasoning-delta" as const,
            id: "reason-1",
            delta: "before composing a reply.",
          },
          { type: "reasoning-end" as const, id: "reason-1" },
          { type: "text-start" as const, id: "text-1" },
          {
            type: "text-delta" as const,
            id: "text-1",
            delta: "First streamed clause, ",
          },
          {
            type: "text-delta" as const,
            id: "text-1",
            delta: "second streamed clause, ",
          },
          {
            type: "text-delta" as const,
            id: "text-1",
            delta: "and final streamed clause.",
          },
          { type: "text-end" as const, id: "text-1" },
          {
            type: "finish" as const,
            finishReason: { unified: "stop" as const, raw: "stop" },
            usage: createUsage(),
          },
        ];

        return {
          stream: simulateReadableStream({
            initialDelayInMs: 50,
            chunkDelayInMs: 180,
            chunks,
          }),
        };
      }

      const activeDocId = getActiveDocumentId(prompt);

      const boundedBlocksMatch = userText.match(
        /^bounded read blocks \[([^\]]+)\] and insert after last "([^"]+)"/i,
      );
      if (boundedBlocksMatch) {
        const requestedIds = boundedBlocksMatch[1]
          .split(",")
          .map((id) => id.trim())
          .filter(Boolean);
        const insertedText = boundedBlocksMatch[2];
        const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
          prompt,
          "read_document",
        );
        if (!readResult) {
          return createToolStep("tool-read-bounded-blocks", "read_document", {
            documentId: activeDocId,
            blockIds: requestedIds,
          });
        }
        const editResult = getToolResultSinceLastUser<{ ok: boolean; revision?: string }>(
          prompt,
          "edit_document",
        );
        if (!editResult) {
          const lastBlock = readResult.blocks.at(-1);
          return createToolStep("tool-edit-bounded-blocks", "edit_document", {
            documentId: activeDocId,
            baseRevision: readResult.revision,
            operations: [
              {
                type: "insert_block",
                index: (lastBlock?.index ?? 0) + 1,
                blockType: "p",
                text: insertedText,
              },
            ],
          });
        }
        return createTextStep(
          `BOUNDED_BLOCKS: ids=${readResult.blocks.map((b) => b.id).join(",")} indices=${readResult.blocks.map((b) => b.index).join(",")} missing=${(readResult.missingBlockIds ?? []).join(",")} total=${readResult.totalBlocks} truncated=${readResult.truncated === true} editOk=${editResult.ok}`,
        );
      }

      const boundedRangeMatch = userText.match(
        /^bounded read range (\d+)\s+(\d+) and replace "([^"]+)" with "([^"]+)"/i,
      );
      if (boundedRangeMatch) {
        const startIndex = Number(boundedRangeMatch[1]);
        const limit = Number(boundedRangeMatch[2]);
        const target = boundedRangeMatch[3];
        const replacement = boundedRangeMatch[4];
        const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
          prompt,
          "read_document",
        );
        if (!readResult) {
          return createToolStep("tool-read-bounded-range", "read_document", {
            documentId: activeDocId,
            startIndex,
            limit,
          });
        }
        const editResult = getToolResultSinceLastUser<{ ok: boolean; revision?: string }>(
          prompt,
          "edit_document",
        );
        if (!editResult) {
          const targetBlock = readResult.blocks.find((b) => b.text.includes(target));
          return createToolStep("tool-edit-bounded-range", "edit_document", {
            documentId: activeDocId,
            baseRevision: readResult.revision,
            operations: [
              {
                type: "replace_substring",
                blockId: targetBlock?.id ?? "",
                target,
                replacement,
              },
            ],
          });
        }
        return createTextStep(
          `BOUNDED_RANGE: ids=${readResult.blocks.map((b) => b.id).join(",")} indices=${readResult.blocks.map((b) => b.index).join(",")} range=${readResult.range?.startIndex}-${readResult.range?.endIndex} total=${readResult.totalBlocks} truncated=${readResult.truncated === true} editOk=${editResult.ok}`,
        );
      }

      const multiArticleStep = mockMultiArticleStep(prompt, userText, activeDocId);
      if (multiArticleStep) return multiArticleStep;

      const checklistStep = mockChecklistStep(prompt, userText, activeDocId);
      if (checklistStep) return checklistStep;

      const hugoStep = mockHugoStep(prompt, userText, activeDocId);
      if (hugoStep) return hugoStep;

      if (/^note that\b/i.test(userText)) {
        return createTextStep("Noted.");
      }

      const stepContext = getLastUserRawText(prompt).match(/Walkthrough step (\d+) of (\d+)/);
      if (stepContext) {
        return createTextStep(`We are discussing step ${stepContext[1]} of ${stepContext[2]}. The opening sets the reader’s expectations.`);
      }
      if (/^walk me through/i.test(userText)) {
        if (getToolResultSinceLastUser(prompt, "create_walkthrough")) {
          return createTextStep("The ending revisits the promise of the opening.");
        }
        const doc = getToolResultSinceLastUser<ReadDocumentResult>(prompt, "read_document");
        if (!doc) return createToolStep("read", "read_document", { documentId: activeDocId });
        const refs = doc.blocks.filter(block => block.text).map(block => ({
          blockId: block.id, quotedText: block.text,
        }));
        return createToolStep("walkthrough", "create_walkthrough", {
          title: "How the argument unfolds",
          steps: [
            { title: "The promise", explanation: "Your opening gives the reader a clear question to follow.", passages: refs.slice(0, 1) },
            { title: "The return", explanation: "Compare the ending with the opening. Has the reader’s question been answered?", passages: [...refs.slice(-1), ...refs.slice(0, 1)] },
            { explanation: "Keep that promise in mind as you read the middle again.", passages: [] },
          ],
        });
      }

      // Passage links: cites the LAST block containing phrase A (so tests can
      // check a repeated phrase jumps to the cited copy), plain-quotes B for
      // the auto-link fallback, and quotes a rewrite that isn't in the doc.
      const citeMatch = userText.match(/^cite "([^"]+)" and quote "([^"]+)"/i);
      if (citeMatch) {
        const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
          prompt,
          "read_document",
        );
        if (!readResult) {
          return createToolStep("tool-read-document", "read_document", {
            documentId: activeDocId,
          });
        }
        const [, cited, quoted] = citeMatch;
        const block = readResult.blocks.findLast((b) => b.text.includes(cited));
        return createTextStep(
          [
            `The key line is “[${cited}](#passage:${block?.id ?? "missing"})”.`,
            `I also like “${quoted}”.`,
            "You could try “A suggested rewrite that is not in the document” instead.",
          ].join(" "),
        );
      }

      if (/^list grammar feedback\b/i.test(userText)) {
        const lastUserRaw = getLastUserRawText(prompt);
        if (!lastUserRaw.includes("Review mode:")) {
          return createTextStep(
            '1. Replace "all point" with "all points".\n2. Replace "involved into" with "involved in".',
          );
        }
      }

      if (/leave parallel comments on every paragraph/i.test(userText)) {
        const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
          prompt,
          "read_document",
        );
        if (!readResult) {
          return createToolStep("tool-read-document", "read_document", {
            documentId: activeDocId,
          });
        }

        const addResult = getToolResultSinceLastUser<{ ok: boolean }>(
          prompt,
          "add_comment",
        );
        if (!addResult) {
          return createMultiToolStep(
            readResult.blocks.map((block, index) => ({
              toolCallId: `tool-add-comment-${index + 1}`,
              toolName: "add_comment",
              input: {
                documentId: activeDocId,
                blockId: block.id,
                quotedText: block.text,
                comment: `Parallel note ${index + 1}`,
              },
            })),
          );
        }

        return createTextStep(
          `Added ${readResult.blocks.length} parallel comments on the document.`,
        );
      }

      if (/delete the first comment/i.test(userText)) {
        const commentsResult = getToolResultSinceLastUser<ReadCommentsResult>(
          prompt,
          "read_comments",
        );
        if (!commentsResult) {
          return createToolStep("tool-read-comments", "read_comments", {
            documentId: activeDocId,
          });
        }

        const deleteResult = getToolResultSinceLastUser<{ ok: boolean }>(
          prompt,
          "delete_comment",
        );
        if (!deleteResult && commentsResult.comments[0]) {
          return createToolStep("tool-delete-comment", "delete_comment", {
            documentId: activeDocId,
            commentId: commentsResult.comments[0].id,
          });
        }

        return createTextStep("Deleted the first comment from the document.");
      }

      const addCommentMatch = userText.match(
        /leave a comment on "([^"]+)" saying:\s*(.+)$/i,
      );
      if (addCommentMatch) {
        const quotedText = addCommentMatch[1];
        const commentBody = addCommentMatch[2].trim();

        const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
          prompt,
          "read_document",
        );
        if (!readResult) {
          return createToolStep("tool-read-document", "read_document", {
            documentId: activeDocId,
          });
        }

        const addResult = getToolResultSinceLastUser<{ ok: boolean }>(
          prompt,
          "add_comment",
        );
        if (!addResult) {
          const targetBlock =
            readResult.blocks.find((block) =>
              block.text.includes(quotedText),
            ) ?? readResult.blocks[0];
          return createToolStep("tool-add-comment", "add_comment", {
            documentId: activeDocId,
            blockId: targetBlock?.id ?? "0",
            quotedText,
            comment: commentBody,
          });
        }

        return createTextStep("Added an inline comment on the document.");
      }

      if (/\b(?:read|list)\s+(?:the\s+)?comments\b/i.test(userText)) {
        const commentsResult = getToolResultSinceLastUser<ReadCommentsResult>(
          prompt,
          "read_comments",
        );
        if (!commentsResult) {
          return createToolStep("tool-read-comments", "read_comments", {
            documentId: activeDocId,
          });
        }

        const summary = commentsResult.comments
          .map((c) => {
            const firstMsg = c.messages[0]?.content ?? "";
            return `"${c.currentText || c.quotedText}": ${firstMsg}`;
          })
          .join("; ");
        return createTextStep(
          `Found ${commentsResult.comments.length} comment(s): ${summary}`,
        );
      }

      const readResult = getToolResultSinceLastUser<ReadDocumentResult>(
        prompt,
        "read_document",
      );

      if (!readResult) {
        return createToolStep("tool-read-document", "read_document", {
          documentId: activeDocId,
        });
      }

      if (!Array.isArray(readResult.blocks)) {
        return createTextStep("Could not read the document.");
      }

      const editResult = getToolResultSinceLastUser<{ ok: boolean }>(
        prompt,
        "edit_document",
      );

      if (!editResult) {
        const lastUserRaw = getLastUserRawText(prompt);
        const wantsReview =
          lastUserRaw.includes("Review mode:") ||
          /\b(?:diff review|as a diff|for review)\b/i.test(userText);
        return createToolStep("tool-edit-document", "edit_document", {
          documentId: activeDocId,
          baseRevision: readResult.revision,
          operations: buildRequestedOperations(userText, readResult),
          ...(wantsReview ? { review: true } : {}),
        });
      }

      return createTextStep("Updated the document using the available tools.");
    },
  });
}

/** Words the mock title model keeps from the start of the user's message. */
const MOCK_TITLE_WORDS = 3;

/**
 * Deterministic stand-in for the session title model: titles a conversation
 * with the first few words of the user's opening message, e.g.
 * `<user>Note that tab one is for polish</user>` -> "Note that tab".
 */
export function createMockTitleModel() {
  return new MockLanguageModelV4({
    provider: "mock",
    modelId: "mock-session-title",
    doGenerate: async ({ prompt }) => {
      const userText =
        getLastUserText(prompt).match(/<user>([\s\S]*?)<\/user>/)?.[1] ?? "";
      const title = userText.trim().split(/\s+/).slice(0, MOCK_TITLE_WORDS).join(" ");
      return {
        content: [{ type: "text" as const, text: title }],
        finishReason: { unified: "stop" as const, raw: "stop" },
        usage: createUsage(),
        warnings: [],
      };
    },
  });
}
