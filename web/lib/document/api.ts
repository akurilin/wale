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

/** Persists the current Plate document through the API route. */
export async function saveDocumentToApi(
  docId: string,
  useTempStorage: boolean,
  content: unknown,
  { keepalive = false }: { keepalive?: boolean } = {},
): Promise<void> {
  const response = await fetch(getDocumentApiUrl(docId, useTempStorage), {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ content }),
    keepalive,
  });

  if (!response.ok) {
    throw new Error(`PUT failed: ${response.status}`);
  }
}
