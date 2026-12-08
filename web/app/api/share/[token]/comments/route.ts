import { z } from "zod";
import { shareJson, withShareToken } from "@/lib/share/server";
import {
  createReviewerComment,
  getEffectiveReviewerCopyState,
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
  expectedRevision: z.string().min(1).max(128),
});

/**
 * Returns ONLY the calling reviewer's own isolated threads on their reviewer
 * copy plus their effective `revision` and `lockedAt` so stale tabs know when
 * to refresh. Unidentified visitors receive empty thread lists (zero leakage).
 */
export const GET = withShareToken(async ({ link, reviewer }) => {
  try {
    const effectiveState = await getEffectiveReviewerCopyState(
      link,
      reviewer?.reviewerId,
    );

    if (!effectiveState) {
      return shareJson(
        {
          error: "This share link is no longer available.",
          code: "link_unavailable",
        },
        { status: 404 },
      );
    }

    const comments = effectiveState.copyId
      ? await listReviewerComments(effectiveState.copyId)
      : { open: [], resolved: [] };

    return shareJson({
      ...comments,
      revision: effectiveState.revision,
      lockedAt: effectiveState.lockedAt,
      reviewerName: effectiveState.reviewerName,
    });
  } catch {
    return shareJson(
      { error: "Failed to load your comments." },
      { status: 500 },
    );
  }
});

/**
 * Creates a new reviewer-isolated comment. Locks the calling reviewer's own
 * copy atomically on their first valid comment and returns 409 if the reviewer
 * is viewing a stale revision.
 */
export const POST = withShareToken(async ({ req, link, reviewer }) => {
  if (!reviewer) {
    return shareJson(
      {
        error: "Please enter your name before commenting.",
        code: "identity_required",
      },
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
      shareLinkId: link.id,
      reviewerId: reviewer.reviewerId,
      segments: parsed.data.segments,
      message: parsed.data.message,
      expectedRevision: parsed.data.expectedRevision,
    });

    if (!result.ok) {
      return shareJson(
        {
          error: result.error,
          code: result.code,
          ...(result.currentRevision !== undefined
            ? { currentRevision: result.currentRevision }
            : {}),
          ...(result.lockedAt !== undefined
            ? { lockedAt: result.lockedAt }
            : {}),
        },
        { status: result.status },
      );
    }

    return shareJson(
      {
        comment: result.comment,
        lockedAt: result.lockedAt,
        revision: result.revision,
      },
      { status: 201 },
    );
  } catch {
    return shareJson({ error: "Failed to save comment." }, { status: 500 });
  }
});
