import type { Value } from "platejs";

/** Thrown when an API request fails with 401 because the auth session expired. */
export class SessionExpiredError extends Error {
  constructor() {
    super("Session expired.");
    this.name = "SessionExpiredError";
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

/** Extracts an unquoted revision hash from response headers (`X-Document-Revision` or `ETag`). */
export function extractRevisionHeader(headers: Headers): string | null {
  const direct = headers.get("x-document-revision")?.trim();
  if (direct) return direct;

  const etag = headers.get("etag")?.trim();
  if (!etag) return null;
  const cleaned = etag.replace(/^W\//i, "").replace(/^"+|"+$/g, "").trim();
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * Builds the canonical document API URL used by the editor and assistant.
 * The `tmp` flag is only present for temporary storage so normal URLs stay short.
 */
export function getDocumentApiUrl(
  docId: string,
  useTempStorage: boolean,
): string {
  const searchParams = new URLSearchParams({ id: docId });

  if (useTempStorage) {
    searchParams.set("tmp", "true");
  }

  return `/api/document?${searchParams.toString()}`;
}

// Fetch spec cap on in-flight `keepalive` request bodies (64 KiB).
export const KEEPALIVE_BODY_LIMIT_BYTES = 64 * 1024;

/** Fetches the latest Plate document and its server revision token. */
export async function fetchDocumentFromApi(
  docId: string,
  useTempStorage: boolean,
): Promise<{ doc: Value; revision: string | null } | null> {
  const response = await fetch(getDocumentApiUrl(docId, useTempStorage), {
    cache: "no-store",
  });

  if (response.status === 401) {
    throw new SessionExpiredError();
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
  useTempStorage: boolean,
  content: unknown,
  {
    baseRevision,
    keepalive = false,
    conflictOverride = false,
  }: {
    baseRevision: string;
    keepalive?: boolean;
    conflictOverride?: boolean;
  },
): Promise<{ revision: string | null }> {
  const payload: {
    content: unknown;
    baseRevision: string;
    conflictOverride?: boolean;
  } = {
    content,
    baseRevision,
    ...(conflictOverride ? { conflictOverride: true } : {}),
  };
  const body = JSON.stringify(payload);
  // Browsers reject `keepalive: true` requests whose body exceeds 64 KiB
  // outright, so large documents fall back to an ordinary fetch.
  const useKeepalive =
    keepalive &&
    new TextEncoder().encode(body).byteLength < KEEPALIVE_BODY_LIMIT_BYTES;

  const response = await fetch(getDocumentApiUrl(docId, useTempStorage), {
    method: "PUT",
    headers: {
      "Content-Type": "application/json",
      "If-Match": `"${baseRevision}"`,
    },
    body,
    keepalive: useKeepalive,
  });

  if (response.status === 401) {
    throw new SessionExpiredError();
  }

  if (response.status === 409) {
    const conflictBody = (await response.json().catch(() => null)) as {
      doc?: Value;
      revision?: string;
    } | null;
    const serverRevision =
      conflictBody?.revision ?? extractRevisionHeader(response.headers) ?? "";
    if (Array.isArray(conflictBody?.doc) && serverRevision) {
      throw new DocumentConflictError(conflictBody.doc, serverRevision);
    }
    throw new Error("Document conflict without server payload.");
  }

  if (!response.ok) {
    throw new Error(`PUT failed: ${response.status}`);
  }

  const json = (await response.json().catch(() => null)) as {
    revision?: string;
  } | null;
  return {
    revision: json?.revision ?? extractRevisionHeader(response.headers),
  };
}
