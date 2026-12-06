import { z } from "zod";
import { shareJson, withShareToken } from "@/lib/share/server";
import {
  deleteReviewerComment,
  editReviewerMessage,
  isValidFeedbackCommentId,
  replyToReviewerComment,
} from "@/lib/share/storage";
import { MAX_MESSAGE_LENGTH } from "@/lib/share/types";

const patchReviewerCommentSchema = z.union([
  z.object({
    message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  }),
  z.object({
    messageId: z.string().min(4).max(64),
    content: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
  }),
]);

/** Appends a reply or edits the reviewer's own message in their isolated thread. */
export const PATCH = withShareToken<{ token: string; commentId: string }>(
  async ({ req, params, link, reviewer }) => {
    if (!reviewer) {
      return shareJson(
        { error: "Please enter your name before commenting." },
        { status: 401 },
      );
    }

    if (!isValidFeedbackCommentId(params.commentId)) {
      return shareJson(
        { error: "Comment not found.", code: "comment_not_found" },
        { status: 404 },
      );
    }

    let rawBody: unknown;
    try {
      rawBody = await req.json();
    } catch {
      return shareJson({ error: "Invalid JSON body." }, { status: 400 });
    }

    const parsed = patchReviewerCommentSchema.safeParse(rawBody);
    if (!parsed.success) {
      return shareJson({ error: "Invalid comment update." }, { status: 400 });
    }

    try {
      const data = parsed.data;
      const result =
        "message" in data
          ? await replyToReviewerComment({
              shareLinkId: link.id,
              commentId: params.commentId,
              reviewerId: reviewer.reviewerId,
              reviewerName: reviewer.name,
              content: data.message,
            })
          : await editReviewerMessage({
              shareLinkId: link.id,
              commentId: params.commentId,
              reviewerId: reviewer.reviewerId,
              messageId: data.messageId,
              content: data.content,
            });

      if (!result.ok) {
        return shareJson(
          { error: result.error, code: result.code },
          { status: result.status },
        );
      }

      return shareJson({ comment: result.comment });
    } catch {
      return shareJson(
        { error: "Failed to update comment." },
        { status: 500 },
      );
    }
  },
);

/** Deletes the reviewer's own thread (only while no author reply exists). */
export const DELETE = withShareToken<{ token: string; commentId: string }>(
  async ({ params, link, reviewer }) => {
    if (!reviewer) {
      return shareJson(
        { error: "Please enter your name first." },
        { status: 401 },
      );
    }

    if (!isValidFeedbackCommentId(params.commentId)) {
      return shareJson(
        { error: "Comment not found.", code: "comment_not_found" },
        { status: 404 },
      );
    }

    try {
      const result = await deleteReviewerComment({
        shareLinkId: link.id,
        commentId: params.commentId,
        reviewerId: reviewer.reviewerId,
      });

      if (!result.ok) {
        return shareJson(
          { error: result.error, code: result.code },
          { status: result.status },
        );
      }

      return shareJson({ ok: true });
    } catch {
      return shareJson(
        { error: "Failed to delete comment." },
        { status: 500 },
      );
    }
  },
);
