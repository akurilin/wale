import {
  generateText,
  isStepCount,
  type ProviderMetadata,
  tool,
  type UIMessage,
} from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { getActiveSessionMessages } from "@/lib/assistant/chat-session";
import { createModel, defaultModelId } from "@/lib/assistant/model";
import { buildWebTools } from "@/lib/assistant/web-tools";
import { withAuth } from "@/lib/auth/server";
import {
  appendCommentMessage,
  isValidCommentId,
  readComment,
} from "@/lib/document/comments";
import { plateDocToMarkdown } from "@/lib/document/plate-to-markdown";
import {
  readDocumentChatSession,
  readDocumentMeta,
  readDocumentValue,
  updateDocumentMeta,
} from "@/lib/document/storage";

const MAX_SIDEBAR_MESSAGES = 20;
const MAX_SIDEBAR_CONTEXT_CHARS = 6_000;

function extractUIMessageText(message: UIMessage): string {
  return message.parts
    .filter(
      (part): part is Extract<UIMessage["parts"][number], { type: "text" }> =>
        part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text.trim())
    .filter((text) => text.length > 0)
    .join("\n");
}

function formatSidebarChatContext(messages: UIMessage[]): string | null {
  const recent = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-MAX_SIDEBAR_MESSAGES);

  const lines: string[] = [];
  for (const message of recent) {
    const text = extractUIMessageText(message);
    if (!text) continue;
    const speaker = message.role === "user" ? "User" : "Wale";
    lines.push(`${speaker}: ${text}`);
  }

  if (lines.length === 0) return null;

  const joined = lines.join("\n\n");
  if (joined.length <= MAX_SIDEBAR_CONTEXT_CHARS) {
    return joined;
  }

  // Keep the most recent portion of the sidebar conversation when long.
  return `...[earlier messages omitted]\n\n${joined.slice(-MAX_SIDEBAR_CONTEXT_CHARS)}`;
}

type RouteContext = {
  params: Promise<{ id: string }>;
};

function getOpenRouterCost(metadata: ProviderMetadata | undefined): number {
  const usage = metadata?.openrouter?.usage as { cost?: unknown } | undefined;
  return typeof usage?.cost === "number" ? usage.cost : 0;
}

/**
 * Invokes Wale specifically for one inline comment thread.
 * Receives the full essay for context, the exact currently-highlighted text
 * for this comment, and this thread's conversation history. When asked to
 * revise the highlighted passage, the model calls `replace_highlighted_text`
 * and returns the edit for the client to apply as a single undoable transform.
 */
export const POST = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidCommentId(id)) {
    return NextResponse.json({ error: "Invalid comment id." }, { status: 400 });
  }

  let body: {
    highlightedText?: string;
    model?: string;
  } = {};
  try {
    body = await req.json();
  } catch {
    // Empty body is okay — falls back to stored quotedText and default model
  }

  try {
    const comment = await readComment(id, { temporary });
    if (!comment) {
      return NextResponse.json({ error: "Comment not found." }, { status: 404 });
    }

    const [doc, meta, chatSession] = await Promise.all([
      readDocumentValue(comment.documentId, { temporary }),
      readDocumentMeta(comment.documentId, { temporary }),
      readDocumentChatSession(comment.documentId, { temporary }),
    ]);
    const essayMarkdown = plateDocToMarkdown(doc).trim();
    const sidebarContext = formatSidebarChatContext(
      getActiveSessionMessages(chatSession),
    );
    const highlightedText =
      typeof body.highlightedText === "string" && body.highlightedText.length > 0
        ? body.highlightedText
        : comment.quotedText;

    const modelId = body.model || meta.selectedModel || defaultModelId;
    const model = createModel(modelId);
    const webTools = buildWebTools();

    let appliedEdit:
      | { previousText: string; newText: string; summary?: string }
      | undefined;

    const promptMessages: Array<{ role: "user" | "assistant"; content: string }> =
      comment.messages.map((m) => ({
        role: m.role,
        content: m.content,
      }));
    if (promptMessages.length === 0 || promptMessages[0].role !== "user") {
      promptMessages.unshift({
        role: "user",
        content: "Review the highlighted passage.",
      });
    }
    if (promptMessages[promptMessages.length - 1].role !== "user") {
      promptMessages.push({
        role: "user",
        content: "Please follow up on your comment above.",
      });
    }

    const instructionLines = [
      "You are Wale, an attentive, concise essay editing partner responding inside an inline margin comment (like Google Docs).",
      "Keep replies brief, thoughtful, and directly tied to the highlighted passage.",
      "When the writer asks you to rewrite, tighten, fix, rephrase, link, or modify the highlighted text, call the `replace_highlighted_text` tool with the exact replacement for that highlighted span (do not include surrounding unhighlighted text).",
      "In `replace_highlighted_text`, inline Markdown such as `[link text](https://example.com)`, `**bold**`, `*italic*`, and `` `code` `` is automatically converted into rich clickable links and formatting in the editor.",
      "When they are only asking a question or seeking feedback, answer concisely without calling the tool.",
    ];

    if (webTools) {
      instructionLines.push(
        "You have live web research tools (`web_search`, `read_webpage`, `map_website`) powered by Firecrawl. If the comment asks for a link, repository, profile, or external fact, use the sidebar conversation context and your web tools to find and verify the exact real URL rather than inserting placeholder URLs.",
        "Never invent or insert placeholder URLs (such as `YOUR-USERNAME`). Only use URLs verified from the essay, the sidebar conversation, the comment, or web tool results.",
      );
    }

    instructionLines.push(
      "",
      `Currently highlighted text:\n"""\n${highlightedText}\n"""`,
    );

    if (sidebarContext) {
      instructionLines.push(
        "",
        `Recent sidebar chat conversation for this document (the writer may reference details, links, or profiles discussed here):\n"""\n${sidebarContext}\n"""`,
      );
    }

    instructionLines.push(
      "",
      `Full essay for context:\n"""\n${essayMarkdown}\n"""`,
    );

    const result = await generateText({
      model,
      instructions: instructionLines.join("\n"),
      messages: promptMessages,
      tools: {
        ...webTools,
        replace_highlighted_text: tool({
          description:
            "Replace the exact text highlighted by this inline comment with improved prose or inline Markdown (including `[label](https://...)` clickable links, **bold**, *italic*, `code`). Applied immediately to the document.",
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
          execute: async ({ newText, summary }) => {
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
      },
      stopWhen: isStepCount(15),
    });

    const replyText =
      result.text.trim() ||
      (appliedEdit
        ? appliedEdit.summary || "Updated the highlighted passage."
        : "Let me know how you'd like to revise this passage.");

    const updatedComment = await appendCommentMessage(
      id,
      {
        role: "assistant",
        content: replyText,
        ...(appliedEdit ? { edit: appliedEdit } : {}),
      },
      { temporary },
    );

    // Record usage in the parent document's metadata envelope
    const inputTokens = result.usage.inputTokens ?? 0;
    const outputTokens = result.usage.outputTokens ?? 0;
    if (inputTokens > 0 || outputTokens > 0) {
      const costUsd = result.steps.reduce(
        (sum, step) => sum + getOpenRouterCost(step.providerMetadata),
        0,
      );
      await updateDocumentMeta(
        comment.documentId,
        { temporary },
        (docMeta) => {
          const existing = docMeta.usage[modelId];
          docMeta.usage[modelId] = {
            inputTokens: (existing?.inputTokens ?? 0) + inputTokens,
            outputTokens: (existing?.outputTokens ?? 0) + outputTokens,
            costUsd: (existing?.costUsd ?? 0) + costUsd,
          };
        },
      ).catch(() => {});
    }

    return NextResponse.json({
      comment: updatedComment,
      appliedEdit: appliedEdit ?? null,
    });
  } catch (error) {
    console.error("Comment assistant failed:", error);
    return NextResponse.json(
      { error: "Failed to get assistant reply." },
      { status: 500 },
    );
  }
});
