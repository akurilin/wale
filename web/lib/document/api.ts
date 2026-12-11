import type { CommentAction, DocumentComment } from "./comments";
import type { Value } from "platejs";

const UNAUTHORIZED = 401;
const NOT_FOUND = 404;
const CONFLICT = 409;

/** Thrown when an API request fails with 401 because the auth session expired. */
export class SessionExpiredError extends Error {
  constructor() {
    super("Session expired.");
    this.name = "SessionExpiredError";
  }
}

/** Thrown when an API request fails with 404 because the article was deleted. */
export class DocumentDeletedError extends Error {
  constructor() {
    super("Document was deleted.");
    this.name = "DocumentDeletedError";
  }
}

/**
 * Thrown when a `PUT /api/document` fails with 409 because the document was
 * modified in another tab, device, or assistant run since this client last
 * loaded/saved it. Carries the latest server document and revision token.
 */
export class DocumentConflictError extends Error {
  readonly serverDoc: Value;
  readonly serverRevision: string;

  constructor(serverDoc: Value, serverRevision: string) {
    super("Document was modified elsewhere.");
    this.name = "DocumentConflictError";
    this.serverDoc = serverDoc;
    this.serverRevision = serverRevision;
  }
}

/** A document without its revision cannot safely be used as a save base. */
export function extractRevisionHeader(headers: Headers): string {
  const revision = headers.get("etag")?.trim().match(/^(?:W\/)?"([^"]+)"$/)?.[1];
  if (!revision) throw new Error("Missing document ETag.");
  return revision;
}

/**
 * Builds the canonical document API URL used by the editor and assistant.
 */
export function getDocumentApiUrl(docId: string): string {
  const searchParams = new URLSearchParams({ id: docId });

  return `/api/document?${searchParams.toString()}`;
}

// Fetch spec cap on in-flight `keepalive` request bodies (64 KiB).
export const KEEPALIVE_BODY_LIMIT_BYTES = 64 * 1024;

// Large drafts still get a normal fetch instead of being rejected outright.
function fitsKeepalive(body: string) {
  return new TextEncoder().encode(body).byteLength < KEEPALIVE_BODY_LIMIT_BYTES;
}

/** Fetches the latest Plate document and its server revision token. */
export async function fetchDocumentFromApi(
  docId: string,
  knownRevision?: string,
): Promise<{ doc: Value; revision: string } | null> {
  const response = await fetch(getDocumentApiUrl(docId), {
    cache: "no-store",
    headers: knownRevision ? { "If-None-Match": `"${knownRevision}"` } : undefined,
  });

  if (response.status === UNAUTHORIZED) {
    throw new SessionExpiredError();
  }

  if (response.status === NOT_FOUND) {
    throw new DocumentDeletedError();
  }

  if (!response.ok) {
    return null;
  }

  const doc = (await response.json()) as Value;
  return {
    doc,
    revision: extractRevisionHeader(response.headers),
  };
}

/** Persists the current Plate document through the API route with `If-Match`. */
export async function saveDocumentToApi(
  docId: string,
  content: unknown,
  {
    baseRevision,
    keepalive = false,
    conflictOverride = false,
    commentActions,
  }: {
    baseRevision: string;
    keepalive?: boolean;
    conflictOverride?: boolean;
    commentActions?: CommentAction[];
  },
): Promise<{ revision: string; created: DocumentComment[] }> {
  const body = JSON.stringify({ content, conflictOverride, commentActions });
  const response = await fetch(getDocumentApiUrl(docId), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "If-Match": `"${baseRevision}"`,
    },
    body,
    keepalive: keepalive && fitsKeepalive(body),
  });

  if (response.status === UNAUTHORIZED) {
    throw new SessionExpiredError();
  }

  if (response.status === NOT_FOUND) {
    throw new DocumentDeletedError();
  }

  if (response.status === CONFLICT) {
    const conflictBody = await response.json();
    const serverRevision = extractRevisionHeader(response.headers);
    if (Array.isArray(conflictBody?.doc)) {
      throw new DocumentConflictError(conflictBody.doc, serverRevision);
    }
    throw new Error("Document conflict without server payload.");
  }

  if (!response.ok) {
    throw new Error(`PUT failed: ${response.status}`);
  }

  const created = commentActions?.length ? (await response.json()).created : [];
  return { revision: extractRevisionHeader(response.headers), created };
}

/** Archive edits typed while the rejected save was in flight, without a live write. */
export async function archiveConflictDraft(
  docId: string,
  draft: Value,
) {
  const params = new URLSearchParams({ id: docId });
  const body = JSON.stringify({ draft });
  const response = await fetch(`/api/document/revisions?${params}`, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: fitsKeepalive(body),
  });
  if (response.status === UNAUTHORIZED) throw new SessionExpiredError();
  if (!response.ok) throw new Error("Could not archive draft.");
}
