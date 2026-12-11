import { createHash, randomBytes } from "crypto";
import type { TransactionSql } from "postgres";
import {
  createEmptyChatSessions,
  getActiveChatSession,
  normalizePersistedChatSessions,
  serializeChatSessionsForDb,
  type PersistedChatSession,
  type PersistedChatSessions,
} from "@/lib/assistant/chat-session";
import { getSql } from "@/lib/db/client";
import { canonicalJsonString } from "./canonical-json";
import { hugoProjection } from "./hugo-meta";
import type { HugoMeta } from "./hugo-meta-schema";
import type { HugoLayout } from "./hugo-front-matter";
import { type DocumentMeta } from "./envelope";
import { DocumentNotFoundError } from "./errors";
import {
  createEmptyDocument,
  getNodeText,
  isImageBlock,
  normalizeDocument,
  type PlateValue,
} from "./plate-doc";

/** Safe URL-friendly document IDs (generated as 12-char base64url strings). */
const VALID_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

/** Minimum gap between periodic autosave snapshots for the same document. */
const REVISION_INTERVAL_MS = 10 * 60 * 1000;
/** Minimum previous length before a sharp drop triggers an immediate snapshot. */
const SHRINK_MIN_CHARS = 40;
/** Any single save dropping below this fraction of previous length is snapshotted. */
const SHRINK_RATIO = 0.7;

export type RevisionReason =
  | "autosave"
  | "shrink"
  | "external"
  | "assistant"
  | "restore"
  | "conflict";

export type DocumentRevisionSummary = {
  id: number;
  documentId: string;
  title: string;
  reason: RevisionReason;
  charCount: number;
  createdAt: string;
  preview: string;
};

export type DocumentRevision = DocumentRevisionSummary & {
  doc: PlateValue;
};

export type DocumentSummary = {
  id: string;
  title: string;
};

export type ListedDocument = DocumentSummary & {
  modifiedAt: string;
  createdAt: string;
  publicationDate: string | null;
  hugoSlug: string | null;
};

export type AssistantListedArticle = {
  id: string;
  title: string;
  hugoSlug: string | null;
  modifiedAt: string;
  createdAt: string;
  deletedAt: string | null;
};

type DocumentRow = {
  id: string;
  title: string;
  doc: unknown;
  meta: DocumentMeta;
  messages: unknown;
};

type RevisionRow = {
  id: string | number;
  document_id: string;
  title: string;
  doc: unknown;
  reason: string;
  char_count: number;
  created_at: Date | string;
};

/** Generates a short, URL-safe random document ID (e.g. `k8xP2m9qZ1vR`). */
export function generateDocumentId(): string {
  return randomBytes(9).toString("base64url");
}

/** Returns true when `id` is a safe, well-formed document identifier. */
export function isValidDocumentId(id: string): boolean {
  return VALID_ID_RE.test(id);
}

function normalizeTitle(title?: string): string {
  const trimmed = title?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "Untitled";
}

function serializeDoc(doc: unknown): string {
  return JSON.stringify(doc, null, 2);
}

function toIsoString(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/**
 * Optimistic concurrency token: SHA-256 of the key-sorted JSON value so
 * Postgres `jsonb` key reordering never causes false conflicts.
 */
export function getDocumentRevision(doc: PlateValue): string {
  return createHash("sha256").update(canonicalJsonString(doc)).digest("hex");
}

function normalizeRevisionReason(reason: string): RevisionReason {
  if (
    reason === "autosave" ||
    reason === "shrink" ||
    reason === "external" ||
    reason === "assistant" ||
    reason === "restore" ||
    reason === "conflict"
  ) {
    return reason;
  }
  return "autosave";
}

function countImageBlocks(doc: PlateValue): number {
  let count = 0;
  for (const block of doc) {
    if (isImageBlock(block)) count += 1;
  }
  return count;
}

function hasRemovedOrReplacedImage(
  previousDoc: PlateValue,
  nextDoc: PlateValue,
): boolean {
  const nextCounts = new Map<string, number>();
  for (const block of nextDoc) {
    if (isImageBlock(block)) {
      nextCounts.set(block.assetId, (nextCounts.get(block.assetId) ?? 0) + 1);
    }
  }
  const prevCounts = new Map<string, number>();
  for (const block of previousDoc) {
    if (isImageBlock(block)) {
      prevCounts.set(block.assetId, (prevCounts.get(block.assetId) ?? 0) + 1);
    }
  }
  for (const [assetId, prevCount] of prevCounts) {
    if ((nextCounts.get(assetId) ?? 0) < prevCount) {
      return true;
    }
  }
  return false;
}

function buildPreview(doc: PlateValue): string {
  const collapsed = getNodeText(doc).replace(/\s+/g, " ").trim();
  if (collapsed.length === 0) {
    const imgCount = countImageBlocks(doc);
    if (imgCount > 0) {
      return imgCount === 1 ? "[1 image]" : `[${imgCount} images]`;
    }
    return "";
  }
  if (collapsed.length <= 140) return collapsed;
  return `${collapsed.slice(0, 140).trimEnd()}…`;
}

function toRevisionSummary(row: RevisionRow): DocumentRevisionSummary {
  const doc = normalizeDocument(row.doc);
  return {
    id: Number(row.id),
    documentId: row.document_id,
    title: row.title,
    reason: normalizeRevisionReason(row.reason),
    charCount: Number(row.char_count ?? 0),
    createdAt: toIsoString(row.created_at),
    preview: buildPreview(doc),
  };
}

/**
 * Captures `previousDoc` in `document_revisions` inside the active write
 * transaction when the content actually changed and any of these hold:
 * - it's an assistant edit or restore (always snapshot before mutating);
 * - the document shrank sharply (>= 40 chars dropping by > 30%);
 * - no revision exists yet (and previous text is non-empty) or the latest
 *   revision is older than 10 minutes.
 */
async function maybeRecordRevision(
  tx: DbTransaction,
  {
    documentId,
    title,
    previousDoc,
    nextDoc,
    reason,
  }: {
    documentId: string;
    title: string;
    previousDoc: PlateValue;
    nextDoc: PlateValue;
    reason: RevisionReason;
  },
): Promise<void> {
  const prevText = getNodeText(previousDoc);
  const nextText = getNodeText(nextDoc);
  const prevLen = prevText.length;
  const nextLen = nextText.length;

  const isSharpShrink =
    (prevLen >= SHRINK_MIN_CHARS && nextLen < prevLen * SHRINK_RATIO) ||
    hasRemovedOrReplacedImage(previousDoc, nextDoc);

  let shouldRecord =
    reason === "external" ||
    reason === "assistant" ||
    reason === "restore" ||
    reason === "conflict" ||
    isSharpShrink;
  let effectiveReason: RevisionReason =
    reason === "autosave" && isSharpShrink ? "shrink" : reason;

  if (!shouldRecord) {
    const [latest] = await tx<{ created_at: Date | string }[]>`
      select created_at from document_revisions
      where document_id = ${documentId}
      order by created_at desc, id desc
      limit 1
    `;

    if (!latest) {
      shouldRecord =
        prevText.trim().length > 0 || countImageBlocks(previousDoc) > 0;
    } else {
      const ageMs = Date.now() - new Date(latest.created_at).getTime();
      shouldRecord = ageMs >= REVISION_INTERVAL_MS;
    }
    effectiveReason = "autosave";
  }

  if (!shouldRecord) return;

  await tx`
    insert into document_revisions (document_id, title, doc, reason, char_count)
    values (
      ${documentId},
      ${title},
      ${tx.json(previousDoc as never)},
      ${effectiveReason},
      ${prevLen}
    )
  `;
}

/**
 * Snapshots a rejected client draft inside the active transaction so stale
 * writes (including `pagehide`/`keepalive` flushes) can never lose prose.
 * Skips inserting a duplicate when the latest revision already holds the same
 * conflict draft.
 */
async function recordConflictDraftRevision(
  tx: DbTransaction,
  {
    documentId,
    title,
    draftDoc,
  }: {
    documentId: string;
    title: string;
    draftDoc: PlateValue;
  },
): Promise<void> {
  const draftRevision = getDocumentRevision(draftDoc);
  const [latest] = await tx<{ doc: unknown; reason: string }[]>`
    select doc, reason from document_revisions
    where document_id = ${documentId}
    order by created_at desc, id desc
    limit 1
  `;

  if (
    latest &&
    latest.reason === "conflict" &&
    getDocumentRevision(normalizeDocument(latest.doc)) === draftRevision
  ) {
    return;
  }

  const charCount = getNodeText(draftDoc).length;
  await tx`
    insert into document_revisions (document_id, title, doc, reason, char_count)
    values (
      ${documentId},
      ${title},
      ${tx.json(draftDoc as never)},
      'conflict',
      ${charCount}
    )
  `;
}

async function loadColumn<K extends "doc" | "meta" | "messages">(
  column: K,
  id: string,
): Promise<DocumentRow[K]> {
  const sql = getSql();
  const [row] = await sql<Pick<DocumentRow, K>[]>`
    select ${sql(column)} from documents
    where id = ${id} and deleted_at is null
    limit 1
  `;
  if (!row) throw new DocumentNotFoundError(id);
  return row[column];
}

/** Creates a new document with a random ID and freeform title. */
export async function createDocument({
  id = generateDocumentId(),
  title,
  content,
}: {
  id?: string;
  title?: string;
  content?: unknown;
} = {}): Promise<DocumentSummary> {
  const sql = getSql();
  const doc = content ? normalizeDocument(content) : createEmptyDocument();
  const cleanTitle = normalizeTitle(title);

  const [row] = await sql<DocumentSummary[]>`
    insert into documents (id, title, doc)
    values (${id}, ${cleanTitle}, ${sql.json(doc as never)})
    returning id, title
  `;
  return row;
}

/** Creates a new document and returns its normalized value, revision, and summary. */
export async function createDocumentWithRevision({
  id = generateDocumentId(),
  title,
  content,
}: {
  id?: string;
  title?: string;
  content?: unknown;
} = {}): Promise<{
  id: string;
  title: string;
  doc: PlateValue;
  revision: string;
}> {
  const sql = getSql();
  const doc = content ? normalizeDocument(content) : createEmptyDocument();
  const cleanTitle = normalizeTitle(title);

  const [row] = await sql<DocumentSummary[]>`
    insert into documents (id, title, doc)
    values (${id}, ${cleanTitle}, ${sql.json(doc as never)})
    returning id, title
  `;
  return {
    id: row.id,
    title: row.title,
    doc,
    revision: getDocumentRevision(doc),
  };
}

/** Checks whether a document exists. */
export async function documentExists(id: string): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    select 1 from documents
    where id = ${id} and deleted_at is null
  `;
  return rows.length > 0;
}

/** Loads a document's ID, title, Plate value, metadata, and persisted chat session in one query. */
export async function readDocumentRecord(id: string): Promise<{
  id: string;
  title: string;
  value: PlateValue;
  revision: string;
  meta: DocumentMeta;
  hugo: HugoMeta;
  chatSession: PersistedChatSession;
  chatSessions: PersistedChatSessions;
} | null> {
  const sql = getSql();
  const [row] = await sql<
    (Pick<DocumentRow, "id" | "title" | "doc" | "meta" | "messages"> & { hugo: HugoMeta })[]
  >`
    select id, title, doc, meta, messages, ${hugoProjection()} as hugo from documents
    where id = ${id} and deleted_at is null
    limit 1
  `;
  if (!row) return null;
  const value = normalizeDocument(row.doc);
  const chatSessions = normalizePersistedChatSessions(row.messages);
  return {
    id: row.id,
    title: row.title,
    value,
    revision: getDocumentRevision(value),
    meta: row.meta,
    hugo: row.hugo,
    chatSession: getActiveChatSession(chatSessions),
    chatSessions,
  };
}

/** Returns a document's normalized Plate value. */
export async function readDocumentValue(id: string): Promise<PlateValue> {
  const doc = await loadColumn("doc", id);
  return normalizeDocument(doc);
}

/**
 * Loads a document's title, normalized Plate value, and optional soft-delete
 * timestamp. Set `includeDeleted: true` for explicit read-only inspection of
 * soft-deleted articles.
 */
export async function readDocumentTitleAndValue(
  id: string,
  options: { includeDeleted?: boolean } = {},
): Promise<{
  id: string;
  title: string;
  doc: PlateValue;
  deletedAt: string | null;
}> {
  const sql = getSql();
  const [row] = options.includeDeleted
    ? await sql<
        { id: string; title: string; doc: unknown; deleted_at: Date | string | null }[]
      >`
        select id, title, doc, deleted_at from documents
        where id = ${id}
        limit 1
      `
    : await sql<
        { id: string; title: string; doc: unknown; deleted_at: Date | string | null }[]
      >`
        select id, title, doc, deleted_at from documents
        where id = ${id} and deleted_at is null
        limit 1
      `;
  if (!row) throw new DocumentNotFoundError(id);
  return {
    id: row.id,
    title: row.title,
    doc: normalizeDocument(row.doc),
    deletedAt: row.deleted_at ? toIsoString(row.deleted_at) : null,
  };
}

/** Returns a document's Plate JSON as a pretty-printed string. */
export async function readDocument(id: string): Promise<string> {
  return serializeDoc(await readDocumentValue(id));
}

/** Returns a document's metadata (token usage, selected model). */
export async function readDocumentMeta(id: string): Promise<DocumentMeta> {
  return loadColumn("meta", id);
}

/** Append to History only. A snapshot must never update the live article. */
export async function archiveConflictDraft(
  id: string,
  draft: unknown,
) {
  await withLockedDocument(id, {}, async ({ title, tx }) => {
    await recordConflictDraftRevision(tx, {
      documentId: id,
      title,
      draftDoc: normalizeDocument(draft),
    });
    return { result: undefined };
  });
}

export type WriteDocumentResult =
  | { ok: true; revision: string }
  | {
      ok: false;
      conflict: true;
      currentDoc: PlateValue;
      currentRevision: string;
    };

/**
 * Replaces a document's Plate content, leaving title, meta, and messages alone.
 * When `expectedRevision` is supplied and does not match the locked row's
 * current revision (and the incoming content actually differs), snapshots the
 * rejected draft as a `conflict` revision and returns `{ ok: false, conflict: true }`
 * instead of overwriting newer edits.
 */
export async function writeDocument(
  id: string,
  content: unknown,
  options: {
    revisionReason?: RevisionReason;
    expectedRevision?: string;
    applyComments?: (tx: DbTransaction) => Promise<void>;
  } = {},
): Promise<WriteDocumentResult> {
  const normalized = normalizeDocument(content);
  const incomingRevision = getDocumentRevision(normalized);

  return withLockedDocument<WriteDocumentResult>(
    id,
    options,
    async ({ doc, title, tx }) => {
      const currentRevision = getDocumentRevision(doc);

      // Matching prose alone cannot prove that a thread action was committed.
      if (incomingRevision === currentRevision && !options.applyComments) {
        return {
          result: { ok: true, revision: currentRevision },
        };
      }

      if (
        options.expectedRevision !== undefined &&
        options.expectedRevision !== currentRevision
      ) {
        await recordConflictDraftRevision(tx, {
          documentId: id,
          title,
          draftDoc: normalized,
        });
        return {
          result: {
            ok: false,
            conflict: true,
            currentDoc: doc,
            currentRevision,
          },
        };
      }

      // Both writes roll back together if a thread mutation or snapshot fails.
      await options.applyComments?.(tx);
      return {
        nextDoc: normalized,
        result: { ok: true, revision: incomingRevision },
      };
    },
  );
}

export type DbTransaction = TransactionSql;

/**
 * Executes `fn` inside a Postgres transaction holding a `FOR UPDATE` row lock
 * on the document, serializing concurrent mutations (such as parallel assistant
 * `add_comment` or `edit_document` tool calls) so they never overwrite each
 * other. If `fn` returns `nextDoc`, the previous state is snapshotted into
 * `document_revisions` when warranted and the normalized value is persisted
 * inside the same transaction.
 */
export async function withLockedDocument<T>(
  id: string,
  options: { revisionReason?: RevisionReason },
  fn: (ctx: {
    doc: PlateValue;
    title: string;
    tx: DbTransaction;
  }) => Promise<{ nextDoc?: PlateValue; result: T }>,
): Promise<T> {
  const revisionReason = options.revisionReason ?? "autosave";
  return getSql().begin(async (tx) => {
    const [row] = await tx<Pick<DocumentRow, "title" | "doc">[]>`
      select title, doc from documents
      where id = ${id} and deleted_at is null
      for update
    `;
    if (!row) throw new DocumentNotFoundError(id);

    const doc = normalizeDocument(row.doc);
    const { nextDoc, result } = await fn({ doc, title: row.title, tx });

    if (nextDoc) {
      const normalized = normalizeDocument(nextDoc);
      // Re-saving the same content shouldn't change sidebar order.
      if (canonicalJsonString(doc) === canonicalJsonString(normalized)) return result;
      await maybeRecordRevision(tx, {
        documentId: id,
        title: row.title,
        previousDoc: doc,
        nextDoc: normalized,
        reason: revisionReason,
      });
      await tx`
        update documents
        set doc = ${tx.json(normalized as never)}, updated_at = now(),
            content_modified_at = now()
        where id = ${id} and deleted_at is null
      `;
    }

    return result;
  });
}

/**
 * Atomically locks multiple active documents in ascending ID order (`FOR UPDATE`)
 * so cross-document moves/copies can never deadlock with each other or with
 * single-document `withLockedDocument` calls. Records revisions and persists
 * every updated document inside the same transaction.
 */
export async function withLockedDocuments<T>(
  ids: readonly string[],
  options: { revisionReason?: RevisionReason },
  fn: (ctx: {
    docs: Map<string, { id: string; title: string; doc: PlateValue }>;
    tx: DbTransaction;
  }) => Promise<{ updates?: Map<string, PlateValue>; result: T }>,
): Promise<T> {
  const sortedIds = [...new Set(ids)].sort();
  if (sortedIds.length === 0) {
    throw new Error("withLockedDocuments requires at least one document ID.");
  }
  const revisionReason = options.revisionReason ?? "autosave";
  return getSql().begin(async (tx) => {
    const rows = await tx<Pick<DocumentRow, "id" | "title" | "doc">[]>`
      select id, title, doc from documents
      where id in ${tx(sortedIds)} and deleted_at is null
      order by id asc
      for update
    `;
    const docs = new Map<string, { id: string; title: string; doc: PlateValue }>();
    for (const row of rows) {
      docs.set(row.id, {
        id: row.id,
        title: row.title,
        doc: normalizeDocument(row.doc),
      });
    }
    for (const id of sortedIds) {
      if (!docs.has(id)) {
        throw new DocumentNotFoundError(id);
      }
    }

    const { updates, result } = await fn({ docs, tx });

    if (updates) {
      for (const id of sortedIds) {
        const nextDoc = updates.get(id);
        if (!nextDoc) continue;
        const entry = docs.get(id)!;
        const normalized = normalizeDocument(nextDoc);
        if (canonicalJsonString(entry.doc) === canonicalJsonString(normalized)) {
          continue;
        }
        await maybeRecordRevision(tx, {
          documentId: id,
          title: entry.title,
          previousDoc: entry.doc,
          nextDoc: normalized,
          reason: revisionReason,
        });
        await tx`
          update documents
          set doc = ${tx.json(normalized as never)}, updated_at = now(),
              content_modified_at = now()
          where id = ${id} and deleted_at is null
        `;
      }
    }

    return result;
  });
}

/**
 * Reads, mutates, and writes back a document's metadata inside a row-locked
 * transaction so concurrent usage increments never clobber each other.
 */
export async function updateDocumentMeta(
  id: string,
  updater: (meta: DocumentMeta) => void,
): Promise<void> {
  await getSql().begin(async (tx) => {
    const [row] = await tx<Pick<DocumentRow, "meta">[]>`
      select meta from documents
      where id = ${id} and deleted_at is null
      for update
    `;
    if (!row) throw new DocumentNotFoundError(id);

    const meta = row.meta;
    updater(meta);

    await tx`
      update documents
      set meta = ${tx.json(meta as never)}, updated_at = now()
      where id = ${id} and deleted_at is null
    `;
  });
}

/** Returns every active document's ID and title in creation order. */
export async function listDocuments(): Promise<ListedDocument[]> {
  const sql = getSql();
  const rows = await sql<(DocumentSummary & {
    modifiedAt: Date;
    createdAt: Date;
    publicationDate: string | null;
    hugoSlug: string | null;
  })[]>`
    select id, title, content_modified_at as "modifiedAt", created_at as "createdAt",
           hugo_date as "publicationDate",
           hugo_slug as "hugoSlug"
    from documents
    where deleted_at is null
    order by created_at asc, id asc
  `;
  return rows.map(row => ({
    ...row,
    modifiedAt: toIsoString(row.modifiedAt),
    createdAt: toIsoString(row.createdAt),
  }));
}

/** Updates a document's human-readable title without changing its ID. */
export async function renameDocument(
  id: string,
  newTitle: string,
): Promise<DocumentSummary> {
  const sql = getSql();
  const cleanTitle = normalizeTitle(newTitle);
  const [row] = await sql<DocumentSummary[]>`
    update documents
    set title = ${cleanTitle}, updated_at = now(), content_modified_at = now()
    where id = ${id} and deleted_at is null
    returning id, title
  `;
  if (!row) throw new DocumentNotFoundError(id);
  return row;
}

export type SearchableDocumentRecord = {
  id: string;
  title: string;
  doc: PlateValue;
  hugoSlug: string | null;
  modifiedAt: string;
  deletedAt: string | null;
};

/**
 * Loads normalized documents for assistant full-text search. When `documentIds`
 * is provided, restricts the query to those IDs; otherwise scans all active
 * articles (or all articles when `includeDeleted` is true).
 */
export async function loadDocumentsForSearch({
  documentIds,
  includeDeleted = false,
}: {
  documentIds?: readonly string[];
  includeDeleted?: boolean;
} = {}): Promise<SearchableDocumentRecord[]> {
  const sql = getSql();
  const uniqueIds = documentIds ? [...new Set(documentIds)] : undefined;
  if (uniqueIds && uniqueIds.length === 0) return [];

  type Row = {
    id: string;
    title: string;
    doc: unknown;
    hugoSlug: string | null;
    modifiedAt: Date | string;
    deletedAt: Date | string | null;
  };

  let rows: Row[];
  if (uniqueIds) {
    rows = includeDeleted
      ? await sql<Row[]>`
          select id, title, doc, hugo_slug as "hugoSlug",
                 content_modified_at as "modifiedAt",
                 deleted_at as "deletedAt"
          from documents
          where id in ${sql(uniqueIds)}
          order by content_modified_at desc, id asc
        `
      : await sql<Row[]>`
          select id, title, doc, hugo_slug as "hugoSlug",
                 content_modified_at as "modifiedAt",
                 deleted_at as "deletedAt"
          from documents
          where id in ${sql(uniqueIds)} and deleted_at is null
          order by content_modified_at desc, id asc
        `;
  } else {
    rows = includeDeleted
      ? await sql<Row[]>`
          select id, title, doc, hugo_slug as "hugoSlug",
                 content_modified_at as "modifiedAt",
                 deleted_at as "deletedAt"
          from documents
          order by deleted_at is not null asc, content_modified_at desc, id asc
        `
      : await sql<Row[]>`
          select id, title, doc, hugo_slug as "hugoSlug",
                 content_modified_at as "modifiedAt",
                 deleted_at as "deletedAt"
          from documents
          where deleted_at is null
          order by content_modified_at desc, id asc
        `;
  }

  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    doc: normalizeDocument(row.doc),
    hugoSlug: row.hugoSlug,
    modifiedAt: toIsoString(row.modifiedAt),
    deletedAt: row.deletedAt ? toIsoString(row.deletedAt) : null,
  }));
}

/**
 * Lists articles for the assistant ordered by most recent content edit.
 * Excludes soft-deleted articles by default unless `includeDeleted` is true.
 */
export async function listArticlesForAssistant({
  includeDeleted = false,
  deletedOnly = false,
  limit = 100,
}: {
  includeDeleted?: boolean;
  deletedOnly?: boolean;
  limit?: number;
} = {}): Promise<{
  articles: AssistantListedArticle[];
  truncated: boolean;
}> {
  const sql = getSql();
  const capped = Math.min(Math.max(limit, 1), 200);
  const fetchLimit = capped + 1;
  type Row = {
    id: string;
    title: string;
    hugoSlug: string | null;
    modifiedAt: Date | string;
    createdAt: Date | string;
    deletedAt: Date | string | null;
  };
  const rows = await sql<Row[]>`
    select id, title, hugo_slug as "hugoSlug", content_modified_at as "modifiedAt",
           created_at as "createdAt", deleted_at as "deletedAt"
    from documents
    where case when ${deletedOnly} then deleted_at is not null
               else ${includeDeleted} or deleted_at is null end
    order by deleted_at is not null asc, content_modified_at desc, id asc
    limit ${fetchLimit}
  `;
  const truncated = rows.length > capped;
  const articles = rows.slice(0, capped).map((row) => ({
    id: row.id,
    title: row.title,
    hugoSlug: row.hugoSlug,
    modifiedAt: toIsoString(row.modifiedAt),
    createdAt: toIsoString(row.createdAt),
    deletedAt: row.deletedAt ? toIsoString(row.deletedAt) : null,
  }));
  return { articles, truncated };
}

/**
 * Soft-deletes a document by setting `deleted_at`, keeping its content,
 * revisions, and comment rows intact for recovery. Throws DocumentNotFoundError
 * if missing or already deleted.
 */
export async function deleteDocument(id: string): Promise<void> {
  const sql = getSql();
  const rows = await sql`
    update documents
    set deleted_at = now(), updated_at = now()
    where id = ${id} and deleted_at is null
    returning 1
  `;
  if (rows.length === 0) throw new DocumentNotFoundError(id);
}

/**
 * Soft-deletes an active document and returns its title plus the number of
 * active share links that were disabled by the deletion.
 */
export async function deleteDocumentWithDetails(id: string): Promise<{
  id: string;
  title: string;
  disabledShareLinkCount: number;
}> {
  return getSql().begin(async (tx) => {
    const [row] = await tx<{ id: string; title: string }[]>`
      update documents
      set deleted_at = now(), updated_at = now()
      where id = ${id} and deleted_at is null
      returning id, title
    `;
    if (!row) throw new DocumentNotFoundError(id);
    const [shareCount] = await tx<{ count: string | number }[]>`
      select count(*) as count from share_links
      where document_id = ${id} and revoked_at is null
    `;
    return {
      id: row.id,
      title: row.title,
      disabledShareLinkCount: Number(shareCount?.count ?? 0),
    };
  });
}

/** Restore under the row lock so a retried restore reports no newly active links. */
export async function restoreDocumentWithDetails(id: string) {
  try {
    return await getSql().begin(async (tx) => {
      const [row] = await tx`
        select id, title, deleted_at, source_path from documents where id = ${id} for update
      `;
      if (!row) throw new DocumentNotFoundError(id);
      const article = { ok: true as const, documentId: id, title: row.title as string };
      if (row.deleted_at === null) {
        return { ...article, alreadyActive: true, reactivatedShareLinkCount: 0 };
      }
      await tx`update documents set deleted_at = null, updated_at = now() where id = ${id}`;
      const [links] = await tx`
        select count(*)::int as count from share_links where document_id = ${id} and revoked_at is null
      `;
      return { ...article, alreadyActive: false, reactivatedShareLinkCount: links.count as number };
    });
  } catch (error) {
    // The active-source index arbitrates concurrent imports. The transaction has rolled back.
    const pg = error as { code?: string; constraint_name?: string };
    if (pg.code === "23505" && pg.constraint_name === "active_document_source") {
      return { ok: false as const, documentId: id, conflict: "Another active article uses this Hugo source path." };
    }
    throw error;
  }
}

/** Returns all persisted AI chat sessions for a document. */
export async function readDocumentChatSessions(id: string): Promise<PersistedChatSessions> {
  const messages = await loadColumn("messages", id);
  return normalizePersistedChatSessions(messages);
}

/** Returns a document's active persisted AI chat session. */
export async function readDocumentChatSession(id: string): Promise<PersistedChatSession> {
  const sessions = await readDocumentChatSessions(id);
  return getActiveChatSession(sessions);
}

function collectSessionRootMessageIds(
  sessions: PersistedChatSessions,
): string[] {
  const roots = new Set<string>();
  for (const thread of sessions.sessions) {
    const knownIds = new Set(
      thread.session.messages.map((item) => item.message.id),
    );
    for (const item of thread.session.messages) {
      if (item.parentId === null || !knownIds.has(item.parentId)) {
        roots.add(item.message.id);
      }
    }
  }
  return Array.from(roots);
}

/**
 * Replaces a document's persisted AI chat sessions without touching content or
 * metadata, and prunes any orphaned sidebar `assistant_checkpoints` rows whose
 * opening message ID is no longer present in any saved session or branch.
 */
export async function writeDocumentChatSessions(
  id: string,
  sessions: PersistedChatSessions,
): Promise<void> {
  const payload = serializeChatSessionsForDb(sessions);
  const keptRootIds = collectSessionRootMessageIds(sessions);

  await getSql().begin(async (tx) => {
    const rows = await tx`
      update documents
      set messages = ${tx.json(payload as never)}, updated_at = now()
      where id = ${id} and deleted_at is null
      returning 1
    `;
    if (rows.length === 0) throw new DocumentNotFoundError(id);

    if (keptRootIds.length === 0) {
      await tx`
        delete from assistant_checkpoints
        where document_id = ${id}
          and conversation not like 'comment:%'
      `;
    } else {
      await tx`
        delete from assistant_checkpoints
        where document_id = ${id}
          and conversation not like 'comment:%'
          and conversation not in ${tx(keptRootIds)}
      `;
    }
  });
}

/** Replaces a document's persisted AI chat session (single-session legacy helper). */
export async function writeDocumentChatSession(
  id: string,
  session: PersistedChatSession,
): Promise<void> {
  await writeDocumentChatSessions(
    id,
    normalizePersistedChatSessions(session),
  );
}

/** Lists recent saved revisions for an active document (newest first). */
export async function listDocumentRevisions(
  id: string,
  options: { limit?: number } = {},
): Promise<DocumentRevisionSummary[]> {
  if (!(await documentExists(id))) {
    throw new DocumentNotFoundError(id);
  }
  const sql = getSql();
  const limit = Math.min(Math.max(options.limit ?? 50, 1), 200);
  const rows = await sql<RevisionRow[]>`
    select id, document_id, title, doc, reason, char_count, created_at
    from document_revisions
    where document_id = ${id}
    order by created_at desc, id desc
    limit ${limit}
  `;
  return rows.map(toRevisionSummary);
}

/** Reads a single saved revision (including its full Plate document). */
export async function readDocumentRevision(
  id: string,
  revisionId: number,
): Promise<DocumentRevision | null> {
  if (!(await documentExists(id))) {
    throw new DocumentNotFoundError(id);
  }
  const sql = getSql();
  const [row] = await sql<RevisionRow[]>`
    select id, document_id, title, doc, reason, char_count, created_at
    from document_revisions
    where document_id = ${id} and id = ${revisionId}
    limit 1
  `;
  if (!row) return null;
  return {
    ...toRevisionSummary(row),
    doc: normalizeDocument(row.doc),
  };
}

/**
 * Restores an earlier revision onto the live document. Snapshots the current
 * document with `reason = 'restore'` inside the same transaction so the restore
 * itself can always be undone.
 */
export async function restoreDocumentRevision(
  id: string,
  revisionId: number,
): Promise<PlateValue | null> {
  return withLockedDocument<PlateValue | null>(
    id,
    { revisionReason: "restore" },
    async ({ tx }) => {
      const [row] = await tx<Pick<RevisionRow, "doc">[]>`
        select doc from document_revisions
        where document_id = ${id} and id = ${revisionId}
        limit 1
      `;
      if (!row) {
        return { result: null };
      }
      const restored = normalizeDocument(row.doc);
      return {
        nextDoc: restored,
        result: restored,
      };
    },
  );
}

// Preserve the raw backup envelope for existing readers.
function backupMetadata() {
  const sql = getSql();
  return sql`meta || jsonb_build_object('hugo', ${hugoProjection()}) ||
    case when hugo_layout is null then '{}'::jsonb
         else jsonb_build_object('hugoLayout', hugo_layout) end`;
}

export type ExportableDocument = {
  id: string;
  title: string;
  doc: PlateValue;
  meta: DocumentMeta;
  messages: unknown;
  createdAt: string;
  updatedAt: string;
  comments: Array<{
    id: string;
    status: string;
    quotedText: string;
    messages: unknown;
    createdAt: string;
    updatedAt: string;
  }>;
};

/** Loads all active documents and their non-deleted comments for backup export. */
export async function listDocumentsForExport(): Promise<ExportableDocument[]> {
  const sql = getSql();

  const docRows = await sql<
    (DocumentRow & { created_at: Date | string; updated_at: Date | string })[]
  >`
    select id, title, doc, ${backupMetadata()} as meta, messages, created_at, updated_at
    from documents
    where deleted_at is null
    order by created_at asc, id asc
  `;

  if (docRows.length === 0) return [];

  const commentRows = await sql<
    {
      id: string;
      document_id: string;
      status: string;
      quoted_text: string;
      messages: unknown;
      created_at: Date | string;
      updated_at: Date | string;
    }[]
  >`
    select c.id, c.document_id, c.status, c.quoted_text, c.messages, c.created_at, c.updated_at
    from document_comments c
    join documents d on d.id = c.document_id
    where d.deleted_at is null
      and c.status <> 'deleted'
    order by c.created_at asc, c.id asc
  `;

  const commentsByDoc = new Map<string, ExportableDocument["comments"]>();
  for (const row of commentRows) {
    const list = commentsByDoc.get(row.document_id) ?? [];
    list.push({
      id: row.id,
      status: row.status,
      quotedText: row.quoted_text,
      messages: row.messages,
      createdAt: toIsoString(row.created_at),
      updatedAt: toIsoString(row.updated_at),
    });
    commentsByDoc.set(row.document_id, list);
  }

  return docRows.map((row) => ({
    id: row.id,
    title: row.title,
    doc: normalizeDocument(row.doc),
    meta: row.meta,
    messages: row.messages,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    comments: commentsByDoc.get(row.id) ?? [],
  }));
}

/** Lists active document IDs in creation order for streaming workspace backups. */
export async function listActiveDocumentIdsForExport(): Promise<string[]> {
  const sql = getSql();
  const rows = await sql<{ id: string }[]>`
    select id from documents
    where deleted_at is null
    order by created_at asc, id asc
  `;
  return rows.map((row) => row.id);
}

/** Loads a single active document and its non-deleted comments for streaming backup export. */
export async function readDocumentForBackupExport(
  id: string,
): Promise<ExportableDocument | null> {
  const sql = getSql();
  const [row] = await sql<
    (DocumentRow & { created_at: Date | string; updated_at: Date | string })[]
  >`
    select id, title, doc, ${backupMetadata()} as meta, messages, created_at, updated_at
    from documents
    where id = ${id} and deleted_at is null
    limit 1
  `;
  if (!row) return null;

  const commentRows = await sql<
    {
      id: string;
      status: string;
      quoted_text: string;
      messages: unknown;
      created_at: Date | string;
      updated_at: Date | string;
    }[]
  >`
    select id, status, quoted_text, messages, created_at, updated_at
    from document_comments
    where document_id = ${id} and status <> 'deleted'
    order by created_at asc, id asc
  `;

  return {
    id: row.id,
    title: row.title,
    doc: normalizeDocument(row.doc),
    meta: row.meta,
    messages: row.messages,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
    comments: commentRows.map((c) => ({
      id: c.id,
      status: c.status,
      quotedText: c.quoted_text,
      messages: c.messages,
      createdAt: toIsoString(c.created_at),
      updatedAt: toIsoString(c.updated_at),
    })),
  };
}

/** Loads only the publishing fields of a single active document for Hugo export. */
export async function readDocumentForHugoExport(id: string): Promise<{
  layout: HugoLayout | null;
  id: string;
  title: string;
  doc: PlateValue;
  createdAt: string;
  updatedAt: string;
} | null> {
  const sql = getSql();
  const [row] = await sql<
    {
      id: string;
      title: string;
      doc: unknown;
      layout: HugoLayout | null;
      created_at: Date | string;
      updated_at: Date | string;
    }[]
  >`
    select id, title, doc, hugo_layout as layout, created_at, updated_at
    from documents
    where id = ${id} and deleted_at is null
    limit 1
  `;
  if (!row) return null;

  return {
    id: row.id,
    title: row.title,
    doc: normalizeDocument(row.doc),
    layout: row.layout,
    createdAt: toIsoString(row.created_at),
    updatedAt: toIsoString(row.updated_at),
  };
}

/** One row of the agent-facing article list (`GET /api/articles`). */
export type ArticleListing = {
  id: string;
  title: string;
  /** Pinned on first Hugo export; `null` until then. */
  hugoSlug: string | null;
  updatedAt: string;
};

/** Lists active documents, most recently changed first, for the article API. */
export async function listArticlesForApi(): Promise<ArticleListing[]> {
  const sql = getSql();
  const rows = await sql<
    {
      id: string;
      title: string;
      hugo_slug: string | null;
      updated_at: Date | string;
    }[]
  >`
    select id, title, hugo_slug, updated_at
    from documents
    where deleted_at is null
    order by updated_at desc, id asc
  `;
  return rows.map((row) => ({
    id: row.id,
    title: row.title,
    hugoSlug: row.hugo_slug,
    updatedAt: toIsoString(row.updated_at),
  }));
}

/** Clears all persisted AI chat sessions for a document back to an empty state. */
export async function clearDocumentChatSession(id: string): Promise<void> {
  await writeDocumentChatSessions(id, createEmptyChatSessions());
}
