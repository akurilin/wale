import { randomBytes } from "node:crypto";
import {
  buildShareToken,
  FEEDBACK_COMMENT_ID_RE,
  generateShareLinkId,
  generateShareLinkSalt,
  getAppUrl,
  parseShareToken,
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
  type FeedbackAnchor,
  type FeedbackAnchorSegmentInput,
  type FeedbackComment,
  type FeedbackMessage,
  type FeedbackParticipant,
  type FeedbackStatus,
  formatAnchorQuote,
  MAX_COMMENTS_PER_LINK,
  MAX_COMMENTS_PER_REVIEWER,
  MAX_LINK_LABEL_LENGTH,
  MAX_MESSAGE_LENGTH,
  MAX_MESSAGES_PER_THREAD,
  MAX_REVIEWER_NAME_LENGTH,
  type PublicFeedbackComment,
  type ShareLinkSnapshot,
  type ShareLinkSummary,
} from "./types";

type ShareLinkRow = {
  id: string;
  document_id: string;
  token_salt: string;
  label: string;
  snapshot_title: string | null;
  snapshot_doc: unknown;
  source_rev: string | null;
  locked_at: Date | string | null;
  revoked_at: Date | string | null;
  created_at: Date | string;
};

type ShareLinkSummaryRow = Omit<ShareLinkRow, "snapshot_doc"> & {
  open_count: string | number;
  resolved_count: string | number;
  participant_count: string | number;
};

type FeedbackRow = {
  id: string;
  share_link_id: string;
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

export function isValidShareLinkId(id: string): boolean {
  return SHARE_LINK_ID_RE.test(id);
}

export function isValidFeedbackCommentId(id: string): boolean {
  return FEEDBACK_COMMENT_ID_RE.test(id);
}

/** Strips ASCII control characters and normalizes whitespace in display names. */
export function sanitizeReviewerName(raw: string): string {
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_REVIEWER_NAME_LENGTH);
}

export function sanitizeLinkLabel(raw?: string): string {
  if (!raw) return "";
  return raw
    .replace(/[\u0000-\u001F\u007F]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, MAX_LINK_LABEL_LENGTH);
}

function toIso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

function toIsoNullable(value: Date | string | null): string | null {
  if (!value) return null;
  return toIso(value);
}

function buildShareUrl(linkId: string, salt: string): string {
  const token = buildShareToken(linkId, salt);
  return `${getAppUrl()}/s/${token}`;
}

function toShareLinkSummary(row: ShareLinkSummaryRow): ShareLinkSummary {
  return {
    id: row.id,
    documentId: row.document_id,
    label: row.label,
    shareUrl: buildShareUrl(row.id, row.token_salt),
    snapshotTitle: row.snapshot_title,
    sourceRev: row.source_rev,
    lockedAt: toIsoNullable(row.locked_at),
    revokedAt: toIsoNullable(row.revoked_at),
    createdAt: toIso(row.created_at),
    openCount: Number(row.open_count ?? 0),
    resolvedCount: Number(row.resolved_count ?? 0),
    participantCount: Number(row.participant_count ?? 0),
  };
}

function toShareLinkSnapshot(row: ShareLinkRow): ShareLinkSnapshot | null {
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
    label: row.label,
    snapshotTitle: row.snapshot_title,
    snapshotDoc: normalizeDocument(row.snapshot_doc),
    sourceRev: row.source_rev,
    lockedAt: toIso(row.locked_at),
    revokedAt: toIsoNullable(row.revoked_at),
    createdAt: toIso(row.created_at),
  };
}

function toFeedbackComment(row: FeedbackRow): FeedbackComment {
  const anchor: FeedbackAnchor = row.anchor ?? {
    segments: [],
    prefix: "",
    suffix: "",
  };
  return {
    id: row.id,
    shareLinkId: row.share_link_id,
    documentId: row.document_id,
    status: row.status,
    authorId: row.author_id,
    authorName: row.author_name,
    anchor,
    quotedText: formatAnchorQuote(anchor),
    messages: Array.isArray(row.messages) ? row.messages : [],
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
        m.authorType === "owner" ? OWNER_DISPLAY_NAME : m.authorName,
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

// =============================================================================
// Owner Operations (authenticated)
// =============================================================================

/**
 * Creates a live review link for a document without locking a snapshot yet.
 * Reviewers see the latest saved document until the first comment locks the
 * sanitized snapshot atomically in place.
 */
export async function createShareLink({
  docId,
  label,
}: {
  docId: string;
  label?: string;
}): Promise<ShareLinkSummary> {
  const sql = getSql();
  const id = generateShareLinkId();
  const salt = generateShareLinkSalt();
  const cleanLabel = sanitizeLinkLabel(label);

  const [row] = await sql<Omit<ShareLinkRow, "snapshot_doc">[]>`
    insert into share_links (
      id,
      document_id,
      token_salt,
      label
    )
    select
      ${id},
      d.id,
      ${salt},
      ${cleanLabel}
    from documents d
    where d.id = ${docId}
      and d.deleted_at is null
    returning id, document_id, token_salt, label, snapshot_title, source_rev, locked_at, revoked_at, created_at
  `;

  if (!row) {
    throw new DocumentNotFoundError(docId);
  }

  return toShareLinkSummary({
    ...row,
    open_count: 0,
    resolved_count: 0,
    participant_count: 0,
  });
}

/** Lists all share links for a document (newest first) with comment/reviewer counts. */
export async function listShareLinks(docId: string): Promise<ShareLinkSummary[]> {
  if (!(await documentExists(docId))) {
    throw new DocumentNotFoundError(docId);
  }

  const sql = getSql();
  const rows = await sql<ShareLinkSummaryRow[]>`
    select
      sl.id,
      sl.document_id,
      sl.token_salt,
      sl.label,
      sl.snapshot_title,
      sl.source_rev,
      sl.locked_at,
      sl.revoked_at,
      sl.created_at,
      count(fc.id) filter (where fc.status = 'open') as open_count,
      count(fc.id) filter (where fc.status = 'resolved') as resolved_count,
      count(distinct fc.author_id) filter (where fc.status <> 'deleted') as participant_count
    from share_links sl
    left join feedback_comments fc on fc.share_link_id = sl.id
    where sl.document_id = ${docId}
    group by sl.id
    order by sl.created_at desc, sl.id desc
  `;

  return rows.map(toShareLinkSummary);
}

/** Renames a share link's private label and/or permanently revokes it. */
export async function updateShareLink(
  linkId: string,
  updates: { label?: string; revoke?: boolean },
): Promise<ShareLinkSummary | null> {
  const sql = getSql();

  const cleanLabel =
    updates.label !== undefined ? sanitizeLinkLabel(updates.label) : null;
  const shouldRevoke = updates.revoke === true;

  const [updated] = await sql<{ id: string; document_id: string }[]>`
    update share_links sl
    set
      label = case when ${cleanLabel !== null} then ${cleanLabel ?? ""} else sl.label end,
      revoked_at = case when ${shouldRevoke} then coalesce(sl.revoked_at, now()) else sl.revoked_at end
    from documents d
    where sl.id = ${linkId}
      and d.id = sl.document_id
      and d.deleted_at is null
    returning sl.id, sl.document_id
  `;
  if (!updated) return null;

  const links = await listShareLinks(updated.document_id);
  return links.find((l) => l.id === linkId) ?? null;
}

/**
 * Permanently deletes a share link and cascades deletion of its frozen snapshot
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

/** Fast count of open external feedback threads on a document (for top-bar badge). */
export async function countOpenFeedbackForDocument(docId: string): Promise<number> {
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
 * all share links, all participating reviewers, non-deleted feedback threads,
 * and the selected frozen snapshot document.
 */
export async function readDocumentFeedbackPayload(
  docId: string,
  options: { selectedLinkId?: string | null } = {},
): Promise<DocumentFeedbackPayload | null> {
  const sql = getSql();

  const [docRow] = await sql<{ id: string; title: string }[]>`
    select id, title from documents
    where id = ${docId} and deleted_at is null
    limit 1
  `;
  if (!docRow) return null;

  const [links, commentRows] = await Promise.all([
    listShareLinks(docId),
    sql<FeedbackRow[]>`
      select id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where document_id = ${docId} and status <> 'deleted'
      order by created_at asc, id asc
    `,
  ]);

  const comments = commentRows.map(toFeedbackComment);

  // Aggregate unique participants by authorId, keeping their most recent name.
  const participantMap = new Map<string, FeedbackParticipant>();
  for (const comment of comments) {
    const existing = participantMap.get(comment.authorId);
    const isOpen = comment.status === "open";
    if (!existing) {
      participantMap.set(comment.authorId, {
        authorId: comment.authorId,
        authorName: comment.authorName,
        openCount: isOpen ? 1 : 0,
        resolvedCount: isOpen ? 0 : 1,
        latestAt: comment.updatedAt,
      });
    } else {
      if (isOpen) existing.openCount += 1;
      else existing.resolvedCount += 1;
      if (comment.updatedAt >= existing.latestAt) {
        existing.latestAt = comment.updatedAt;
        existing.authorName = comment.authorName;
      }
    }
  }

  const participants = Array.from(participantMap.values()).sort((a, b) =>
    b.latestAt.localeCompare(a.latestAt),
  );

  // Pick the requested link, or default to the newest link with open feedback,
  // then the newest locked link, falling back to the newest link overall.
  let targetLinkId: string | null = null;
  if (options.selectedLinkId === null) {
    targetLinkId = null;
  } else if (
    options.selectedLinkId &&
    links.some((l) => l.id === options.selectedLinkId)
  ) {
    targetLinkId = options.selectedLinkId;
  } else if (links.length > 0) {
    targetLinkId =
      links.find((l) => l.openCount > 0)?.id ??
      links.find((l) => l.lockedAt !== null)?.id ??
      links[0].id;
  }

  let selectedSnapshot: ShareLinkSnapshot | null = null;
  if (targetLinkId) {
    const [snapRow] = await sql<ShareLinkRow[]>`
      select id, document_id, token_salt, label, snapshot_title, snapshot_doc, source_rev, locked_at, revoked_at, created_at
      from share_links
      where id = ${targetLinkId}
        and document_id = ${docId}
        and locked_at is not null
      limit 1
    `;
    if (snapRow) {
      selectedSnapshot = toShareLinkSnapshot(snapRow);
    }
  }

  return {
    documentId: docRow.id,
    documentTitle: docRow.title,
    links,
    participants,
    comments,
    selectedSnapshot,
  };
}

/** Lists non-deleted feedback comments for the owner's read-only AI assistant tool. */
export async function listFeedbackForAssistant(
  docId: string,
  {
    includeResolved = false,
    reviewerName,
    shareLinkId,
  }: {
    includeResolved?: boolean;
    reviewerName?: string;
    shareLinkId?: string;
  } = {},
): Promise<{
  links: Array<{ id: string; label: string; createdAt: string; revoked: boolean }>;
  truncated: boolean;
  feedback: Array<{
    id: string;
    shareLinkId: string;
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
  const linkFilter = shareLinkId?.trim() || null;

  const [linkRows, commentRows] = await Promise.all([
    sql<{ id: string; label: string; created_at: Date | string; revoked_at: Date | string | null }[]>`
      select id, label, created_at, revoked_at
      from share_links
      where document_id = ${docId}
      order by created_at desc
    `,
    sql<FeedbackRow[]>`
      select id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where document_id = ${docId}
        and (${includeResolved} and status <> 'deleted' or not ${includeResolved} and status = 'open')
        and (${linkFilter === null} or share_link_id = ${linkFilter ?? ""})
        and (${normalizedName === null} or lower(author_name) = ${normalizedName ?? ""})
      order by created_at desc, id desc
      limit ${LIMIT + 1}
    `,
  ]);

  const truncated = commentRows.length > LIMIT;
  const bounded = truncated ? commentRows.slice(0, LIMIT) : commentRows;

  return {
    links: linkRows.map((l) => ({
      id: l.id,
      label: l.label,
      createdAt: toIso(l.created_at),
      revoked: l.revoked_at !== null,
    })),
    truncated,
    feedback: bounded.map(toFeedbackComment).map((c) => ({
      id: c.id,
      shareLinkId: c.shareLinkId,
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
    const [existing] = await tx<(FeedbackRow & { revoked_at: Date | string | null })[]>`
      select fc.id, fc.share_link_id, fc.document_id, fc.status, fc.author_id, fc.author_name, fc.anchor, fc.messages, fc.created_at, fc.updated_at, sl.revoked_at
      from feedback_comments fc
      join share_links sl on sl.id = fc.share_link_id
      join documents d on d.id = fc.document_id
      where fc.id = ${commentId}
        and fc.status <> 'deleted'
        and d.deleted_at is null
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
      returning id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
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
      select fc.id, fc.share_link_id, fc.document_id, fc.status, fc.author_id, fc.author_name, fc.anchor, fc.messages, fc.created_at, fc.updated_at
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
      returning id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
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
    returning fc.id, fc.share_link_id, fc.document_id, fc.status, fc.author_id, fc.author_name, fc.anchor, fc.messages, fc.created_at, fc.updated_at
  `;

  return updated ? toFeedbackComment(updated) : null;
}

/** Permanently deletes a feedback thread as the owner. */
export async function deleteFeedbackCommentAsOwner(commentId: string): Promise<boolean> {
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
// Public Reviewer Operations (strictly token-verified + author_id-isolated)
// =============================================================================

export type ResolvedActiveShareLinkMeta = {
  id: string;
  documentId: string;
  snapshotTitle: string | null;
  sourceRev: string | null;
  lockedAt: string | null;
  createdAt: string;
};

export type ResolvedActiveShareLink = {
  id: string;
  documentId: string;
  title: string;
  doc: PlateValue;
  revision: string;
  lockedAt: string | null;
  createdAt: string;
};

/**
 * Lightweight token verification that does NOT load or normalize document JSONB
 * — used by 15s polling and thread mutations to avoid repeated heavy reads.
 */
export async function resolveActiveShareLinkMetaByToken(
  token: string,
): Promise<ResolvedActiveShareLinkMeta | null> {
  const parsed = parseShareToken(token);
  if (!parsed) return null;

  const sql = getSql();
  const [row] = await sql<
    Pick<
      ShareLinkRow,
      | "id"
      | "document_id"
      | "token_salt"
      | "snapshot_title"
      | "source_rev"
      | "locked_at"
      | "created_at"
    >[]
  >`
    select
      sl.id,
      sl.document_id,
      sl.token_salt,
      sl.snapshot_title,
      sl.source_rev,
      sl.locked_at,
      sl.created_at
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
    snapshotTitle: row.snapshot_title,
    sourceRev: row.source_rev,
    lockedAt: toIsoNullable(row.locked_at),
    createdAt: toIso(row.created_at),
  };
}

/**
 * Returns the reviewer-visible effective revision & lock timestamp for polling.
 * Locked links are metadata-only (zero extra queries); unlocked links sanitize
 * the live document so private owner comment marks never trigger false drift.
 */
export async function getEffectiveShareLinkState(
  link: ResolvedActiveShareLinkMeta,
): Promise<{ revision: string; lockedAt: string | null } | null> {
  if (link.lockedAt !== null && link.sourceRev !== null) {
    return { revision: link.sourceRev, lockedAt: link.lockedAt };
  }

  const sql = getSql();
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
    revision: getShareSnapshotRevision(liveDoc.title, sanitizedDoc),
    lockedAt: null,
  };
}

/**
 * Resolves a public share capability token to its effective reviewer view:
 * the locked snapshot if `locked_at` is set, or a fresh sanitized copy of the
 * live document if unlocked. Returns `null` if malformed, MAC invalid, revoked,
 * or parent document deleted.
 */
export async function resolveActiveShareLinkByToken(
  token: string,
): Promise<ResolvedActiveShareLink | null> {
  const parsed = parseShareToken(token);
  if (!parsed) return null;

  const sql = getSql();
  const [row] = await sql<
    (ShareLinkRow & { live_title: string; live_doc: unknown })[]
  >`
    select
      sl.id,
      sl.document_id,
      sl.token_salt,
      sl.label,
      sl.snapshot_title,
      sl.snapshot_doc,
      sl.source_rev,
      sl.locked_at,
      sl.revoked_at,
      sl.created_at,
      d.title as live_title,
      case when sl.locked_at is null then d.doc else null end as live_doc
    from share_links sl
    join documents d on d.id = sl.document_id
    where sl.id = ${parsed.linkId}
      and sl.revoked_at is null
      and d.deleted_at is null
    limit 1
  `;

  if (!row) return null;
  if (!verifyShareToken(token, row.token_salt)) return null;

  if (
    row.locked_at !== null &&
    row.snapshot_title !== null &&
    row.snapshot_doc !== null &&
    row.source_rev !== null
  ) {
    return {
      id: row.id,
      documentId: row.document_id,
      title: row.snapshot_title,
      doc: normalizeDocument(row.snapshot_doc),
      revision: row.source_rev,
      lockedAt: toIso(row.locked_at),
      createdAt: toIso(row.created_at),
    };
  }

  const sanitizedDoc = buildSanitizedSnapshotDoc(row.live_doc);
  return {
    id: row.id,
    documentId: row.document_id,
    title: row.live_title,
    doc: sanitizedDoc,
    revision: getShareSnapshotRevision(row.live_title, sanitizedDoc),
    lockedAt: null,
    createdAt: toIso(row.created_at),
  };
}

/** Updates a reviewer's display name on their existing threads for this link. */
export async function updateReviewerDisplayNameOnLink(
  shareLinkId: string,
  reviewerId: string,
  newName: string,
): Promise<void> {
  const cleanName = sanitizeReviewerName(newName);
  if (!cleanName) return;
  const sql = getSql();
  await sql`
    update feedback_comments
    set author_name = ${cleanName}
    where share_link_id = ${shareLinkId}
      and author_id = ${reviewerId}
      and status <> 'deleted'
  `;
}

/**
 * Lists ONLY the calling reviewer's own isolated threads on this share link
 * (open + resolved, excluding deleted). Never leaks any other reviewer's rows.
 */
export async function listReviewerComments(
  shareLinkId: string,
  reviewerId: string,
): Promise<{
  open: PublicFeedbackComment[];
  resolved: PublicFeedbackComment[];
}> {
  const sql = getSql();
  const rows = await sql<FeedbackRow[]>`
    select id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    from feedback_comments
    where share_link_id = ${shareLinkId}
      and author_id = ${reviewerId}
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
      status: 400 | 404 | 409 | 429;
      code:
        | "validation_error"
        | "link_unavailable"
        | "revision_changed"
        | "rate_limited";
      error: string;
      currentRevision?: string;
      lockedAt?: string | null;
    };

/**
 * Creates a new reviewer-isolated feedback thread on an active share link.
 * Inside a single `FOR UPDATE OF sl` transaction, verifies `expectedRevision`
 * against the effective document (both before and after lock), validates anchor
 * bounds and comment caps, and atomically locks an unlocked link on the first
 * valid comment.
 */
export async function createReviewerComment({
  shareLinkId,
  reviewerId,
  reviewerName,
  segments,
  message,
  expectedRevision,
}: {
  shareLinkId: string;
  reviewerId: string;
  reviewerName: string;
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

  const cleanName = sanitizeReviewerName(reviewerName);
  if (!cleanName) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Display name is required.",
    };
  }

  return getSql().begin(async (tx) => {
    // Re-check link is still active & lock link row to serialize locking,
    // revision checks, cap enforcement, and concurrent revocation.
    const [activeLink] = await tx<
      Pick<
        ShareLinkRow,
        | "id"
        | "document_id"
        | "snapshot_title"
        | "snapshot_doc"
        | "source_rev"
        | "locked_at"
      >[]
    >`
      select
        sl.id,
        sl.document_id,
        sl.snapshot_title,
        sl.snapshot_doc,
        sl.source_rev,
        sl.locked_at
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

    const isAlreadyLocked =
      activeLink.locked_at !== null &&
      activeLink.snapshot_title !== null &&
      activeLink.snapshot_doc !== null &&
      activeLink.source_rev !== null;

    let effectiveTitle: string;
    let effectiveDoc: PlateValue;
    let effectiveRevision: string;
    let effectiveLockedAt: string | null;

    if (isAlreadyLocked) {
      effectiveTitle = activeLink.snapshot_title!;
      effectiveDoc = normalizeDocument(activeLink.snapshot_doc);
      effectiveRevision = activeLink.source_rev!;
      effectiveLockedAt = toIso(activeLink.locked_at!);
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

    // Check revision BOTH before and after lock so a stale second reviewer can
    // never silently anchor to edited prose.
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

    const [counts] = await tx<{
      total_count: string | number;
      reviewer_count: string | number;
    }[]>`
      select
        count(*) filter (where status <> 'deleted') as total_count,
        count(*) filter (where status <> 'deleted' and author_id = ${reviewerId}) as reviewer_count
      from feedback_comments
      where share_link_id = ${activeLink.id}
    `;

    if (Number(counts?.reviewer_count ?? 0) >= MAX_COMMENTS_PER_REVIEWER) {
      return {
        ok: false,
        status: 429,
        code: "rate_limited",
        error: `You have reached the limit of ${MAX_COMMENTS_PER_REVIEWER} comments on this snapshot.`,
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
        update share_links
        set
          snapshot_title = ${effectiveTitle},
          snapshot_doc = ${tx.json(effectiveDoc as never)},
          source_rev = ${effectiveRevision},
          locked_at = now()
        where id = ${activeLink.id}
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
        authorName: cleanName,
        content: trimmed,
        createdAt: now,
      },
    ];

    const [inserted] = await tx<FeedbackRow[]>`
      insert into feedback_comments (
        id,
        share_link_id,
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
        ${activeLink.document_id},
        'open',
        ${reviewerId},
        ${cleanName},
        ${tx.json(validated.anchor as never)},
        ${tx.json(messages as never)}
      )
      returning id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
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
 * `share_links` (FOR SHARE) -> `feedback_comments` (FOR UPDATE) locks.
 * Automatically reopens a resolved thread so the owner sees the follow-up.
 */
export async function replyToReviewerComment({
  shareLinkId,
  commentId,
  reviewerId,
  reviewerName,
  content,
}: {
  shareLinkId: string;
  commentId: string;
  reviewerId: string;
  reviewerName: string;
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
  const cleanName = sanitizeReviewerName(reviewerName);
  if (!cleanName) {
    return {
      ok: false,
      status: 400,
      code: "validation_error",
      error: "Display name is required.",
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

    const [existing] = await tx<FeedbackRow[]>`
      select id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where id = ${commentId}
        and share_link_id = ${shareLinkId}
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
        authorName: cleanName,
        content: trimmed,
        createdAt: new Date().toISOString(),
      },
    ];

    const [updated] = await tx<FeedbackRow[]>`
      update feedback_comments
      set status = 'open', messages = ${tx.json(nextMessages as never)}, author_name = ${cleanName}, updated_at = now()
      where id = ${commentId}
      returning id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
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

    const [existing] = await tx<FeedbackRow[]>`
      select id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where id = ${commentId}
        and share_link_id = ${shareLinkId}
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
      returning id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
    `;

    return {
      ok: true,
      comment: toPublicFeedbackComment(toFeedbackComment(updated)),
    };
  });
}

/**
 * Deletes the reviewer's own thread ONLY when no owner reply exists, verified
 * atomically under `share_links` (FOR SHARE) -> `feedback_comments` (FOR UPDATE).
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

    const [existing] = await tx<FeedbackRow[]>`
      select id, share_link_id, document_id, status, author_id, author_name, anchor, messages, created_at, updated_at
      from feedback_comments
      where id = ${commentId}
        and share_link_id = ${shareLinkId}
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
