import { createContextManager } from "./compaction";
import { generateText, isStepCount, type ModelMessage, tool } from "ai";
import { z } from "zod";
import {
  appendCommentMessage,
  type CommentEdit,
  type DocumentComment,
  readComment,
} from "@/lib/document/comments";
import { plateDocToMarkdown } from "@/lib/document/plate-to-markdown";
import { readDocumentRecord } from "@/lib/document/storage";
import { readAppSettings } from "@/lib/settings/storage";
import {
  DEFAULT_APP_SETTINGS,
  getModelIdForTier,
  resolveDocumentModelTier,
} from "@/lib/settings/types";
import { getActiveSessionMessages } from "./chat-session";
import {
  createAnthropicCachedSystemMessage,
  estimatePromptTokens,
  fitEssayMarkdownToBudget,
  isAnthropicModelId,
} from "./context-window";
import { buildCommentDocumentTools } from "./document-tools";
import { resolveAssistantModel, resolveAssistantModelId } from "./model";
import { getModelContextLimits } from "./model-catalog";
import { getReasoningEffortForTier } from "./model-ids";
import {
  appendRequestContextToUserMessage,
  buildCommentSystemPrompt,
  buildCommentSystemPromptParts,
  buildRequestContextSuffix,
  formatSidebarChatContext,
} from "./prompt";
import {
  type AssistantStepWithMetadata,
  buildSharedCapabilities,
  createAbortUsageRecorder,
  createUsageRecorder,
  isAbortError,
  MAX_ASSISTANT_TOOL_STEPS,
  sortToolSet,
} from "./runtime";

export type RunCommentAssistantInput = {
  commentId: string;
  highlightedText?: string;
  model?: string;
  abortSignal?: AbortSignal;
};

export type RunCommentAssistantResult =
  | {
      ok: true;
      comment: DocumentComment;
      appliedEdit: CommentEdit | null;
      documentEdited: boolean;
    }
  | {
      ok: false;
      status: 404;
      error: string;
    };

function parseStableTimestamp(value: string | undefined): Date | undefined {
  if (!value) return undefined;
  const parsed = new Date(value);
  return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

/**
 * Runs Wale for a single inline margin comment thread.
 *
 * Shares model resolution, cross-surface capabilities (Firecrawl web tools),
 * base prompt rules, step ceiling, and usage accounting with the sidebar
 * assistant. Supports two non-overlapping editing paths:
 * - Span-only edits via `replace_highlighted_text`, applied locally on the
 *   client via `replaceCommentedRange` so native Cmd+Z and one-click Undo stay
 *   atomic and preserve the comment highlight.
 * - Full-document edits via `read_document` + `edit_document` when a request
 *   touches text outside the highlighted span (e.g., merging into an adjacent
 *   paragraph or fixing surrounding capitalization). When `documentEdited` is
 *   true, `appliedEdit` is always cleared and the client pulls the updated
 *   document via `syncFromServer({ source: "agent" })` instead of saving stale
 *   local state over server edits.
 */
export async function runCommentAssistant({
  commentId,
  highlightedText: requestedHighlight,
  model: requestedModel,
  abortSignal,
}: RunCommentAssistantInput): Promise<RunCommentAssistantResult> {
  abortSignal?.throwIfAborted();
  const comment = await readComment(commentId);
  if (!comment) {
    return { ok: false, status: 404, error: "Comment not found." };
  }

  const record = await readDocumentRecord(comment.documentId);
  if (!record) {
    return { ok: false, status: 404, error: "Document not found." };
  }

  const essayMarkdown = plateDocToMarkdown(record.value).trim();
  const sidebarContext = formatSidebarChatContext(
    getActiveSessionMessages(record.chatSession),
  );
  const highlightedText =
    typeof requestedHighlight === "string" && requestedHighlight.length > 0
      ? requestedHighlight
      : comment.quotedText;

  const settings = await readAppSettings().catch(
    () => DEFAULT_APP_SETTINGS,
  );
  const resolvedTier = resolveDocumentModelTier(record.meta, settings);
  const modelId = resolveAssistantModelId({
    requestedModel,
    selectedModel: getModelIdForTier(resolvedTier, settings),
  });
  const limits = await getModelContextLimits(modelId);
  const reasoningEffort = limits.supportsReasoningEffort
    ? getReasoningEffortForTier(resolvedTier)
    : undefined;
  const { model } = resolveAssistantModel({
    requestedModel: modelId,
    reasoningEffort,
  });
  const sharedCapabilities = await buildSharedCapabilities();

  let appliedEdit: CommentEdit | undefined;
  let documentEdited = false;

  const { read_document, edit_document } = buildCommentDocumentTools(
    { id: comment.documentId },
    {
      onDocumentEdited: () => {
        documentEdited = true;
        appliedEdit = undefined;
      },
    },
  );

  // Derive each user turn's `[Request context]` from its stable `createdAt`
  // timestamp (rather than wall-clock time on the final turn only) so earlier
  // turns stay byte-identical on follow-ups for provider prompt caching.
  const commentCreatedAt = parseStableTimestamp(comment.createdAt);
  const attachCommentContext = (
    content: string,
    timestamp: string | undefined,
  ): ModelMessage => {
    const now = parseStableTimestamp(timestamp) ?? commentCreatedAt;
    const message: ModelMessage = { role: "user", content };
    return now
      ? appendRequestContextToUserMessage(
          message,
          buildRequestContextSuffix({ now }),
        )
      : message;
  };

  const promptMessages: ModelMessage[] = comment.messages.map((m) =>
    m.role === "user"
      ? attachCommentContext(m.content, m.createdAt)
      : { role: "assistant", content: m.content },
  );
  if (promptMessages.length === 0 || promptMessages[0].role !== "user") {
    promptMessages.unshift(
      attachCommentContext("Review the highlighted passage.", comment.createdAt),
    );
  }
  if (promptMessages[promptMessages.length - 1].role !== "user") {
    promptMessages.push(
      attachCommentContext(
        "Please follow up on your comment above.",
        comment.messages.at(-1)?.createdAt ?? comment.createdAt,
      ),
    );
  }

  const commentTools = sortToolSet({
    ...sharedCapabilities.tools,
    read_document,
    edit_document,
    replace_highlighted_text: tool({
      description:
        "Replace only the exact text highlighted by this inline comment using prose or inline Markdown (including `[label](https://...)` clickable links, **bold**, *italic*, `code`). Only use this when the edit naturally fits strictly inside the highlighted span—do not contort prose just to stay inside the highlight. Whenever a cleaner or more complete edit touches surrounding sentences, transitions, adjacent punctuation/capitalization, or other parts of the document, freely use `read_document` + `edit_document` instead. Never mix both in the same turn.",
      inputSchema: z.object({
        newText: z
          .string()
          .describe(
            "Exact replacement for the highlighted span. Supports inline Markdown like [label](https://...) for real clickable hyperlinks.",
          ),
        summary: z
          .string()
          .optional()
          .describe("Brief 3-8 word summary of the edit."),
      }),
      execute: async ({ newText, summary }, toolOptions) => {
        if (toolOptions?.abortSignal?.aborted) {
          return {
            ok: false,
            error: "Request was cancelled.",
          };
        }
        if (documentEdited) {
          return {
            ok: false,
            error:
              "You already modified the document with edit_document in this turn. Use edit_document for all remaining edits instead of mixing replace_highlighted_text.",
          };
        }
        appliedEdit = {
          previousText: highlightedText,
          newText,
          summary,
        };
        return {
          ok: true,
          previousText: highlightedText,
          newText,
        };
      },
    }),
  });

  // Budget the essay against the active model's usable input window while
  // keeping headroom for multi-step Firecrawl web research tool outputs.
  const fixedOverheadInstructions = buildCommentSystemPrompt({
    modelId,
    capabilityInstructions: sharedCapabilities.instructions,
    activeDocumentId: comment.documentId,
    highlightedText,
    essayMarkdown: "",
    sidebarContext,
  });
  const fixedOverheadTokens = estimatePromptTokens({
    instructions: fixedOverheadInstructions,
    messages: [],
    tools: commentTools,
  });
  const toolLoopHeadroomTokens = Math.floor(limits.usableInputTokens * 0.25);
  // A long thread will be summarized. Don't let its uncompressed size
  // permanently crowd the highlighted manuscript out of later prompts.
  const threadBudget = Math.min(
    estimatePromptTokens({ messages: promptMessages }),
    toolLoopHeadroomTokens,
  );
  const essayBudgetTokens = Math.max(
    400,
    limits.usableInputTokens - fixedOverheadTokens - toolLoopHeadroomTokens - threadBudget,
  );
  const fittedEssay = fitEssayMarkdownToBudget({
    essayMarkdown,
    highlightedText,
    maxTokens: essayBudgetTokens,
  });

  const { staticInstructions, dynamicInstructions } =
    buildCommentSystemPromptParts({
      modelId,
      capabilityInstructions: sharedCapabilities.instructions,
      activeDocumentId: comment.documentId,
      highlightedText,
      essayMarkdown: fittedEssay.markdown,
      essayTruncated: fittedEssay.truncated,
      sidebarContext,
    });
  const combinedInstructionsText = `${staticInstructions}\n\n${dynamicInstructions}`;
  const enableAnthropicCache = isAnthropicModelId(modelId);
  const instructions = enableAnthropicCache
    ? [
        createAnthropicCachedSystemMessage(staticInstructions),
        { role: "system" as const, content: dynamicInstructions },
      ]
    : combinedInstructionsText;
  const completedSteps: AssistantStepWithMetadata[] = [];
  let result;
  try {
    result = await generateText({
      model,
      instructions,
      messages: promptMessages,
      tools: commentTools,
      abortSignal,
      // Same in-flight spend cap as the sidebar assistant (see runAssistant).
      maxOutputTokens: limits.outputReserveTokens,
      stopWhen: isStepCount(MAX_ASSISTANT_TOOL_STEPS),
      prepareStep: createContextManager({
        document: { id: comment.documentId },
        conversation: `comment:${commentId}`,
        // The inline prompt already contains the live manuscript.
        includesDraft: true,
        limits,
        tools: commentTools,
        maxSteps: MAX_ASSISTANT_TOOL_STEPS,
        instructions: combinedInstructionsText,
        cache: enableAnthropicCache,
        abortSignal,
      }),
      onStepEnd: (step) => {
        completedSteps.push(step);
      },
      onEnd: createUsageRecorder({
        document: { id: comment.documentId },
        modelId,
      }),
    });
  } catch (error) {
    if (isAbortError(error, abortSignal) && completedSteps.length > 0) {
      await createAbortUsageRecorder({
        document: { id: comment.documentId },
        modelId,
      })({ steps: completedSteps });
    }
    throw error;
  }

  abortSignal?.throwIfAborted();

  const effectiveAppliedEdit = documentEdited ? undefined : appliedEdit;
  // Inline threads persist text only, including when a model stops after a save.
  const memoryResult = result.steps.flatMap((step) => step.toolResults)
    .findLast((call) => call.toolName === "update_memory")?.output;
  const replyText =
    result.text.trim() ||
    (typeof memoryResult === "object" && memoryResult !== null &&
      "message" in memoryResult && typeof memoryResult.message === "string" &&
      memoryResult.message) ||
    (effectiveAppliedEdit
      ? effectiveAppliedEdit.summary || "Updated the highlighted passage."
      : documentEdited
        ? "Updated the document."
        : "Let me know how you'd like to revise this passage.");

  const updatedComment = await appendCommentMessage(
    commentId,
    {
      role: "assistant",
      content: replyText,
      ...(effectiveAppliedEdit ? { edit: effectiveAppliedEdit } : {}),
    },
  );

  if (!updatedComment) {
    return { ok: false, status: 404, error: "Comment no longer exists." };
  }

  return {
    ok: true,
    comment: updatedComment,
    appliedEdit: effectiveAppliedEdit ?? null,
    documentEdited,
  };
}
