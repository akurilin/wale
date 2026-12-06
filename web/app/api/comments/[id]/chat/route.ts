import { NextResponse } from "next/server";
import { z } from "zod";
import { runCommentAssistant } from "@/lib/assistant/run-comment-assistant";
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
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidCommentId(id)) {
    return NextResponse.json({ error: "Invalid comment id." }, { status: 400 });
  }

  let rawBody: unknown = {};
  const rawText = await req.text();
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
      temporary,
      highlightedText: parsed.data.highlightedText,
      model: parsed.data.model,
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
    console.error("Comment assistant failed:", error);
    return NextResponse.json(
      { error: "Failed to get assistant reply." },
      { status: 500 },
    );
  }
});
