import { z } from "zod";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { isValidDocumentId } from "@/lib/document/storage";

export type ToolSurface = "app" | "mcp";

export const appDocumentId = z
  .string()
  .trim()
  .min(1)
  .describe(
    "Target article ID (use the Active article documentId from [Request context] for the open article, or an ID from list_articles / create_article).",
  );

export function documentIdFor(surface: ToolSurface) {
  return surface === "app"
    ? appDocumentId
    : appDocumentId.describe("Target article ID from list_articles, search_articles, or create_article.");
}

/**
 * Validates `documentId` and converts missing/deleted-document errors into a
 * structured `{ ok: false, documentId, error }` tool result so hallucinated or
 * stale IDs never crash the assistant tool loop.
 */
export async function withValidatedDocument<T extends object>(
  documentId: string,
  fn: (documentId: string) => Promise<T>,
): Promise<T | { ok: false; documentId: string; error: string }> {
  if (!isValidDocumentId(documentId)) {
    return {
      ok: false,
      documentId,
      error: `Invalid documentId "${documentId}".`,
    };
  }
  try {
    return await fn(documentId);
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      return {
        ok: false,
        documentId,
        error: `Article "${documentId}" was not found or is deleted.`,
      };
    }
    throw error;
  }
}
