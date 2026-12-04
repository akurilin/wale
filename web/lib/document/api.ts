/** Thrown when an API request fails with 401 because the auth session expired. */
export class SessionExpiredError extends Error {
  constructor() {
    super("Session expired.");
    this.name = "SessionExpiredError";
  }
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

/** Persists the current Plate document through the API route. */
export async function saveDocumentToApi(
  docId: string,
  useTempStorage: boolean,
  content: unknown,
  { keepalive = false }: { keepalive?: boolean } = {},
): Promise<void> {
  const body = JSON.stringify({ content });
  // Browsers reject `keepalive: true` requests whose body exceeds 64 KiB
  // outright, so large documents fall back to an ordinary fetch.
  const useKeepalive =
    keepalive &&
    new TextEncoder().encode(body).byteLength < KEEPALIVE_BODY_LIMIT_BYTES;

  const response = await fetch(getDocumentApiUrl(docId, useTempStorage), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body,
    keepalive: useKeepalive,
  });

  if (response.status === 401) {
    throw new SessionExpiredError();
  }

  if (!response.ok) {
    throw new Error(`PUT failed: ${response.status}`);
  }
}
