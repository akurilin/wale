import { randomBytes } from "crypto";
import type { TransactionSql } from "postgres";
import {
  EMPTY_CHAT_SESSION,
  normalizePersistedChatSession,
  serializeChatSessionForDb,
  type PersistedChatSession,
} from "@/lib/assistant/chat-session";
import { getSql } from "@/lib/db/client";
import { type DocumentMeta } from "./envelope";
import { DocumentNotFoundError } from "./errors";
import {
  createEmptyDocument,
  normalizeDocument,
  type PlateValue,
} from "./plate-doc";

/** Safe URL-friendly document IDs (generated as 12-char base64url strings). */
const VALID_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

export type DocumentStorageOptions = {
  /**
   * Targets the scratch namespace used by tests and `?tmp=true` URLs instead
   * of the real workspace. Both live in the same `documents` table.
   */
  temporary?: boolean;
};

export type DocumentSummary = {
  id: string;
  title: string;
};

type DocumentRow = {
  id: string;
  title: string;
  doc: unknown;
  meta: DocumentMeta;
  messages: unknown;
};

/** Generates a short, URL-safe random document ID (e.g. `k8xP2m9qZ1vR`). */
export function generateDocumentId(): string {
  return randomBytes(9).toString("base64url");
}

/** Returns true when `id` is a safe, well-formed document identifier. */
export function isValidDocumentId(id: string): boolean {
  return VALID_ID_RE.test(id);
}

function isTemporary({ temporary = false }: DocumentStorageOptions): boolean {
  return temporary;
}

function normalizeTitle(title?: string): string {
  const trimmed = title?.trim();
  return trimmed && trimmed.length > 0 ? trimmed : "Untitled";
}

function serializeDoc(doc: unknown): string {
  return JSON.stringify(doc, null, 2);
}

async function loadRow(
  id: string,
  options: DocumentStorageOptions,
): Promise<DocumentRow> {
  const sql = getSql();
  const [row] = await sql<DocumentRow[]>`
    select id, title, doc, meta, messages from documents
    where id = ${id} and is_temporary = ${isTemporary(options)}
    limit 1
  `;
  if (!row) throw new DocumentNotFoundError(id);
  return row;
}

/** Creates a new document with a random ID and freeform title. */
export async function createDocument({
  id = generateDocumentId(),
  title,
  content,
  temporary = false,
}: {
  id?: string;
  title?: string;
  content?: unknown;
  temporary?: boolean;
} = {}): Promise<DocumentSummary> {
  const sql = getSql();
  const doc = content ? normalizeDocument(content) : createEmptyDocument();
  const cleanTitle = normalizeTitle(title);

  const [row] = await sql<DocumentSummary[]>`
    insert into documents (id, is_temporary, title, doc)
    values (${id}, ${temporary}, ${cleanTitle}, ${sql.json(doc as never)})
    returning id, title
  `;
  return row;
}

/** Checks whether a document exists in the requested namespace. */
export async function documentExists(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    select 1 from documents
    where id = ${id} and is_temporary = ${isTemporary(options)}
  `;
  return rows.length > 0;
}

/** Loads a document's ID, title, Plate value, and persisted chat session in one query. */
export async function readDocumentRecord(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<{
  id: string;
  title: string;
  value: PlateValue;
  chatSession: PersistedChatSession;
} | null> {
  const sql = getSql();
  const [row] = await sql<
    Pick<DocumentRow, "id" | "title" | "doc" | "messages">[]
  >`
    select id, title, doc, messages from documents
    where id = ${id} and is_temporary = ${isTemporary(options)}
    limit 1
  `;
  if (!row) return null;
  return {
    id: row.id,
    title: row.title,
    value: normalizeDocument(row.doc),
    chatSession: normalizePersistedChatSession(row.messages),
  };
}

/** Returns a document's normalized Plate value. */
export async function readDocumentValue(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<PlateValue> {
  const { doc } = await loadRow(id, options);
  return normalizeDocument(doc);
}

/** Returns a document's Plate JSON as a pretty-printed string. */
export async function readDocument(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<string> {
  return serializeDoc(await readDocumentValue(id, options));
}

/** Returns a document's metadata (token usage, selected model). */
export async function readDocumentMeta(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<DocumentMeta> {
  const { meta } = await loadRow(id, options);
  return meta;
}

/** Replaces a document's Plate content, leaving title, meta, and messages alone. */
export async function writeDocument(
  id: string,
  content: unknown,
  options: DocumentStorageOptions = {},
): Promise<void> {
  const sql = getSql();
  const normalized = normalizeDocument(content);
  const rows = await sql`
    update documents
    set doc = ${sql.json(normalized as never)}, updated_at = now()
    where id = ${id} and is_temporary = ${isTemporary(options)}
    returning 1
  `;
  if (rows.length === 0) throw new DocumentNotFoundError(id);
}

export type DbTransaction = TransactionSql;

/**
 * Executes `fn` inside a Postgres transaction holding a `FOR UPDATE` row lock
 * on the document, serializing concurrent mutations (such as parallel assistant
 * `add_comment` or `edit_document` tool calls) so they never overwrite each
 * other. If `fn` returns `nextDoc`, the normalized value is persisted inside
 * the same transaction.
 */
export async function withLockedDocument<T>(
  id: string,
  options: DocumentStorageOptions,
  fn: (ctx: {
    doc: PlateValue;
    tx: DbTransaction;
  }) => Promise<{ nextDoc?: PlateValue; result: T }>,
): Promise<T> {
  const temporary = isTemporary(options);
  return getSql().begin(async (tx) => {
    const [row] = await tx<Pick<DocumentRow, "doc">[]>`
      select doc from documents
      where id = ${id} and is_temporary = ${temporary}
      for update
    `;
    if (!row) throw new DocumentNotFoundError(id);

    const doc = normalizeDocument(row.doc);
    const { nextDoc, result } = await fn({ doc, tx });

    if (nextDoc) {
      const normalized = normalizeDocument(nextDoc);
      await tx`
        update documents
        set doc = ${tx.json(normalized as never)}, updated_at = now()
        where id = ${id} and is_temporary = ${temporary}
      `;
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
  options: DocumentStorageOptions = {},
  updater: (meta: DocumentMeta) => void,
): Promise<void> {
  const temporary = isTemporary(options);
  await getSql().begin(async (tx) => {
    const [row] = await tx<Pick<DocumentRow, "meta">[]>`
      select meta from documents
      where id = ${id} and is_temporary = ${temporary}
      for update
    `;
    if (!row) throw new DocumentNotFoundError(id);

    const meta = row.meta;
    updater(meta);

    await tx`
      update documents
      set meta = ${tx.json(meta as never)}, updated_at = now()
      where id = ${id} and is_temporary = ${temporary}
    `;
  });
}

/** Returns every document's ID and title in creation order. */
export async function listDocuments(
  options: DocumentStorageOptions = {},
): Promise<DocumentSummary[]> {
  const sql = getSql();
  return sql<DocumentSummary[]>`
    select id, title from documents
    where is_temporary = ${isTemporary(options)}
    order by created_at asc, id asc
  `;
}

/** Updates a document's human-readable title without changing its ID. */
export async function renameDocument(
  id: string,
  newTitle: string,
  options: DocumentStorageOptions = {},
): Promise<DocumentSummary> {
  const sql = getSql();
  const cleanTitle = normalizeTitle(newTitle);
  const [row] = await sql<DocumentSummary[]>`
    update documents
    set title = ${cleanTitle}, updated_at = now()
    where id = ${id} and is_temporary = ${isTemporary(options)}
    returning id, title
  `;
  if (!row) throw new DocumentNotFoundError(id);
  return row;
}

/** Deletes a document by ID. Throws DocumentNotFoundError if missing. */
export async function deleteDocument(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<void> {
  const sql = getSql();
  const rows = await sql`
    delete from documents
    where id = ${id} and is_temporary = ${isTemporary(options)}
    returning 1
  `;
  if (rows.length === 0) throw new DocumentNotFoundError(id);
}

/** Returns a document's persisted AI chat session. */
export async function readDocumentChatSession(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<PersistedChatSession> {
  const { messages } = await loadRow(id, options);
  return normalizePersistedChatSession(messages);
}

/** Replaces a document's persisted AI chat session without touching content or metadata. */
export async function writeDocumentChatSession(
  id: string,
  session: PersistedChatSession,
  options: DocumentStorageOptions = {},
): Promise<void> {
  const sql = getSql();
  const payload = serializeChatSessionForDb(session);
  const rows = await sql`
    update documents
    set messages = ${sql.json(payload as never)}, updated_at = now()
    where id = ${id} and is_temporary = ${isTemporary(options)}
    returning 1
  `;
  if (rows.length === 0) throw new DocumentNotFoundError(id);
}

/** Clears a document's persisted AI chat session back to an empty state. */
export async function clearDocumentChatSession(
  id: string,
  options: DocumentStorageOptions = {},
): Promise<void> {
  await writeDocumentChatSession(id, EMPTY_CHAT_SESSION, options);
}

/** Deletes every document in the scratch namespace. */
export async function clearTemporaryDocuments(): Promise<void> {
  const sql = getSql();
  await sql`delete from documents where is_temporary = true`;
}
