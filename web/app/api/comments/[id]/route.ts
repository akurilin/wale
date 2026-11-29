import { withAuth } from "@/lib/auth/server";
import {
  appendCommentMessage,
  type CommentStatus,
  deleteComment,
  isValidCommentId,
  updateCommentMessage,
  updateCommentStatus,
} from "@/lib/document/comments";
import { NextResponse } from "next/server";

type RouteContext = {
  params: Promise<{ id: string }>;
};

/** Appends a user reply, edits an existing user message, or updates status. */
export const PATCH = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidCommentId(id)) {
    return NextResponse.json({ error: "Invalid comment id." }, { status: 400 });
  }

  let body: {
    status?: CommentStatus;
    message?: string;
    messageId?: string;
    content?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    if (
      typeof body.messageId === "string" &&
      typeof body.content === "string" &&
      body.content.trim()
    ) {
      const comment = await updateCommentMessage(
        id,
        body.messageId,
        body.content,
        { temporary },
      );
      if (!comment) {
        return NextResponse.json(
          { error: "Comment or message not found." },
          { status: 404 },
        );
      }
      return NextResponse.json({ comment });
    }

    if (typeof body.message === "string" && body.message.trim()) {
      const comment = await appendCommentMessage(
        id,
        { role: "user", content: body.message.trim() },
        { temporary },
      );
      if (!comment) {
        return NextResponse.json(
          { error: "Comment not found." },
          { status: 404 },
        );
      }
      return NextResponse.json({ comment });
    }

    if (
      body.status === "open" ||
      body.status === "resolved" ||
      body.status === "deleted"
    ) {
      const comment = await updateCommentStatus(id, body.status, { temporary });
      if (!comment) {
        return NextResponse.json(
          { error: "Comment not found." },
          { status: 404 },
        );
      }
      return NextResponse.json({ comment });
    }

    return NextResponse.json(
      { error: "Provide a message or status update." },
      { status: 400 },
    );
  } catch {
    return NextResponse.json(
      { error: "Failed to update comment." },
      { status: 500 },
    );
  }
});

/** Permanently deletes a comment thread. */
export const DELETE = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidCommentId(id)) {
    return NextResponse.json({ error: "Invalid comment id." }, { status: 400 });
  }

  try {
    const deleted = await deleteComment(id, { temporary });
    if (!deleted) {
      return NextResponse.json({ error: "Comment not found." }, { status: 404 });
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "Failed to delete comment." },
      { status: 500 },
    );
  }
});
