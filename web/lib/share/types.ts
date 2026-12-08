import type { PlateValue } from "@/lib/document/plate-doc";

export const MAX_COMMENTS_PER_REVIEWER = 50;
export const MAX_COMMENTS_PER_LINK = 300;
export const MAX_REVIEWERS_PER_LINK = 100;
export const MAX_MESSAGES_PER_THREAD = 25;
export const MAX_MESSAGE_LENGTH = 2_000;
export const MAX_QUOTED_CHARS = 2_000;
export const MAX_ANCHOR_SEGMENTS = 24;
export const MAX_REVIEWER_NAME_LENGTH = 60;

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
  reviewerCopyId: string;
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

/** Owner-facing summary of a document's share link. */
export type ShareLinkSummary = {
  id: string;
  documentId: string;
  shareUrl: string;
  revokedAt: string | null;
  createdAt: string;
  openCount: number;
  resolvedCount: number;
  reviewerCount: number;
};

/** Owner-facing state for the single-link Share modal. */
export type DocumentShareState = {
  activeLink: ShareLinkSummary | null;
  hasRevokedLink: boolean;
  totalOpen: number;
  totalResolved: number;
  totalReviewers: number;
};

/** Owner-facing summary of an individual reviewer's isolated review copy. */
export type ReviewerCopySummary = {
  id: string;
  documentId: string;
  shareLinkId: string;
  reviewerId: string;
  reviewerName: string;
  snapshotTitle: string | null;
  sourceRev: string | null;
  lockedAt: string | null;
  linkRevokedAt: string | null;
  openCount: number;
  resolvedCount: number;
  latestAt: string;
  createdAt: string;
};

/** Locked read-only snapshot captured for a reviewer copy on their first comment. */
export type ReviewerCopySnapshot = {
  id: string;
  documentId: string;
  shareLinkId: string;
  reviewerId: string;
  reviewerName: string;
  snapshotTitle: string;
  snapshotDoc: PlateValue;
  sourceRev: string;
  lockedAt: string;
  linkRevokedAt: string | null;
  createdAt: string;
};

export type DocumentFeedbackPayload = {
  documentId: string;
  documentTitle: string;
  activeLink: ShareLinkSummary | null;
  hasRevokedLink: boolean;
  reviewers: ReviewerCopySummary[];
  comments: FeedbackComment[];
  selectedSnapshot: ReviewerCopySnapshot | null;
  /** True when all reviewers with feedback locked on the exact same draft revision. */
  sharedRevision: boolean;
};

/** Joins multi-block anchor segments into a readable quoted excerpt. */
export function formatAnchorQuote(anchor: FeedbackAnchor): string {
  return anchor.segments
    .map((s) => s.text)
    .filter((t) => t.length > 0)
    .join("\n\n");
}
