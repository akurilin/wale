import { z } from "zod";
import { randomBytes } from "crypto";
import { getSql } from "@/lib/db/client";
import { DocumentNotFoundError } from "./errors";
import {
  type DbTransaction,
  documentExists,
  type DocumentStorageOptions,
} from "./storage";

export type CommentStatus = "open" | "resolved" | "deleted";

/** Direct edit proposed by the assistant for a comment's highlighted span. */
export type CommentEdit = {
  previousText: string;
  newText: string;
  summary?: string;
};

export type CommentMessage = {
  id: string;
  role: "user" | "assistant";
  content: string;
  createdAt: string;
  /** Present when the assistant applied a direct edit to the highlighted span. */
  edit?: CommentEdit;
};

export type DocumentComment = {
  id: string;
  documentId: string;
  status: CommentStatus;
  quotedText: string;
  messages: CommentMessage[];
  createdAt: string;
  updatedAt: string;
};

type CommentRow = {
  id: string;
  document_id: string;
  status: CommentStatus;
  quoted_text: string;
  messages: CommentMessage[];
  created_at: Date | string;
  updated_at: Date | string;
};

const VALID_COMMENT_ID_RE = /^[a-zA-Z0-9_-]{4,64}$/;

const commentId = z.string().regex(VALID_COMMENT_ID_RE);
export const commentActionsSchema = z.array(z.discriminatedUnion("type", [
  z.object({
    type: z.literal("create"),
    id: commentId,
    quotedText: z.string(),
    initialMessage: z.string().trim().min(1),
  }),
  z.object({ type: z.enum(["resolve", "delete"]), id: commentId }),
]));
export type CommentAction = z.infer<typeof commentActionsSchema>[number];

export async function applyCommentActions(
  actions: CommentAction[],
  docId: string,
  temporary: boolean,
  tx: DbTransaction,
) {
  const scope = { docId, temporary, tx };
  const created: DocumentComment[] = [];
  for (const action of actions) {
    if (action.type === "create") {
      // Keep mine may retry a create whose original response was lost.
      const [existing] = await tx<CommentRow[]>`
        select * from document_comments
        where id = ${action.id} and document_id = ${docId}
      `;
      created.push(existing
        ? toComment(existing)
        : await createComment({ ...scope, ...action }));
    } else if (action.type === "resolve") {
      await updateCommentStatus(action.id, "resolved", scope);
    } else {
      await deleteComment(action.id, scope);
    }
  }
  return created;
}

export function generateCommentId(): string {
  return `c_${randomBytes(6).toString("base64url")}`;
}

export function generateMessageId(): string {
  return `m_${randomBytes(6).toString("base64url")}`;
}

export function isValidCommentId(id: string): boolean {
  return VALID_COMMENT_ID_RE.test(id);
}

function toComment(row: CommentRow): DocumentComment {
  return {
    id: row.id,
    documentId: row.document_id,
    status: row.status,
    quotedText: row.quoted_text,
    messages: Array.isArray(row.messages) ? row.messages : [],
    createdAt:
      row.created_at instanceof Date
        ? row.created_at.toISOString()
        : String(row.created_at),
    updatedAt:
      row.updated_at instanceof Date
        ? row.updated_at.toISOString()
        : String(row.updated_at),
  };
}

/** Lists non-deleted comments for a document in creation order. */
export async function listComments(
  docId: string,
  {
    includeResolved = false,
    temporary = false,
  }: DocumentStorageOptions & { includeResolved?: boolean } = {},
): Promise<DocumentComment[]> {
  if (!(await documentExists(docId, { temporary }))) {
    throw new DocumentNotFoundError(docId);
  }

  const sql = getSql();
  const rows = includeResolved
    ? await sql<CommentRow[]>`
        select id, document_id, status, quoted_text, messages, created_at, updated_at
        from document_comments
        where document_id = ${docId} and status <> 'deleted'
        order by created_at asc, id asc
      `
    : await sql<CommentRow[]>`
        select id, document_id, status, quoted_text, messages, created_at, updated_at
        from document_comments
        where document_id = ${docId} and status = 'open'
        order by created_at asc, id asc
      `;

  return rows.map(toComment);
}

/** Reads a single comment thread by ID (scoped to the document namespace). */
export async function readComment(
  commentId: string,
  options: DocumentStorageOptions = {},
): Promise<DocumentComment | null> {
  const sql = getSql();
  const temporary = options.temporary ?? false;
  const [row] = await sql<CommentRow[]>`
    select c.id, c.document_id, c.status, c.quoted_text, c.messages, c.created_at, c.updated_at
    from document_comments c
    join documents d on d.id = c.document_id
    where c.id = ${commentId} and d.is_temporary = ${temporary} and d.deleted_at is null
    limit 1
  `;

  return row ? toComment(row) : null;
}

/** Creates a new open comment thread with an initial message. */
export async function createComment({
  id = generateCommentId(),
  docId,
  quotedText,
  initialMessage,
  role = "user",
  temporary = false,
  tx,
}: {
  id?: string;
  docId: string;
  quotedText: string;
  initialMessage: string;
  role?: "user" | "assistant";
  temporary?: boolean;
  tx?: DbTransaction;
}): Promise<DocumentComment> {
  if (!tx && !(await documentExists(docId, { temporary }))) {
    throw new DocumentNotFoundError(docId);
  }

  const now = new Date().toISOString();
  const messages: CommentMessage[] = [
    {
      id: generateMessageId(),
      role,
      content: initialMessage.trim(),
      createdAt: now,
    },
  ];

  const db = tx ?? getSql();
  const [row] = await db<CommentRow[]>`
    insert into document_comments (id, document_id, status, quoted_text, messages)
    values (${id}, ${docId}, 'open', ${quotedText}, ${db.json(messages as never)})
    returning id, document_id, status, quoted_text, messages, created_at, updated_at
  `;

  return toComment(row);
}

/** Appends a message to an existing comment thread atomically. */
export async function appendCommentMessage(
  commentId: string,
  message: Omit<CommentMessage, "id" | "createdAt"> & {
    id?: string;
    createdAt?: string;
  },
  options: DocumentStorageOptions = {},
): Promise<DocumentComment | null> {
  const temporary = options.temporary ?? false;
  const fullMessage: CommentMessage = {
    id: message.id ?? generateMessageId(),
    role: message.role,
    content: message.content,
    createdAt: message.createdAt ?? new Date().toISOString(),
    ...(message.edit ? { edit: message.edit } : {}),
  };

  return getSql().begin(async (tx) => {
    const [existing] = await tx<CommentRow[]>`
      select c.id, c.document_id, c.status, c.quoted_text, c.messages, c.created_at, c.updated_at
      from document_comments c
      join documents d on d.id = c.document_id
      where c.id = ${commentId} and d.is_temporary = ${temporary} and d.deleted_at is null
      for update of c
    `;
    if (!existing) return null;

    const nextMessages = [
      ...(Array.isArray(existing.messages) ? existing.messages : []),
      fullMessage,
    ];

    const [updated] = await tx<CommentRow[]>`
      update document_comments
      set messages = ${tx.json(nextMessages as never)}, updated_at = now()
      where id = ${commentId}
      returning id, document_id, status, quoted_text, messages, created_at, updated_at
    `;

    return updated ? toComment(updated) : null;
  });
}

/** Updates the text of an existing user message inside a comment thread. */
export async function updateCommentMessage(
  commentId: string,
  messageId: string,
  content: string,
  options: DocumentStorageOptions = {},
): Promise<DocumentComment | null> {
  const temporary = options.temporary ?? false;
  const trimmed = content.trim();
  if (!trimmed) return null;

  return getSql().begin(async (tx) => {
    const [existing] = await tx<CommentRow[]>`
      select c.id, c.document_id, c.status, c.quoted_text, c.messages, c.created_at, c.updated_at
      from document_comments c
      join documents d on d.id = c.document_id
      where c.id = ${commentId} and d.is_temporary = ${temporary} and d.deleted_at is null
      for update of c
    `;
    if (!existing) return null;

    const currentMessages = Array.isArray(existing.messages)
      ? existing.messages
      : [];
    let found = false;
    const nextMessages = currentMessages.map((m) => {
      if (m.id === messageId && m.role === "user") {
        found = true;
        return { ...m, content: trimmed };
      }
      return m;
    });

    if (!found) return null;

    const [updated] = await tx<CommentRow[]>`
      update document_comments
      set messages = ${tx.json(nextMessages as never)}, updated_at = now()
      where id = ${commentId}
      returning id, document_id, status, quoted_text, messages, created_at, updated_at
    `;

    return updated ? toComment(updated) : null;
  });
}

/** Updates a comment's status (e.g. open <-> resolved). */
export async function updateCommentStatus(
  commentId: string,
  status: CommentStatus,
  options: DocumentStorageOptions & { docId?: string; tx?: DbTransaction } = {},
): Promise<DocumentComment | null> {
  const db = options.tx ?? getSql();
  const temporary = options.temporary ?? false;

  const [updated] = options.docId
    ? await db<CommentRow[]>`
        update document_comments c
        set status = ${status}, updated_at = now()
        from documents d
        where c.id = ${commentId}
          and c.document_id = ${options.docId}
          and d.id = c.document_id
          and d.is_temporary = ${temporary}
          and d.deleted_at is null
        returning c.id, c.document_id, c.status, c.quoted_text, c.messages, c.created_at, c.updated_at
      `
    : await db<CommentRow[]>`
        update document_comments c
        set status = ${status}, updated_at = now()
        from documents d
        where c.id = ${commentId}
          and d.id = c.document_id
          and d.is_temporary = ${temporary}
          and d.deleted_at is null
        returning c.id, c.document_id, c.status, c.quoted_text, c.messages, c.created_at, c.updated_at
      `;

  return updated ? toComment(updated) : null;
}

/** Permanently deletes a comment thread row. */
export async function deleteComment(
  commentId: string,
  options: DocumentStorageOptions & { docId?: string; tx?: DbTransaction } = {},
): Promise<boolean> {
  const db = options.tx ?? getSql();
  const temporary = options.temporary ?? false;

  const rows = options.docId
    ? await db`
        delete from document_comments c
        using documents d
        where c.id = ${commentId}
          and c.document_id = ${options.docId}
          and d.id = c.document_id
          and d.is_temporary = ${temporary}
          and d.deleted_at is null
        returning c.id
      `
    : await db`
        delete from document_comments c
        using documents d
        where c.id = ${commentId}
          and d.id = c.document_id
          and d.is_temporary = ${temporary}
          and d.deleted_at is null
        returning c.id
      `;

  return rows.length > 0;
}
