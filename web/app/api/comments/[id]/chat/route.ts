import {
  generateText,
  isStepCount,
  type ProviderMetadata,
  tool,
} from "ai";
import { NextResponse } from "next/server";
import { z } from "zod";
import { createModel, defaultModelId } from "@/lib/assistant/model";
import { withAuth } from "@/lib/auth/server";
import {
  appendCommentMessage,
  isValidCommentId,
  readComment,
} from "@/lib/document/comments";
import { getNodeText } from "@/lib/document/plate-doc";
import {
  readDocumentMeta,
  readDocumentValue,
  updateDocumentMeta,
} from "@/lib/document/storage";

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

    const doc = await readDocumentValue(comment.documentId, { temporary });
    const meta = await readDocumentMeta(comment.documentId, { temporary });
    const essayText = doc.map((block) => getNodeText(block)).join("\n\n");
    const highlightedText =
      typeof body.highlightedText === "string" && body.highlightedText.length > 0
        ? body.highlightedText
        : comment.quotedText;

    const modelId = body.model || meta.selectedModel || defaultModelId;
    const model = createModel(modelId);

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

    const result = await generateText({
      model,
      instructions: [
        "You are Wale, an attentive, concise essay editing partner responding inside an inline margin comment (like Google Docs).",
        "Keep replies brief, thoughtful, and directly tied to the highlighted passage.",
        "When the writer asks you to rewrite, tighten, fix, rephrase, or modify the highlighted text, call the `replace_highlighted_text` tool with the exact replacement text for that highlighted span (do not include surrounding unhighlighted text).",
        "When they are only asking a question or seeking feedback, answer concisely without calling the tool.",
        "",
        `Currently highlighted text:\n"""\n${highlightedText}\n"""`,
        "",
        `Full essay for context:\n"""\n${essayText}\n"""`,
      ].join("\n"),
      messages: promptMessages,
      tools: {
        replace_highlighted_text: tool({
          description:
            "Replace the exact text highlighted by this inline comment with improved prose. Applied immediately to the document.",
          inputSchema: z.object({
            newText: z
              .string()
              .describe("Exact replacement text for the highlighted span."),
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
      stopWhen: isStepCount(3),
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
