import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import {
  deleteFeedbackCommentAsOwner,
  editOwnerFeedbackReply,
  isValidFeedbackCommentId,
  replyToFeedbackAsOwner,
  updateFeedbackStatus,
} from "@/lib/share/storage";
import { MAX_MESSAGE_LENGTH } from "@/lib/share/types";

type RouteContext = {
  params: Promise<{ id: string }>;
};

const patchFeedbackSchema = z.union([
  z.object({
    message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  }),
  z.object({
    messageId: z.string().min(4).max(64),
    content: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  }),
  z.object({
    status: z.enum(["open", "resolved"]),
  }),
]);

/** Owner reply, edit own reply, or resolve/reopen a reviewer's feedback thread. */
export const PATCH = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidFeedbackCommentId(id)) {
    return NextResponse.json(
      { error: "Invalid feedback comment id." },
      { status: 400 },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = patchFeedbackSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid feedback update payload." },
      { status: 400 },
    );
  }

  try {
    const data = parsed.data;
    if ("message" in data) {
      const result = await replyToFeedbackAsOwner(id, data.message, {
        temporary,
      });
      if (!result.ok) {
        return NextResponse.json(
          { error: result.error },
          { status: result.status },
        );
      }
      return NextResponse.json({ comment: result.comment });
    }

    if ("messageId" in data) {
      const comment = await editOwnerFeedbackReply(
        id,
        data.messageId,
        data.content,
        { temporary },
      );
      if (!comment) {
        return NextResponse.json(
          { error: "Feedback thread or message not found." },
          { status: 404 },
        );
      }
      return NextResponse.json({ comment });
    }

    const comment = await updateFeedbackStatus(id, data.status, { temporary });
    if (!comment) {
      return NextResponse.json(
        { error: "Feedback thread not found." },
        { status: 404 },
      );
    }
    return NextResponse.json({ comment });
  } catch {
    return NextResponse.json(
      { error: "Failed to update feedback thread." },
      { status: 500 },
    );
  }
});

/** Permanently deletes a feedback thread as the owner. */
export const DELETE = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidFeedbackCommentId(id)) {
    return NextResponse.json(
      { error: "Invalid feedback comment id." },
      { status: 400 },
    );
  }

  try {
    const deleted = await deleteFeedbackCommentAsOwner(id, { temporary });
    if (!deleted) {
      return NextResponse.json(
        { error: "Feedback thread not found." },
        { status: 404 },
      );
    }
    return NextResponse.json({ ok: true });
  } catch {
    return NextResponse.json(
      { error: "Failed to delete feedback thread." },
      { status: 500 },
    );
  }
});
