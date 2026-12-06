import { z } from "zod";
import {
  shareJson,
  withShareSnapshotToken,
  withShareToken,
} from "@/lib/share/server";
import {
  createReviewerComment,
  listReviewerComments,
} from "@/lib/share/storage";
import { MAX_ANCHOR_SEGMENTS, MAX_MESSAGE_LENGTH } from "@/lib/share/types";

const createCommentSchema = z.object({
  segments: z
    .array(
      z.object({
        blockId: z.string().min(1).max(64),
        start: z.number().int().min(0),
        end: z.number().int().min(1),
      }),
    )
    .min(1)
    .max(MAX_ANCHOR_SEGMENTS),
  message: z.string().trim().min(1).max(MAX_MESSAGE_LENGTH),
});

/**
 * Returns ONLY the calling reviewer's own isolated threads on this share link.
 * Unidentified visitors receive empty lists (zero leakage of other reviewers).
 */
export const GET = withShareToken(async ({ link, reviewer }) => {
  if (!reviewer) {
    return shareJson({ open: [], resolved: [] });
  }

  try {
    const comments = await listReviewerComments(link.id, reviewer.reviewerId);
    return shareJson(comments);
  } catch {
    return shareJson(
      { error: "Failed to load your comments." },
      { status: 500 },
    );
  }
});

/** Creates a new reviewer-isolated comment anchored to the frozen snapshot. */
export const POST = withShareSnapshotToken(async ({ req, link, reviewer }) => {
  if (!reviewer) {
    return shareJson(
      { error: "Please enter your name before commenting." },
      { status: 401 },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return shareJson({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = createCommentSchema.safeParse(rawBody);
  if (!parsed.success) {
    return shareJson(
      { error: "Invalid comment selection or message." },
      { status: 400 },
    );
  }

  try {
    const result = await createReviewerComment({
      link,
      reviewerId: reviewer.reviewerId,
      reviewerName: reviewer.name,
      segments: parsed.data.segments,
      message: parsed.data.message,
    });

    if (!result.ok) {
      return shareJson(
        {
          error: result.error,
          code: result.status === 404 ? "link_unavailable" : "validation_error",
        },
        { status: result.status },
      );
    }

    return shareJson({ comment: result.comment }, { status: 201 });
  } catch {
    return shareJson({ error: "Failed to save comment." }, { status: 500 });
  }
});
