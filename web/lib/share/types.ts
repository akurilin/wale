import type { PlateValue } from "@/lib/document/plate-doc";

export const MAX_COMMENTS_PER_REVIEWER = 50;
export const MAX_COMMENTS_PER_LINK = 300;
export const MAX_MESSAGES_PER_THREAD = 25;
export const MAX_MESSAGE_LENGTH = 2_000;
export const MAX_QUOTED_CHARS = 2_000;
export const MAX_ANCHOR_SEGMENTS = 24;
export const MAX_REVIEWER_NAME_LENGTH = 60;
export const MAX_LINK_LABEL_LENGTH = 100;

export type FeedbackStatus = "open" | "resolved" | "deleted";

export type FeedbackAnchorSegmentInput = {
  blockId: string;
  /** UTF-16 code-unit offset within the top-level block's flattened text (inclusive). */
  start: number;
  /** UTF-16 code-unit offset within the top-level block's flattened text (exclusive). */
  end: number;
};

export type FeedbackAnchorSegment = FeedbackAnchorSegmentInput & {
  blockIndex: number;
  text: string;
};

export type FeedbackAnchor = {
  segments: FeedbackAnchorSegment[];
  /** Up to 32 UTF-16 chars preceding the first segment in its block. */
  prefix: string;
  /** Up to 32 UTF-16 chars following the last segment in its block. */
  suffix: string;
};

export type FeedbackMessage = {
  id: string;
  authorType: "reviewer" | "owner";
  authorName: string;
  content: string;
  createdAt: string;
  editedAt?: string;
};

/** Owner-facing representation of a feedback thread. */
export type FeedbackComment = {
  id: string;
  shareLinkId: string;
  documentId: string;
  status: FeedbackStatus;
  authorId: string;
  authorName: string;
  anchor: FeedbackAnchor;
  quotedText: string;
  messages: FeedbackMessage[];
  createdAt: string;
  updatedAt: string;
};

/**
 * Reviewer-facing DTO for a feedback message: never exposes raw internal IDs
 * of other users; exposes explicit capability flags.
 */
export type PublicFeedbackMessage = {
  id: string;
  authorType: "reviewer" | "owner";
  authorName: string;
  content: string;
  createdAt: string;
  editedAt?: string;
  isMine: boolean;
  canEdit: boolean;
};

/** Reviewer-facing DTO for their own isolated feedback thread on `/s/[token]`. */
export type PublicFeedbackComment = {
  id: string;
  status: "open" | "resolved";
  authorName: string;
  anchor: FeedbackAnchor;
  quotedText: string;
  messages: PublicFeedbackMessage[];
  canDelete: boolean;
  createdAt: string;
  updatedAt: string;
};

/** Owner-facing summary of a share link for a document. */
export type ShareLinkSummary = {
  id: string;
  documentId: string;
  label: string;
  shareUrl: string;
  snapshotTitle: string | null;
  sourceRev: string | null;
  lockedAt: string | null;
  revokedAt: string | null;
  createdAt: string;
  openCount: number;
  resolvedCount: number;
  participantCount: number;
};

export type ShareLinkSnapshot = {
  id: string;
  documentId: string;
  label: string;
  snapshotTitle: string;
  snapshotDoc: PlateValue;
  sourceRev: string;
  lockedAt: string;
  revokedAt: string | null;
  createdAt: string;
};

export type FeedbackParticipant = {
  authorId: string;
  authorName: string;
  openCount: number;
  resolvedCount: number;
  latestAt: string;
};

export type DocumentFeedbackPayload = {
  documentId: string;
  documentTitle: string;
  links: ShareLinkSummary[];
  participants: FeedbackParticipant[];
  comments: FeedbackComment[];
  selectedSnapshot: ShareLinkSnapshot | null;
};

/** Joins multi-block anchor segments into a readable quoted excerpt. */
export function formatAnchorQuote(anchor: FeedbackAnchor): string {
  return anchor.segments
    .map((s) => s.text)
    .filter((t) => t.length > 0)
    .join("\n\n");
}
