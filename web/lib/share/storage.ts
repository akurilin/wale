import { randomBytes } from "node:crypto";
import {
  buildShareToken,
  FEEDBACK_COMMENT_ID_RE,
  generateShareLinkId,
  generateShareLinkSalt,
  getAppUrl,
  parseShareToken,
  REVIEWER_COPY_ID_RE,
  SHARE_LINK_ID_RE,
  verifyShareToken,
} from "@/lib/auth/session";
import { getSql } from "@/lib/db/client";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { normalizeDocument, type PlateValue } from "@/lib/document/plate-doc";
import { documentExists } from "@/lib/document/storage";
import {
  buildSanitizedSnapshotDoc,
  getShareSnapshotRevision,
  validateAndBuildAnchor,
} from "./snapshot";
import {
  type DocumentFeedbackPayload,
  type DocumentShareState,
  type FeedbackAnchor,
  type FeedbackAnchorSegmentInput,
  type FeedbackComment,
  type FeedbackMessage,
  type FeedbackStatus,
  formatAnchorQuote,
  MAX_COMMENTS_PER_LINK,
  MAX_COMMENTS_PER_REVIEWER,
  MAX_MESSAGE_LENGTH,
  MAX_MESSAGES_PER_THREAD,
  MAX_REVIEWER_NAME_LENGTH,
  MAX_REVIEWERS_PER_LINK,
  type PublicFeedbackComment,
  type ReviewerCopySnapshot,
  type ReviewerCopySummary,
  type ShareLinkSummary,
} from "./types";

type ShareLinkRow = {
  id: string;
  document_id: string;
  token_salt: string;
  revoked_at: Date | string | null;
  created_at: Date | string;
};

type ShareLinkSummaryRow = ShareLinkRow & {
  open_count: string | number;
  resolved_count: string | number;
  reviewer_count: string | number;
};

type ReviewerCopyRow = {
  id: string;
  document_id: string;
  share_link_id: string;
  reviewer_id: string;
  reviewer_name: string;
  snapshot_title: string | null;
  snapshot_doc: unknown;
  source_rev: string | null;
  locked_at: Date | string | null;
  created_at: Date | string;
  updated_at: Date | string;
  link_revoked_at?: Date | string | null;
};

type ReviewerCopySummaryRow = Omit<ReviewerCopyRow, "snapshot_doc"> & {
  link_revoked_at: Date | string | null;
  open_count: string | number;
  resolved_count: string | number;
  latest_comment_at: Date | string | null;
};

type FeedbackRow = {
  id: string;
  share_link_id: string;
  reviewer_copy_id: string;
  document_id: string;
  status: FeedbackStatus;
  author_id: string;
  author_name: string;
  anchor: FeedbackAnchor;
  messages: FeedbackMessage[];
  created_at: Date | string;
  updated_at: Date | string;
};

export const OWNER_DISPLAY_NAME = "Author";

export function generateFeedbackCommentId(): string {
  return `rc_${randomBytes(9).toString("base64url")}`;
}

export function generateFeedbackMessageId(): string {
  return `fm_${randomBytes(8).toString("base64url")}`;
}

export function generateReviewerCopyId(): string {
  return `cp_${randomBytes(9).toString("base64url")}`;
}

export function isValidShareLinkId(id: string): boolean {
  return SHARE_LINK_ID_RE.test(id);
}

export function isValidFeedbackCommentId(id: string): boolean {
  return FEEDBACK_COMMENT_ID_RE.test(id);
}

export function isValidReviewerCopyId(id: string): boolean {
  return REVIEWER_COPY_ID_RE.test(id);
}

/** Strips ASCII control characters, normalizes whitespace, and truncates on Unicode code points. */
export function sanitizeReviewerName(raw: string): string {
  const cleaned = raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return truncateCodePoints(cleaned, MAX_REVIEWER_NAME_LENGTH);
}

/** Truncates a string to at most `maxCodeUnits` UTF-16 code units without splitting surrogate pairs. */
function truncateCodePoints(str: string, maxCodeUnits: number): string {
  if (str.length <= maxCodeUnits) return str;
  let out = "";
  for (const ch of str) {
    if (out.length + ch.length > maxCodeUnits) break;
    out += ch;
  }
  return out;
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toIsoNullable(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  return toIso(value);
}

function isPgUniqueViolation(
  error: unknown,
  constraintName?: string,
): boolean {
  if (!error || typeof error !== "object") return false;
  const pgErr = error as { code?: string; constraint_name?: string; constraint?: string };
  if (pgErr.code !== "23505") return false;
  if (!constraintName) return true;
  return (
    pgErr.constraint_name === constraintName ||
    pgErr.constraint === constraintName
  );
}

function buildShareUrl(linkId: string, salt: string): string {
  const token = buildShareToken(linkId, salt);
  return `${getAppUrl()}/s/${token}`;
}

function toShareLinkSummary(row: ShareLinkSummaryRow): ShareLinkSummary {
  return {
    id: row.id,
    documentId: row.document_id,
    shareUrl: buildShareUrl(row.id, row.token_salt),
    revokedAt: toIsoNullable(row.revoked_at),
    createdAt: toIso(row.created_at),
    openCount: Number(row.open_count ?? 0),
    resolvedCount: Number(row.resolved_count ?? 0),
    reviewerCount: Number(row.reviewer_count ?? 0),
  };
}

function toReviewerCopySummary(
  row: ReviewerCopySummaryRow,
): ReviewerCopySummary {
  return {
    id: row.id,
    documentId: row.document_id,
    shareLinkId: row.share_link_id,
    reviewerId: row.reviewer_id,
    reviewerName: row.reviewer_name,
    snapshotTitle: row.snapshot_title,
    sourceRev: row.source_rev,
    lockedAt: toIsoNullable(row.locked_at),
    linkRevokedAt: toIsoNullable(row.link_revoked_at),
    openCount: Number(row.open_count ?? 0),
    resolvedCount: Number(row.resolved_count ?? 0),
    latestAt: toIso(row.latest_comment_at ?? row.updated_at),
    createdAt: toIso(row.created_at),
  };
}

function toReviewerCopySnapshot(
  row: ReviewerCopyRow,
): ReviewerCopySnapshot | null {
  if (
    row.locked_at === null ||
    row.snapshot_title === null ||
    row.snapshot_doc === null ||
    row.source_rev === null
  ) {
    return null;
  }
  return {
    id: row.id,
    documentId: row.document_id,
    shareLinkId: row.share_link_id,
    reviewerId: row.reviewer_id,
    reviewerName: row.reviewer_name,
    snapshotTitle: row.snapshot_title,
    snapshotDoc: normalizeDocument(row.snapshot_doc),
    sourceRev: row.source_rev,
    lockedAt: toIso(row.locked_at),
    linkRevokedAt: toIsoNullable(row.link_revoked_at),
    createdAt: toIso(row.created_at),
  };
}

function toFeedbackComment(row: FeedbackRow): FeedbackComment {
  const anchor: FeedbackAnchor = row.anchor ?? {
    segments: [],
    prefix: "",
    suffix: "",
  };
  const rawMessages = Array.isArray(row.messages) ? row.messages : [];
  const messages: FeedbackMessage[] = rawMessages.map((m) =>
    m.authorType === "reviewer"
      ? { ...m, authorName: row.author_name }
      : { ...m, authorName: OWNER_DISPLAY_NAME },
  );
  return {
    id: row.id,
    shareLinkId: row.share_link_id,
    reviewerCopyId: row.reviewer_copy_id,
    documentId: row.document_id,
    status: row.status,
    authorId: row.author_id,
    authorName: row.author_name,
    anchor,
    quotedText: formatAnchorQuote(anchor),
    messages,
    createdAt: toIso(row.created_at),
    updatedAt: toIso(row.updated_at),
  };
}

function toPublicFeedbackComment(
  comment: FeedbackComment,
): PublicFeedbackComment {
  const hasOwnerReply = comment.messages.some((m) => m.authorType === "owner");
  return {
    id: comment.id,
    status: comment.status === "resolved" ? "resolved" : "open",
    authorName: comment.authorName,
    anchor: comment.anchor,
    quotedText: comment.quotedText,
    messages: comment.messages.map((m) => ({
      id: m.id,
      authorType: m.authorType,
      authorName:
        m.authorType === "owner" ? OWNER_DISPLAY_NAME : comment.authorName,
      content: m.content,
      createdAt: m.createdAt,
      ...(m.editedAt ? { editedAt: m.editedAt } : {}),
      isMine: m.authorType === "reviewer",
      canEdit: m.authorType === "reviewer",
    })),
    canDelete: !hasOwnerReply,
    createdAt: comment.createdAt,
    updatedAt: comment.updatedAt,
  };
}

/**
 * Picks a unique case-insensitive reviewer name on a share link, appending
 * ` 2`, ` 3`, ... (respecting `MAX_REVIEWER_NAME_LENGTH` and UTF-16 surrogate
 * boundaries) when taken.
 */
function pickAvailableReviewerName(
  baseName: string,
  takenLowerNames: Set<string>,
  rejectedExactNames: Set<string> = new Set(),
): string {
  const isFree = (candidate: string) =>
    !takenLowerNames.has(candidate.toLowerCase()) &&
    !rejectedExactNames.has(candidate);

  if (isFree(baseName)) {
    return baseName;
  }
  for (let n = 2; n <= 999; n += 1) {
    const suffix = ` ${n}`;
    const trimmedBase = truncateCodePoints(
      baseName,
      Math.max(1, MAX_REVIEWER_NAME_LENGTH - suffix.length),
    ).trimEnd();
    const candidate = `${trimmedBase}${suffix}`;
    if (isFree(candidate)) {
      return candidate;
    }
  }
  const randomSuffix = ` ${randomBytes(3).toString("hex")}`;
  const trimmedBase = truncateCodePoints(
    baseName,
    Math.max(1, MAX_REVIEWER_NAME_LENGTH - randomSuffix.length),
  ).trimEnd();
  return `${trimmedBase}${randomSuffix}`;
}

// =============================================================================
// Owner Operations (authenticated)
// =============================================================================

async function queryShareLinkSummaryById(
  sql: ReturnType<typeof getSql>,
  linkId: string,
): Promise<ShareLinkSummary | null> {
  const [row] = await sql<ShareLinkSummaryRow[]>`
    select
      sl.id,
      sl.document_id,
      sl.token_salt,
      sl.revoked_at,
      sl.created_at,
      count(fc.id) filter (where fc.status = 'open') as open_count,
      count(fc.id) filter (where fc.status = 'resolved') as resolved_count,
      count(distinct fc.reviewer_copy_id) filter (where fc.status <> 'deleted') as reviewer_count
    from share_links sl
    join documents d on d.id = sl.document_id
    left join feedback_comments fc on fc.share_link_id = sl.id
    where sl.id = ${linkId}
      and d.deleted_at is null
    group by sl.id
  `;
  return row ? toShareLinkSummary(row) : null;
}

/**
 * Returns the single active review link for a document (creating one if none
 * exists). When `replace` is true, atomically revokes the existing active link
 * and mints a fresh capability URL while preserving all collected feedback.
 */
export async function getOrCreateShareLink({
  docId,
  replace = false,
}: {
  docId: string;
  replace?: boolean;
}): Promise<{ link: ShareLinkSummary; created: boolean }> {
  const sql = getSql();

  const result = await sql.begin(async (tx) => {
    const [docRow] = await tx<{ id: string }[]>`
      select id from documents
      where id = ${docId}
        and deleted_at is null
      limit 1
    `;
    if (!docRow) {
      throw new DocumentNotFoundError(docId);
    }

    if (replace) {
      await tx`
        update share_links
        set revoked_at = now()
        where document_id = ${docId}
          and revoked_at is null
      `;
    } else {
      const [existing] = await tx<ShareLinkRow[]>`
        select id, document_id, token_salt, revoked_at, created_at
        from share_links
        where document_id = ${docId}
          and revoked_at is null
        limit 1
      `;
      if (existing) {
        return { linkId: existing.id, created: false };
      }
    }

    const id = generateShareLinkId();
    const salt = generateShareLinkSalt();

    try {
      const [inserted] = await tx.savepoint(async (sp) => {
        return sp<ShareLinkRow[]>`
          insert into share_links (id, document_id, token_salt)
          values (${id}, ${docId}, ${salt})
          returning id, document_id, token_salt, revoked_at, created_at
        `;
      });
      return { linkId: inserted.id, created: true };
    } catch (error: unknown) {
      if (isPgUniqueViolation(error, "share_links_one_active_per_doc_idx")) {
        const [winner] = await tx<ShareLinkRow[]>`
          select id, document_id, token_salt, revoked_at, created_at
          from share_links
          where document_id = ${docId}
            and revoked_at is null
          limit 1
        `;
        if (winner) {
          return { linkId: winner.id, created: false };
        }
      }
      throw error;
    }
  });

  const summary = await queryShareLinkSummaryById(sql, result.linkId);
  if (!summary) {
    throw new DocumentNotFoundError(docId);
  }
  return { link: summary, created: result.created };
}

/** Reads the document's single-link sharing state and aggregate feedback counts. */
export async function getDocumentShareState(
  docId: string,
): Promise<DocumentShareState> {
  if (!(await documentExists(docId))) {
    throw new DocumentNotFoundError(docId);
  }

  const sql = getSql();
  const [linkRows, totalsRows] = await Promise.all([
    sql<ShareLinkSummaryRow[]>`
      select
        sl.id,
        sl.document_id,
        sl.token_salt,
        sl.revoked_at,
        sl.created_at,
        count(fc.id) filter (where fc.status = 'open') as open_count,
        count(fc.id) filter (where fc.status = 'resolved') as resolved_count,
        count(distinct fc.reviewer_copy_id) filter (where fc.status <> 'deleted') as reviewer_count
      from share_links sl
      left join feedback_comments fc on fc.share_link_id = sl.id
      where sl.document_id = ${docId}
      group by sl.id
      order by sl.created_at desc, sl.id desc
    `,
    sql<{
      open_count: string | number;
      resolved_count: string | number;
      reviewer_count: string | number;
    }[]>`
      select
        count(fc.id) filter (where fc.status = 'open') as open_count,
        count(fc.id) filter (where fc.status = 'resolved') as resolved_count,
        count(distinct fc.reviewer_copy_id) filter (where fc.status <> 'deleted') as reviewer_count
      from feedback_comments fc
      where fc.document_id = ${docId}
    `,
  ]);

  const activeRow = linkRows.find((r) => r.revoked_at === null) ?? null;
  const hasRevokedLink = linkRows.some((r) => r.revoked_at !== null);
  const totals = totalsRows[0];

  return {
    activeLink: activeRow ? toShareLinkSummary(activeRow) : null,
    hasRevokedLink,
    totalOpen: Number(totals?.open_count ?? 0),
    totalResolved: Number(totals?.resolved_count ?? 0),
    totalReviewers: Number(totals?.reviewer_count ?? 0),
  };
}

/** Permanently revokes a share link while preserving all collected feedback. */
export async function revokeShareLink(
  linkId: string,
): Promise<ShareLinkSummary | null> {
  const sql = getSql();

  const [updated] = await sql<{ id: string }[]>`
    update share_links sl
    set revoked_at = coalesce(sl.revoked_at, now())
    from documents d
    where sl.id = ${linkId}
      and d.id = sl.document_id
      and d.deleted_at is null
    returning sl.id
  `;
  if (!updated) return null;

  return queryShareLinkSummaryById(sql, updated.id);
}

/**
 * Permanently deletes a share link and cascades deletion of its reviewer copies
 * and associated feedback comments.
 */
export async function deleteShareLink(linkId: string): Promise<boolean> {
  const sql = getSql();

  const rows = await sql`
    delete from share_links sl
    using documents d
    where sl.id = ${linkId}
      and d.id = sl.document_id
      and d.deleted_at is null
    returning sl.id
  `;

  return rows.length > 0;
}

/**
 * Permanently deletes an individual reviewer's copy (and its comments) without
 * affecting the shared link or other reviewers.
 */
export async function deleteReviewerCopy(copyId: string): Promise<boolean> {
  const sql = getSql();

  const rows = await sql`
    delete from reviewer_copies rc
    using documents d
    where rc.id = ${copyId}
      and d.id = rc.document_id
      and d.deleted_at is null
    returning rc.id
  `;

  return rows.length > 0;
}

/** Fast count of open external feedback threads on a document (for top-bar badge). */
export async function countOpenFeedbackForDocument(
  docId: string,
): Promise<number> {
  const sql = getSql();
  const [row] = await sql<{ count: string | number }[]>`
    select count(*) as count
    from feedback_comments fc
    join documents d on d.id = fc.document_id
    where fc.document_id = ${docId}
      and fc.status = 'open'
      and d.deleted_at is null
  `;
  return Number(row?.count ?? 0);
}

/**
 * Loads the complete owner feedback review payload for `/d/[docId]/feedback`:
 * active share link status, all reviewers with feedback (each backed by their
 * own isolated copy/snapshot), non-deleted feedback threads, and the selected
 * frozen snapshot document.
 */
export async function readDocumentFeedbackPayload(
  docId: string,
  options: { selectedCopyId?: string | null } = {},
): Promise<DocumentFeedbackPayload | null> {
  const sql = getSql();

  const [docRow] = await sql<{ id: string; title: string }[]>`
    select id, title from documents
    where id = ${docId} and deleted_at is null
    limit 1
  `;
  if (!docRow) return null;

  const [shareState, copyRows, commentRows] = await Promise.all([
    getDocumentShareState(docId),
    sql<ReviewerCopySummaryRow[]>`
      select
        rc.id,
        rc.document_id,
        rc.share_link_id,
        rc.reviewer_id,
        rc.reviewer_name,
        rc.snapshot_title,
        rc.source_rev,
        rc.locked_at,
        rc.created_at,
        rc.updated_at,
        sl.revoked_at as link_revoked_at,
        count(fc.id) filter (where fc.status = 'open') as open_count,
        count(fc.id) filter (where fc.status = 'resolved') as resolved_count,
        max(fc.updated_at) filter (where fc.status <> 'deleted') as latest_comment_at
      from reviewer_copies rc
      join share_links sl on sl.id = rc.share_link_id
      left join feedback_comments fc on fc.reviewer_copy_id = rc.id
      where rc.document_id = ${docId}
      group by rc.id, sl.revoked_at
      having count(fc.id) filter (where fc.status <> 'deleted') > 0
      order by coalesce(max(fc.updated_at) filter (where fc.status <> 'deleted'), rc.updated_at) desc, rc.id desc
    `,
    sql<FeedbackRow[]>`
      select id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where document_id = ${docId} and status <> 'deleted'
      order by created_at asc, id asc
    `,
  ]);

  const reviewers = copyRows.map(toReviewerCopySummary);
  const comments = commentRows.map(toFeedbackComment);

  const distinctRevs = new Set(
    reviewers
      .map((r) => r.sourceRev)
      .filter((rev): rev is string => typeof rev === "string" && rev.length > 0),
  );
  const sharedRevision = reviewers.length > 0 && distinctRevs.size === 1;

  // Resolve which locked snapshot to load:
  // - Specific reviewer selected -> that reviewer's copy snapshot.
  // - "all" (null) -> if all reviewers locked on the exact same sourceRev,
  //   load that shared snapshot so we can overlay everyone's highlights together;
  //   otherwise return null so the client renders the cross-copy inbox feed.
  // - Unspecified (initial load) -> if sharedRevision, load the shared snapshot;
  //   otherwise default to the newest reviewer with open feedback (or first reviewer).
  let snapshotCopyId: string | null = null;
  if (options.selectedCopyId === null) {
    snapshotCopyId = sharedRevision ? (reviewers[0]?.id ?? null) : null;
  } else if (
    options.selectedCopyId &&
    reviewers.some((r) => r.id === options.selectedCopyId)
  ) {
    snapshotCopyId = options.selectedCopyId;
  } else if (reviewers.length > 0) {
    snapshotCopyId =
      reviewers.find((r) => r.openCount > 0 && r.lockedAt !== null)?.id ??
      reviewers.find((r) => r.lockedAt !== null)?.id ??
      null;
  }

  let selectedSnapshot: ReviewerCopySnapshot | null = null;
  if (snapshotCopyId) {
    const [snapRow] = await sql<ReviewerCopyRow[]>`
      select
        rc.id,
        rc.document_id,
        rc.share_link_id,
        rc.reviewer_id,
        rc.reviewer_name,
        rc.snapshot_title,
        rc.snapshot_doc,
        rc.source_rev,
        rc.locked_at,
        rc.created_at,
        rc.updated_at,
        sl.revoked_at as link_revoked_at
      from reviewer_copies rc
      join share_links sl on sl.id = rc.share_link_id
      where rc.id = ${snapshotCopyId}
        and rc.document_id = ${docId}
        and rc.locked_at is not null
      limit 1
    `;
    if (snapRow) {
      selectedSnapshot = toReviewerCopySnapshot(snapRow);
    }
  }

  return {
    documentId: docRow.id,
    documentTitle: docRow.title,
    activeLink: shareState.activeLink,
    hasRevokedLink: shareState.hasRevokedLink,
    reviewers,
    comments,
    selectedSnapshot,
    sharedRevision,
  };
}

/** Lists non-deleted feedback comments for the owner's read-only AI assistant tool. */
export async function listFeedbackForAssistant(
  docId: string,
  {
    includeResolved = false,
    reviewerName,
    reviewerCopyId,
  }: {
    includeResolved?: boolean;
    reviewerName?: string;
    reviewerCopyId?: string;
  } = {},
): Promise<{
  reviewers: Array<{
    id: string;
    reviewerName: string;
    lockedAt: string | null;
    revoked: boolean;
  }>;
  truncated: boolean;
  feedback: Array<{
    id: string;
    reviewerCopyId: string;
    status: FeedbackStatus;
    snapshotQuotedText: string;
    untrusted_reviewer_text: {
      reviewerName: string;
      messages: Array<{
        authorType: "reviewer" | "owner";
        authorName: string;
        content: string;
        createdAt: string;
      }>;
    };
    createdAt: string;
  }>;
}> {
  if (!(await documentExists(docId))) {
    throw new DocumentNotFoundError(docId);
  }

  const LIMIT = 100;
  const sql = getSql();
  const normalizedName = reviewerName?.trim().toLowerCase() || null;
  const copyFilter = reviewerCopyId?.trim() || null;

  const [copyRows, commentRows] = await Promise.all([
    sql<{
      id: string;
      reviewer_name: string;
      locked_at: Date | string | null;
      revoked_at: Date | string | null;
    }[]>`
      select rc.id, rc.reviewer_name, rc.locked_at, sl.revoked_at
      from reviewer_copies rc
      join share_links sl on sl.id = rc.share_link_id
      where rc.document_id = ${docId}
        and exists (
          select 1 from feedback_comments fc
          where fc.reviewer_copy_id = rc.id
            and fc.status <> 'deleted'
        )
      order by rc.created_at desc
    `,
    sql<FeedbackRow[]>`
      select id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where document_id = ${docId}
        and (${includeResolved} and status <> 'deleted' or not ${includeResolved} and status = 'open')
        and (${copyFilter === null} or reviewer_copy_id = ${copyFilter ?? ""})
        and (${normalizedName === null} or lower(author_name) = ${normalizedName ?? ""})
      order by created_at desc, id desc
      limit ${LIMIT + 1}
    `,
  ]);

  const truncated = commentRows.length > LIMIT;
  const bounded = truncated ? commentRows.slice(0, LIMIT) : commentRows;

  return {
    reviewers: copyRows.map((r) => ({
      id: r.id,
      reviewerName: r.reviewer_name,
      lockedAt: toIsoNullable(r.locked_at),
      revoked: r.revoked_at !== null,
    })),
    truncated,
    feedback: bounded.map(toFeedbackComment).map((c) => ({
      id: c.id,
      reviewerCopyId: c.reviewerCopyId,
      status: c.status,
      snapshotQuotedText: c.quotedText,
      untrusted_reviewer_text: {
        reviewerName: c.authorName,
        messages: c.messages.map((m) => ({
          authorType: m.authorType,
          authorName:
            m.authorType === "owner" ? OWNER_DISPLAY_NAME : m.authorName,
          content: m.content,
          createdAt: m.createdAt,
        })),
      },
      createdAt: c.createdAt,
    })),
  };
}

/** Appends a private owner reply to a reviewer's isolated feedback thread. */
export async function replyToFeedbackAsOwner(
  commentId: string,
  content: string,
): Promise<
  | { ok: true; comment: FeedbackComment }
  | { ok: false; status: 400 | 404 | 409; error: string }
> {
  const trimmed = content.trim();
  if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Reply must be 1–${MAX_MESSAGE_LENGTH} characters.`,
    };
  }

  return getSql().begin(async (tx) => {
    const [existing] = await tx<
      (FeedbackRow & { revoked_at: Date | string | null })[]
    >`
      select fc.id, fc.share_link_id, fc.reviewer_copy_id, fc.document_id, fc.status, fc.author_id, fc.author_name, fc.anchor, fc.messages, fc.created_at, fc.updated_at, sl.revoked_at
      from feedback_comments fc
      join share_links sl on sl.id = fc.share_link_id
      join documents d on d.id = fc.document_id
      where fc.id = ${commentId}
        and fc.status <> 'deleted'
        and d.deleted_at is null
      for share of sl
      for update of fc
    `;
    if (!existing) {
      return { ok: false, status: 404, error: "Feedback thread not found." };
    }
    if (existing.revoked_at !== null) {
      return {
        ok: false,
        status: 409,
        error: "Cannot reply after this share link has been revoked.",
      };
    }

    const currentMessages = Array.isArray(existing.messages)
      ? existing.messages
      : [];
    if (currentMessages.length >= MAX_MESSAGES_PER_THREAD) {
      return {
        ok: false,
        status: 400,
        error: `Thread reached the maximum of ${MAX_MESSAGES_PER_THREAD} messages.`,
      };
    }

    const nextMessages: FeedbackMessage[] = [
      ...currentMessages,
      {
        id: generateFeedbackMessageId(),
        authorType: "owner",
        authorName: OWNER_DISPLAY_NAME,
        content: trimmed,
        createdAt: new Date().toISOString(),
      },
    ];

    const [updated] = await tx<FeedbackRow[]>`
      update feedback_comments
      set messages = ${tx.json(nextMessages as never)}, updated_at = now()
      where id = ${commentId}
      returning id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    `;

    return { ok: true, comment: toFeedbackComment(updated) };
  });
}

/** Edits an existing owner reply inside a feedback thread. */
export async function editOwnerFeedbackReply(
  commentId: string,
  messageId: string,
  content: string,
): Promise<FeedbackComment | null> {
  const trimmed = content.trim();
  if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) return null;

  return getSql().begin(async (tx) => {
    const [existing] = await tx<FeedbackRow[]>`
      select fc.id, fc.share_link_id, fc.reviewer_copy_id, fc.document_id, fc.status, fc.author_id, fc.author_name, fc.anchor, fc.messages, fc.created_at, fc.updated_at
      from feedback_comments fc
      join documents d on d.id = fc.document_id
      where fc.id = ${commentId}
        and fc.status <> 'deleted'
        and d.deleted_at is null
      for update of fc
    `;
    if (!existing) return null;

    const currentMessages = Array.isArray(existing.messages)
      ? existing.messages
      : [];
    let found = false;
    const now = new Date().toISOString();
    const nextMessages = currentMessages.map((m) => {
      if (m.id === messageId && m.authorType === "owner") {
        found = true;
        return { ...m, content: trimmed, editedAt: now };
      }
      return m;
    });
    if (!found) return null;

    const [updated] = await tx<FeedbackRow[]>`
      update feedback_comments
      set messages = ${tx.json(nextMessages as never)}, updated_at = now()
      where id = ${commentId}
      returning id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    `;

    return updated ? toFeedbackComment(updated) : null;
  });
}

/** Updates a feedback thread's status (`open` <-> `resolved`) as the owner. */
export async function updateFeedbackStatus(
  commentId: string,
  status: "open" | "resolved",
): Promise<FeedbackComment | null> {
  const sql = getSql();

  const [updated] = await sql<FeedbackRow[]>`
    update feedback_comments fc
    set status = ${status}, updated_at = now()
    from documents d
    where fc.id = ${commentId}
      and fc.status <> 'deleted'
      and d.id = fc.document_id
      and d.deleted_at is null
    returning fc.id, fc.share_link_id, fc.reviewer_copy_id, fc.document_id, fc.status, fc.author_id, fc.author_name, fc.anchor, fc.messages, fc.created_at, fc.updated_at
  `;

  return updated ? toFeedbackComment(updated) : null;
}

/** Permanently deletes a feedback thread as the owner. */
export async function deleteFeedbackCommentAsOwner(
  commentId: string,
): Promise<boolean> {
  const sql = getSql();

  const rows = await sql`
    delete from feedback_comments fc
    using documents d
    where fc.id = ${commentId}
      and d.id = fc.document_id
      and d.deleted_at is null
    returning fc.id
  `;

  return rows.length > 0;
}

// =============================================================================
// Public Reviewer Operations (strictly token-verified + per-reviewer copy)
// =============================================================================

export type ResolvedActiveShareLinkMeta = {
  id: string;
  documentId: string;
  createdAt: string;
};

export type ResolvedReviewerShareView = {
  linkId: string;
  documentId: string;
  copyId: string | null;
  reviewerName: string | null;
  title: string;
  doc: PlateValue;
  revision: string;
  lockedAt: string | null;
  createdAt: string;
};

/**
 * Lightweight token verification that does NOT load or normalize document JSONB
 * — used by polling, identity, and comment mutations.
 */
export async function resolveActiveShareLinkMetaByToken(
  token: string,
): Promise<ResolvedActiveShareLinkMeta | null> {
  const parsed = parseShareToken(token);
  if (!parsed) return null;

  const sql = getSql();
  const [row] = await sql<ShareLinkRow[]>`
    select sl.id, sl.document_id, sl.token_salt, sl.revoked_at, sl.created_at
    from share_links sl
    join documents d on d.id = sl.document_id
    where sl.id = ${parsed.linkId}
      and sl.revoked_at is null
      and d.deleted_at is null
    limit 1
  `;

  if (!row) return null;
  if (!verifyShareToken(token, row.token_salt)) return null;

  return {
    id: row.id,
    documentId: row.document_id,
    createdAt: toIso(row.created_at),
  };
}

/**
 * Returns the calling reviewer's effective revision, lock timestamp, and copy
 * metadata for lightweight 15s polling. Locked copies are metadata-only (zero
 * `documents` reads); unlocked visitors sanitize the live document so private
 * owner comment marks never trigger false drift.
 */
export async function getEffectiveReviewerCopyState(
  link: ResolvedActiveShareLinkMeta,
  reviewerId?: string | null,
): Promise<{
  copyId: string | null;
  reviewerName: string | null;
  revision: string;
  lockedAt: string | null;
} | null> {
  const sql = getSql();

  let copy: {
    id: string;
    reviewer_name: string;
    source_rev: string | null;
    locked_at: Date | string | null;
  } | null = null;

  if (reviewerId) {
    const [copyRow] = await sql<
      {
        id: string;
        reviewer_name: string;
        source_rev: string | null;
        locked_at: Date | string | null;
      }[]
    >`
      select id, reviewer_name, source_rev, locked_at
      from reviewer_copies
      where share_link_id = ${link.id}
        and reviewer_id = ${reviewerId}
      limit 1
    `;
    copy = copyRow ?? null;
  }

  if (copy && copy.locked_at !== null && copy.source_rev !== null) {
    return {
      copyId: copy.id,
      reviewerName: copy.reviewer_name,
      revision: copy.source_rev,
      lockedAt: toIso(copy.locked_at),
    };
  }

  const [liveDoc] = await sql<{ title: string; doc: unknown }[]>`
    select title, doc
    from documents
    where id = ${link.documentId}
      and deleted_at is null
    limit 1
  `;
  if (!liveDoc) return null;

  const sanitizedDoc = buildSanitizedSnapshotDoc(liveDoc.doc);
  return {
    copyId: copy?.id ?? null,
    reviewerName: copy?.reviewer_name ?? null,
    revision: getShareSnapshotRevision(liveDoc.title, sanitizedDoc),
    lockedAt: null,
  };
}

/**
 * Resolves a public share capability token to the calling reviewer's effective
 * document view: their locked `reviewer_copies` snapshot if locked, or a fresh
 * sanitized copy of the live document if unlocked / not yet identified.
 */
export async function resolveReviewerShareView(
  token: string,
  reviewerId?: string | null,
): Promise<ResolvedReviewerShareView | null> {
  const parsed = parseShareToken(token);
  if (!parsed) return null;

  const sql = getSql();
  const [row] = await sql<
    (ShareLinkRow & {
      copy_id: string | null;
      copy_reviewer_name: string | null;
      copy_snapshot_title: string | null;
      copy_snapshot_doc: unknown;
      copy_source_rev: string | null;
      copy_locked_at: Date | string | null;
      live_title: string;
      live_doc: unknown;
    })[]
  >`
    select
      sl.id,
      sl.document_id,
      sl.token_salt,
      sl.revoked_at,
      sl.created_at,
      rc.id as copy_id,
      rc.reviewer_name as copy_reviewer_name,
      rc.snapshot_title as copy_snapshot_title,
      rc.snapshot_doc as copy_snapshot_doc,
      rc.source_rev as copy_source_rev,
      rc.locked_at as copy_locked_at,
      d.title as live_title,
      case when rc.locked_at is null then d.doc else null end as live_doc
    from share_links sl
    join documents d on d.id = sl.document_id
    left join reviewer_copies rc
      on rc.share_link_id = sl.id
     and rc.reviewer_id = ${reviewerId ?? ""}
    where sl.id = ${parsed.linkId}
      and sl.revoked_at is null
      and d.deleted_at is null
    limit 1
  `;

  if (!row) return null;
  if (!verifyShareToken(token, row.token_salt)) return null;

  if (
    row.copy_id !== null &&
    row.copy_locked_at !== null &&
    row.copy_snapshot_title !== null &&
    row.copy_snapshot_doc !== null &&
    row.copy_source_rev !== null
  ) {
    return {
      linkId: row.id,
      documentId: row.document_id,
      copyId: row.copy_id,
      reviewerName: row.copy_reviewer_name,
      title: row.copy_snapshot_title,
      doc: normalizeDocument(row.copy_snapshot_doc),
      revision: row.copy_source_rev,
      lockedAt: toIso(row.copy_locked_at),
      createdAt: toIso(row.created_at),
    };
  }

  const sanitizedDoc = buildSanitizedSnapshotDoc(row.live_doc);
  return {
    linkId: row.id,
    documentId: row.document_id,
    copyId: row.copy_id,
    reviewerName: row.copy_reviewer_name,
    title: row.live_title,
    doc: sanitizedDoc,
    revision: getShareSnapshotRevision(row.live_title, sanitizedDoc),
    lockedAt: null,
    createdAt: toIso(row.created_at),
  };
}

export type ClaimReviewerCopyResult =
  | {
      ok: true;
      copyId: string;
      assignedName: string;
      requestedName: string;
      disambiguated: boolean;
    }
  | {
      ok: false;
      status: 400 | 404 | 429;
      code: "validation_error" | "link_unavailable" | "rate_limited";
      error: string;
    };

const MAX_UNLOCKED_COPIES_PER_LINK = 200;

/**
 * Claims or renames the calling reviewer's isolated `reviewer_copies` row on an
 * active share link. Automatically appends a numeric suffix (`"Phil 2"`, etc.)
 * when another reviewer on this share link already holds the requested name.
 * Prunes stale unlocked (zero-comment) copies so abandoned visitors cannot
 * exhaust reviewer slots or hold names forever.
 */
export async function claimReviewerCopy({
  shareLinkId,
  reviewerId,
  requestedName,
}: {
  shareLinkId: string;
  reviewerId: string;
  requestedName: string;
}): Promise<ClaimReviewerCopyResult> {
  const cleanName = sanitizeReviewerName(requestedName);
  if (!cleanName) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Please enter a display name.",
    };
  }
  if (cleanName.toLowerCase() === OWNER_DISPLAY_NAME.toLowerCase()) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: `Please use your own name instead of "${OWNER_DISPLAY_NAME}".`,
    };
  }

  return getSql().begin(async (tx) => {
    // Lock `share_links` exclusively to serialize link-wide copy pruning and
    // unique name allocation cleanly in parent -> child lock order.
    const [activeLink] = await tx<{ id: string; document_id: string }[]>`
      select sl.id, sl.document_id
      from share_links sl
      join documents d on d.id = sl.document_id
      where sl.id = ${shareLinkId}
        and sl.revoked_at is null
        and d.deleted_at is null
      for update of sl
    `;
    if (!activeLink) {
      return {
        ok: false,
        status: 404,
        code: "link_unavailable",
        error: "This share link is no longer available.",
      };
    }

    const [existing] = await tx<{ id: string; reviewer_name: string }[]>`
      select id, reviewer_name
      from reviewer_copies
      where share_link_id = ${activeLink.id}
        and reviewer_id = ${reviewerId}
      for update
    `;

    // Reclaim abandoned unlocked (0-comment) copies older than 7 days, and cap
    // active unlocked copies by evicting the oldest abandoned rows if needed.
    await tx`
      delete from reviewer_copies
      where share_link_id = ${activeLink.id}
        and locked_at is null
        and updated_at < now() - interval '7 days'
        and reviewer_id <> ${reviewerId}
    `;

    if (!existing) {
      await tx`
        delete from reviewer_copies
        where id in (
          select id
          from reviewer_copies
          where share_link_id = ${activeLink.id}
            and locked_at is null
          order by updated_at desc, id desc
          offset ${MAX_UNLOCKED_COPIES_PER_LINK - 1}
        )
      `;
    }

    const rejectedExactNames = new Set<string>();
    const MAX_ATTEMPTS = 8;
    for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt += 1) {
      const takenRows = existing
        ? await tx<{ lower_name: string }[]>`
            select lower(reviewer_name) as lower_name
            from reviewer_copies
            where share_link_id = ${activeLink.id}
              and id <> ${existing.id}
          `
        : await tx<{ lower_name: string }[]>`
            select lower(reviewer_name) as lower_name
            from reviewer_copies
            where share_link_id = ${activeLink.id}
          `;
      const taken = new Set(takenRows.map((r) => r.lower_name));
      const candidate = pickAvailableReviewerName(
        cleanName,
        taken,
        rejectedExactNames,
      );

      try {
        if (existing) {
          await tx.savepoint(async (sp) => {
            await sp`
              update reviewer_copies
              set reviewer_name = ${candidate}, updated_at = now()
              where id = ${existing.id}
            `;
            await sp`
              update feedback_comments
              set author_name = ${candidate}
              where reviewer_copy_id = ${existing.id}
                and status <> 'deleted'
            `;
          });
          return {
            ok: true,
            copyId: existing.id,
            assignedName: candidate,
            requestedName: cleanName,
            disambiguated: candidate.toLowerCase() !== cleanName.toLowerCase(),
          };
        }

        const copyId = generateReviewerCopyId();
        await tx.savepoint(async (sp) => {
          await sp`
            insert into reviewer_copies (
              id,
              document_id,
              share_link_id,
              reviewer_id,
              reviewer_name
            )
            values (
              ${copyId},
              ${activeLink.document_id},
              ${activeLink.id},
              ${reviewerId},
              ${candidate}
            )
          `;
        });
        return {
          ok: true,
          copyId,
          assignedName: candidate,
          requestedName: cleanName,
          disambiguated: candidate.toLowerCase() !== cleanName.toLowerCase(),
        };
      } catch (error: unknown) {
        if (
          isPgUniqueViolation(error, "reviewer_copies_link_name_unique_idx") &&
          attempt < MAX_ATTEMPTS - 1
        ) {
          rejectedExactNames.add(candidate);
          continue;
        }
        if (
          !existing &&
          isPgUniqueViolation(error, "reviewer_copies_share_link_id_reviewer_id_key")
        ) {
          const [concurrent] = await tx<{ id: string; reviewer_name: string }[]>`
            select id, reviewer_name
            from reviewer_copies
            where share_link_id = ${activeLink.id}
              and reviewer_id = ${reviewerId}
            limit 1
          `;
          if (concurrent) {
            return {
              ok: true,
              copyId: concurrent.id,
              assignedName: concurrent.reviewer_name,
              requestedName: cleanName,
              disambiguated:
                concurrent.reviewer_name.toLowerCase() !== cleanName.toLowerCase(),
            };
          }
        }
        throw error;
      }
    }

    throw new Error("Could not allocate a unique reviewer name.");
  });
}

/**
 * Lists ONLY the calling reviewer's own isolated threads on their reviewer copy
 * (open + resolved, excluding deleted). Never leaks any other reviewer's rows.
 */
export async function listReviewerComments(copyId: string): Promise<{
  open: PublicFeedbackComment[];
  resolved: PublicFeedbackComment[];
}> {
  const sql = getSql();
  const rows = await sql<FeedbackRow[]>`
    select id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    from feedback_comments
    where reviewer_copy_id = ${copyId}
      and status <> 'deleted'
    order by created_at asc, id asc
  `;

  const open: PublicFeedbackComment[] = [];
  const resolved: PublicFeedbackComment[] = [];
  for (const row of rows) {
    const dto = toPublicFeedbackComment(toFeedbackComment(row));
    if (dto.status === "resolved") resolved.push(dto);
    else open.push(dto);
  }
  return { open, resolved };
}

export type CreateReviewerCommentResult =
  | {
      ok: true;
      comment: PublicFeedbackComment;
      lockedAt: string;
      revision: string;
    }
  | {
      ok: false;
      status: 400 | 401 | 404 | 409 | 429;
      code:
        | "validation_error"
        | "identity_required"
        | "link_unavailable"
        | "revision_changed"
        | "rate_limited";
      error: string;
      currentRevision?: string;
      lockedAt?: string | null;
    };

/**
 * Creates a new reviewer-isolated feedback thread on the calling reviewer's
 * copy. Locks `share_links` (FOR SHARE) -> `reviewer_copies` (FOR UPDATE) so
 * each reviewer locks their own sanitized snapshot lazily on their first valid
 * comment without freezing the draft for other reviewers on the same link.
 */
export async function createReviewerComment({
  shareLinkId,
  reviewerId,
  segments,
  message,
  expectedRevision,
}: {
  shareLinkId: string;
  reviewerId: string;
  segments: FeedbackAnchorSegmentInput[];
  message: string;
  expectedRevision: string;
}): Promise<CreateReviewerCommentResult> {
  const trimmed = message.trim();
  if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: `Comment must be 1–${MAX_MESSAGE_LENGTH} characters.`,
    };
  }

  return getSql().begin(async (tx) => {
    // Lock `share_links` exclusively (parent -> child order) to serialize
    // link-wide comment and locked-reviewer caps cleanly under concurrency.
    const [activeLink] = await tx<{ id: string; document_id: string }[]>`
      select sl.id, sl.document_id
      from share_links sl
      join documents d on d.id = sl.document_id
      where sl.id = ${shareLinkId}
        and sl.revoked_at is null
        and d.deleted_at is null
      for update of sl
    `;
    if (!activeLink) {
      return {
        ok: false,
        status: 404,
        code: "link_unavailable",
        error: "This share link is no longer available.",
      };
    }

    const [copy] = await tx<ReviewerCopyRow[]>`
      select
        id,
        document_id,
        share_link_id,
        reviewer_id,
        reviewer_name,
        snapshot_title,
        snapshot_doc,
        source_rev,
        locked_at,
        created_at,
        updated_at
      from reviewer_copies
      where share_link_id = ${activeLink.id}
        and reviewer_id = ${reviewerId}
      for update
    `;
    if (!copy) {
      return {
        ok: false,
        status: 401,
        code: "identity_required",
        error: "Please enter your name before commenting.",
      };
    }

    const isAlreadyLocked =
      copy.locked_at !== null &&
      copy.snapshot_title !== null &&
      copy.snapshot_doc !== null &&
      copy.source_rev !== null;

    let effectiveTitle: string;
    let effectiveDoc: PlateValue;
    let effectiveRevision: string;
    let effectiveLockedAt: string | null;

    if (isAlreadyLocked) {
      effectiveTitle = copy.snapshot_title!;
      effectiveDoc = normalizeDocument(copy.snapshot_doc);
      effectiveRevision = copy.source_rev!;
      effectiveLockedAt = toIso(copy.locked_at!);
    } else {
      // Plain SELECT (never FOR UPDATE on documents) to avoid deadlocks with editor saves.
      const [liveDoc] = await tx<{ title: string; doc: unknown }[]>`
        select title, doc
        from documents
        where id = ${activeLink.document_id}
          and deleted_at is null
        limit 1
      `;
      if (!liveDoc) {
        return {
          ok: false,
          status: 404,
          code: "link_unavailable",
          error: "This share link is no longer available.",
        };
      }
      effectiveTitle = liveDoc.title;
      effectiveDoc = buildSanitizedSnapshotDoc(liveDoc.doc);
      effectiveRevision = getShareSnapshotRevision(
        effectiveTitle,
        effectiveDoc,
      );
      effectiveLockedAt = null;
    }

    // Verify expectedRevision against the effective document so a stale tab
    // can never silently anchor to edited prose (including same-length edits).
    if (expectedRevision !== effectiveRevision) {
      return {
        ok: false,
        status: 409,
        code: "revision_changed",
        error:
          "This draft was updated while you were reading. Reload to view the latest version before posting.",
        currentRevision: effectiveRevision,
        lockedAt: effectiveLockedAt,
      };
    }

    // Validate anchor bounds & caps BEFORE writing locked_at so rejected
    // requests never commit a lock without a comment.
    const validated = validateAndBuildAnchor(effectiveDoc, segments);
    if (!validated.ok) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        error: validated.error,
      };
    }

    if (!isAlreadyLocked) {
      const [lockedCountRow] = await tx<{ count: string | number }[]>`
        select count(*) as count
        from reviewer_copies
        where share_link_id = ${activeLink.id}
          and locked_at is not null
      `;
      if (Number(lockedCountRow?.count ?? 0) >= MAX_REVIEWERS_PER_LINK) {
        return {
          ok: false,
          status: 429,
          code: "rate_limited",
          error: "This review link has reached its maximum number of reviewers.",
        };
      }
    }

    const [counts] = await tx<{
      total_count: string | number;
      reviewer_count: string | number;
    }[]>`
      select
        count(*) filter (where status <> 'deleted') as total_count,
        count(*) filter (where status <> 'deleted' and reviewer_copy_id = ${copy.id}) as reviewer_count
      from feedback_comments
      where share_link_id = ${activeLink.id}
    `;

    if (Number(counts?.reviewer_count ?? 0) >= MAX_COMMENTS_PER_REVIEWER) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: `You have reached the limit of ${MAX_COMMENTS_PER_REVIEWER} comments on this review.`,
      };
    }
    if (Number(counts?.total_count ?? 0) >= MAX_COMMENTS_PER_LINK) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: "This share link has reached its maximum comment limit.",
      };
    }

    if (!isAlreadyLocked) {
      const [lockedRow] = await tx<{ locked_at: Date | string }[]>`
        update reviewer_copies
        set
          snapshot_title = ${effectiveTitle},
          snapshot_doc = ${tx.json(effectiveDoc as never)},
          source_rev = ${effectiveRevision},
          locked_at = now(),
          updated_at = now()
        where id = ${copy.id}
        returning locked_at
      `;
      effectiveLockedAt = toIso(lockedRow.locked_at);
    }

    const commentId = generateFeedbackCommentId();
    const now = new Date().toISOString();
    const messages: FeedbackMessage[] = [
      {
        id: generateFeedbackMessageId(),
        authorType: "reviewer",
        authorName: copy.reviewer_name,
        content: trimmed,
        createdAt: now,
      },
    ];

    const [inserted] = await tx<FeedbackRow[]>`
      insert into feedback_comments (
        id,
        share_link_id,
        reviewer_copy_id,
        document_id,
        status,
        author_id,
        author_name,
        anchor,
        messages
      )
      values (
        ${commentId},
        ${activeLink.id},
        ${copy.id},
        ${activeLink.document_id},
        'open',
        ${reviewerId},
        ${copy.reviewer_name},
        ${tx.json(validated.anchor as never)},
        ${tx.json(messages as never)}
      )
      returning id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    `;

    return {
      ok: true,
      comment: toPublicFeedbackComment(toFeedbackComment(inserted)),
      lockedAt: effectiveLockedAt!,
      revision: effectiveRevision,
    };
  });
}

export type ReviewerMutationErrorCode =
  | "link_unavailable"
  | "comment_not_found"
  | "validation_error"
  | "owner_replied";

/**
 * Appends a reviewer reply to their own isolated thread under consistent
 * `share_links` (FOR SHARE) -> `reviewer_copies` (FOR SHARE) -> `feedback_comments` (FOR UPDATE) locks.
 * Automatically reopens a resolved thread so the owner sees the follow-up.
 */
export async function replyToReviewerComment({
  shareLinkId,
  commentId,
  reviewerId,
  content,
}: {
  shareLinkId: string;
  commentId: string;
  reviewerId: string;
  content: string;
}): Promise<
  | { ok: true; comment: PublicFeedbackComment }
  | { ok: false; status: 400 | 404; code: ReviewerMutationErrorCode; error: string }
> {
  const trimmed = content.trim();
  if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: `Reply must be 1–${MAX_MESSAGE_LENGTH} characters.`,
    };
  }

  return getSql().begin(async (tx) => {
    const [activeLink] = await tx<{ id: string }[]>`
      select sl.id
      from share_links sl
      join documents d on d.id = sl.document_id
      where sl.id = ${shareLinkId}
        and sl.revoked_at is null
        and d.deleted_at is null
      for share of sl
    `;
    if (!activeLink) {
      return {
        ok: false,
        status: 404,
        code: "link_unavailable",
        error: "This share link is no longer available.",
      };
    }

    const [copy] = await tx<{ id: string; reviewer_name: string }[]>`
      select id, reviewer_name
      from reviewer_copies
      where share_link_id = ${shareLinkId}
        and reviewer_id = ${reviewerId}
      for share
    `;
    if (!copy) {
      return {
        ok: false,
        status: 404,
        code: "comment_not_found",
        error: "Comment not found.",
      };
    }

    const [existing] = await tx<FeedbackRow[]>`
      select id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where id = ${commentId}
        and reviewer_copy_id = ${copy.id}
        and author_id = ${reviewerId}
        and status <> 'deleted'
      for update
    `;
    if (!existing) {
      return {
        ok: false,
        status: 404,
        code: "comment_not_found",
        error: "Comment not found.",
      };
    }

    const currentMessages = Array.isArray(existing.messages)
      ? existing.messages
      : [];
    if (currentMessages.length >= MAX_MESSAGES_PER_THREAD) {
      return {
        ok: false,
        status: 400,
        code: "validation_error",
        error: `Thread reached the maximum of ${MAX_MESSAGES_PER_THREAD} messages.`,
      };
    }

    const nextMessages: FeedbackMessage[] = [
      ...currentMessages,
      {
        id: generateFeedbackMessageId(),
        authorType: "reviewer",
        authorName: copy.reviewer_name,
        content: trimmed,
        createdAt: new Date().toISOString(),
      },
    ];

    const [updated] = await tx<FeedbackRow[]>`
      update feedback_comments
      set status = 'open', messages = ${tx.json(nextMessages as never)}, author_name = ${copy.reviewer_name}, updated_at = now()
      where id = ${commentId}
      returning id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    `;

    return {
      ok: true,
      comment: toPublicFeedbackComment(toFeedbackComment(updated)),
    };
  });
}

/** Edits one of the reviewer's own messages in their isolated thread. */
export async function editReviewerMessage({
  shareLinkId,
  commentId,
  reviewerId,
  messageId,
  content,
}: {
  shareLinkId: string;
  commentId: string;
  reviewerId: string;
  messageId: string;
  content: string;
}): Promise<
  | { ok: true; comment: PublicFeedbackComment }
  | { ok: false; status: 400 | 404; code: ReviewerMutationErrorCode; error: string }
> {
  const trimmed = content.trim();
  if (!trimmed || trimmed.length > MAX_MESSAGE_LENGTH) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: `Message must be 1–${MAX_MESSAGE_LENGTH} characters.`,
    };
  }

  return getSql().begin(async (tx) => {
    const [activeLink] = await tx<{ id: string }[]>`
      select sl.id
      from share_links sl
      join documents d on d.id = sl.document_id
      where sl.id = ${shareLinkId}
        and sl.revoked_at is null
        and d.deleted_at is null
      for share of sl
    `;
    if (!activeLink) {
      return {
        ok: false,
        status: 404,
        code: "link_unavailable",
        error: "This share link is no longer available.",
      };
    }

    const [copy] = await tx<{ id: string }[]>`
      select id
      from reviewer_copies
      where share_link_id = ${shareLinkId}
        and reviewer_id = ${reviewerId}
      for share
    `;
    if (!copy) {
      return {
        ok: false,
        status: 404,
        code: "comment_not_found",
        error: "Comment not found.",
      };
    }

    const [existing] = await tx<FeedbackRow[]>`
      select id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where id = ${commentId}
        and reviewer_copy_id = ${copy.id}
        and author_id = ${reviewerId}
        and status <> 'deleted'
      for update
    `;
    if (!existing) {
      return {
        ok: false,
        status: 404,
        code: "comment_not_found",
        error: "Comment not found.",
      };
    }

    const currentMessages = Array.isArray(existing.messages)
      ? existing.messages
      : [];
    let found = false;
    const now = new Date().toISOString();
    const nextMessages = currentMessages.map((m) => {
      if (m.id === messageId && m.authorType === "reviewer") {
        found = true;
        return { ...m, content: trimmed, editedAt: now };
      }
      return m;
    });

    if (!found) {
      return {
        ok: false,
        status: 404,
        code: "comment_not_found",
        error: "Message not found.",
      };
    }

    const [updated] = await tx<FeedbackRow[]>`
      update feedback_comments
      set messages = ${tx.json(nextMessages as never)}, updated_at = now()
      where id = ${commentId}
      returning id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    `;

    return {
      ok: true,
      comment: toPublicFeedbackComment(toFeedbackComment(updated)),
    };
  });
}

/**
 * Deletes the reviewer's own thread ONLY when no owner reply exists, verified
 * atomically under `share_links` (FOR SHARE) -> `reviewer_copies` (FOR SHARE) ->
 * `feedback_comments` (FOR UPDATE). The reviewer's copy stays locked.
 */
export async function deleteReviewerComment({
  shareLinkId,
  commentId,
  reviewerId,
}: {
  shareLinkId: string;
  commentId: string;
  reviewerId: string;
}): Promise<
  | { ok: true }
  | { ok: false; status: 404 | 409; code: ReviewerMutationErrorCode; error: string }
> {
  return getSql().begin(async (tx) => {
    const [activeLink] = await tx<{ id: string }[]>`
      select sl.id
      from share_links sl
      join documents d on d.id = sl.document_id
      where sl.id = ${shareLinkId}
        and sl.revoked_at is null
        and d.deleted_at is null
      for share of sl
    `;
    if (!activeLink) {
      return {
        ok: false,
        status: 404,
        code: "link_unavailable",
        error: "This share link is no longer available.",
      };
    }

    const [copy] = await tx<{ id: string }[]>`
      select id
      from reviewer_copies
      where share_link_id = ${shareLinkId}
        and reviewer_id = ${reviewerId}
      for share
    `;
    if (!copy) {
      return {
        ok: false,
        status: 404,
        code: "comment_not_found",
        error: "Comment not found.",
      };
    }

    const [existing] = await tx<FeedbackRow[]>`
      select id, share_link_id, reviewer_copy_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where id = ${commentId}
        and reviewer_copy_id = ${copy.id}
        and author_id = ${reviewerId}
        and status <> 'deleted'
      for update
    `;
    if (!existing) {
      return {
        ok: false,
        status: 404,
        code: "comment_not_found",
        error: "Comment not found.",
      };
    }

    const messages = Array.isArray(existing.messages) ? existing.messages : [];
    if (messages.some((m) => m.authorType === "owner")) {
      return {
        ok: false,
        status: 409,
        code: "owner_replied",
        error: "Cannot delete a comment after the author has replied.",
      };
    }

    await tx`delete from feedback_comments where id = ${commentId}`;
    return { ok: true };
  });
}
