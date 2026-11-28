import { getSql } from "@/lib/db/client";
import { type DocumentMeta } from "./envelope";
import { DocumentAlreadyExistsError, DocumentNotFoundError } from "./errors";

/**
 * Regex for valid document filenames: one or more alphanumerics, hyphens, or
 * underscores, followed by `.json`. Document handles still look like the
 * filenames they were in the file-backed era because they appear in URLs and
 * the file explorer.
 */
const VALID_FILENAME_RE = /^[a-zA-Z0-9_-]+\.json$/;

/** Postgres SQLSTATE for unique_violation (a rename onto an existing name). */
const PG_UNIQUE_VIOLATION = "23505";

const EMPTY_DOCUMENT = {
  type: "doc" as const,
  content: [{ type: "paragraph" as const }],
};

export type DocumentStorageOptions = {
  /**
   * Targets the scratch namespace used by tests and `?tmp=true` URLs instead
   * of the real workspace. Both live in the same `documents` table.
   */
  temporary?: boolean;
};

type DocumentRow = {
  doc: unknown;
  meta: DocumentMeta;
  messages: unknown[];
};

/**
 * Returns true when `name` is a safe, well-formed document filename.
 * Rejects path traversal, empty strings, and names with characters that could
 * cause trouble in URLs.
 */
export function isValidFilename(name: string): boolean {
  return VALID_FILENAME_RE.test(name);
}

/** Resolves the namespace flag stored in the `is_temporary` column. */
function isTemporary({ temporary = false }: DocumentStorageOptions): boolean {
  return temporary;
}

/**
 * Serializes a TipTap tree the way the editor and API expect: pretty-printed
 * JSON. Key order may differ from what was written because Postgres `jsonb`
 * normalizes it, so callers must not hash this string (see agent-document).
 */
function serializeDoc(doc: unknown): string {
  return JSON.stringify(doc, null, 2);
}

/**
 * Loads a document row, creating an empty document first if it does not exist
 * yet so the rest of the app doesn't need a separate bootstrap path.
 * The CTE does both in one round trip: when the insert wins, `created` returns
 * the new row; otherwise the existing row comes from the second select.
 */
async function loadOrCreateRow(
  filename: string,
  options: DocumentStorageOptions,
): Promise<DocumentRow> {
  const sql = getSql();
  const temporary = isTemporary(options);

  const [row] = await sql<DocumentRow[]>`
    with created as (
      insert into documents (is_temporary, filename, doc)
      values (${temporary}, ${filename}, ${sql.json(EMPTY_DOCUMENT)})
      on conflict do nothing
      returning doc, meta, messages
    )
    select doc, meta, messages from created
    union all
    select doc, meta, messages from documents
    where is_temporary = ${temporary} and filename = ${filename}
    limit 1
  `;
  return row;
}

/** Checks whether a document exists without creating it. */
export async function documentExists(
  filename: string,
  options: DocumentStorageOptions = {},
): Promise<boolean> {
  const sql = getSql();
  const rows = await sql`
    select 1 from documents
    where is_temporary = ${isTemporary(options)} and filename = ${filename}
  `;
  return rows.length > 0;
}

/**
 * Returns the TipTap doc as pretty-printed JSON, creating an empty document if
 * it does not exist. Callers (the editor, the API) only ever see the doc, never
 * the metadata or chat messages stored beside it.
 */
export async function readDocument(
  filename: string,
  options: DocumentStorageOptions = {},
): Promise<string> {
  const { doc } = await loadOrCreateRow(filename, options);
  return serializeDoc(doc);
}

/**
 * Returns a document's metadata (token usage, selected model), creating the
 * document with empty metadata if it does not exist yet.
 */
export async function readDocumentMeta(
  filename: string,
  options: DocumentStorageOptions = {},
): Promise<DocumentMeta> {
  const { meta } = await loadOrCreateRow(filename, options);
  return meta;
}

/**
 * Replaces a document's TipTap content, creating the document if needed.
 * Metadata and chat messages are left as they are.
 */
export async function writeDocument(
  filename: string,
  content: unknown,
  options: DocumentStorageOptions = {},
): Promise<void> {
  const sql = getSql();
  await sql`
    insert into documents (is_temporary, filename, doc)
    values (${isTemporary(options)}, ${filename}, ${sql.json(content as never)})
    on conflict (is_temporary, filename)
    do update set doc = excluded.doc, updated_at = now()
  `;
}

/**
 * Reads, mutates, and writes back a document's metadata in one transaction.
 * The row lock (`for update`) keeps two concurrent usage updates, such as two
 * assistant replies finishing together, from overwriting each other.
 */
export async function updateDocumentMeta(
  filename: string,
  options: DocumentStorageOptions = {},
  updater: (meta: DocumentMeta) => void,
): Promise<void> {
  await loadOrCreateRow(filename, options);

  const temporary = isTemporary(options);
  await getSql().begin(async (tx) => {
    const [row] = await tx<Pick<DocumentRow, "meta">[]>`
      select meta from documents
      where is_temporary = ${temporary} and filename = ${filename}
      for update
    `;
    if (!row) throw new DocumentNotFoundError(filename);

    const meta = row.meta;
    updater(meta);

    await tx`
      update documents
      set meta = ${tx.json(meta as never)}, updated_at = now()
      where is_temporary = ${temporary} and filename = ${filename}
    `;
  });
}

/** Returns every document filename in the namespace, alphabetically. */
export async function listDocuments(
  options: DocumentStorageOptions = {},
): Promise<string[]> {
  const sql = getSql();
  const rows = await sql<{ filename: string }[]>`
    select filename from documents
    where is_temporary = ${isTemporary(options)}
    order by filename
  `;
  return rows.map((row) => row.filename);
}

/**
 * Renames a document, keeping its content, metadata, and messages.
 * Throws DocumentAlreadyExistsError if the target name is taken and
 * DocumentNotFoundError if the source does not exist.
 */
export async function renameDocument(
  oldName: string,
  newName: string,
  options: DocumentStorageOptions = {},
): Promise<void> {
  const sql = getSql();
  const temporary = isTemporary(options);

  let rows;
  try {
    rows = await sql`
      update documents
      set filename = ${newName}, updated_at = now()
      where is_temporary = ${temporary} and filename = ${oldName}
      returning 1
    `;
  } catch (error: unknown) {
    if (
      error instanceof Error &&
      "code" in error &&
      error.code === PG_UNIQUE_VIOLATION
    ) {
      throw new DocumentAlreadyExistsError(newName);
    }
    throw error;
  }

  if (rows.length === 0) throw new DocumentNotFoundError(oldName);
}

/** Deletes a document. Throws DocumentNotFoundError if it does not exist. */
export async function deleteDocument(
  filename: string,
  options: DocumentStorageOptions = {},
): Promise<void> {
  const sql = getSql();
  const rows = await sql`
    delete from documents
    where is_temporary = ${isTemporary(options)} and filename = ${filename}
    returning 1
  `;
  if (rows.length === 0) throw new DocumentNotFoundError(filename);
}

/**
 * Returns a document's persisted chat messages, creating the document if it
 * does not exist yet.
 */
export async function readDocumentMessages(
  filename: string,
  options: DocumentStorageOptions = {},
): Promise<unknown[]> {
  const { messages } = await loadOrCreateRow(filename, options);
  return messages;
}

/**
 * Replaces a document's chat messages without touching its content or
 * metadata, creating the document if needed.
 */
export async function writeDocumentMessages(
  filename: string,
  messages: unknown[],
  options: DocumentStorageOptions = {},
): Promise<void> {
  const sql = getSql();
  await sql`
    insert into documents (is_temporary, filename, doc, messages)
    values (
      ${isTemporary(options)},
      ${filename},
      ${sql.json(EMPTY_DOCUMENT)},
      ${sql.json(messages as never)}
    )
    on conflict (is_temporary, filename)
    do update set messages = excluded.messages, updated_at = now()
  `;
}

/**
 * Deletes every document in the scratch namespace. Tests call this to start
 * from a clean slate; it never touches the real workspace.
 */
export async function clearTemporaryDocuments(): Promise<void> {
  const sql = getSql();
  await sql`delete from documents where is_temporary = true`;
}
