import { NextResponse } from "next/server";
import { z } from "zod";
import { runCommentAssistant } from "@/lib/assistant/run-comment-assistant";
import { isAbortError } from "@/lib/assistant/runtime";
import { AssistantUserError } from "@/lib/assistant/stream-errors";
import { withAuth } from "@/lib/auth/server";
import { isValidCommentId } from "@/lib/document/comments";

export const maxDuration = 120;

type RouteContext = {
  params: Promise<{ id: string }>;
};

const commentChatBodySchema = z.object({
  highlightedText: z.string().optional(),
  model: z.string().trim().min(1).optional(),
});

/**
 * Validates a comment chat request and delegates execution to the shared
 * assistant runtime (`runCommentAssistant`). Empty request bodies are allowed
 * and fall back to the comment's stored quotedText and saved document model.
 */
export const POST = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;

  if (!isValidCommentId(id)) {
    return NextResponse.json({ error: "Invalid comment id." }, { status: 400 });
  }

  let rawBody: unknown = {};
  let rawText: string;
  try {
    rawText = await req.text();
  } catch (error) {
    if (isAbortError(error, req.signal)) {
      return new Response(null, { status: 499 });
    }
    throw error;
  }
  if (rawText.trim().length > 0) {
    try {
      rawBody = JSON.parse(rawText);
    } catch {
      return NextResponse.json(
        { error: "Invalid JSON request body." },
        { status: 400 },
      );
    }
  }

  const parsed = commentChatBodySchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid comment assistant request payload." },
      { status: 400 },
    );
  }

  try {
    const outcome = await runCommentAssistant({
      commentId: id,
      highlightedText: parsed.data.highlightedText,
      model: parsed.data.model,
      abortSignal: req.signal,
    });

    if (!outcome.ok) {
      return NextResponse.json(
        { error: outcome.error },
        { status: outcome.status },
      );
    }

    return NextResponse.json({
      comment: outcome.comment,
      appliedEdit: outcome.appliedEdit,
      documentEdited: outcome.documentEdited,
    });
  } catch (error) {
    if (isAbortError(error, req.signal)) {
      return new Response(null, { status: 499 });
    }
    if (error instanceof AssistantUserError) {
      return NextResponse.json({ error: error.message }, { status: 400 });
    }
    console.error("Comment assistant failed:", error);
    return NextResponse.json(
      { error: "Failed to get assistant reply." },
      { status: 500 },
    );
  }
});
