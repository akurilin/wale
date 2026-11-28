import {
  createEmptyDocument,
  getNodeText,
  type PlateValue,
} from "../../lib/document/plate-doc";
import {
  clearTemporaryDocuments,
  createDocument,
  type DocumentSummary,
  readDocumentValue,
  writeDocument,
} from "../../lib/document/storage";

const TEMP = { temporary: true } as const;

export { createEmptyDocument, getNodeText };

/** Builds a minimal one-paragraph Plate document for test seeding. */
export function createParagraphDocument(text: string, id = "b1"): PlateValue {
  return [{ id, type: "p", children: [{ text }] }];
}

/** Creates a scratch document with a random ID and returns `{ id, title }`. */
export async function seedDocument(
  doc: PlateValue = createEmptyDocument(),
  title = "Untitled",
): Promise<DocumentSummary> {
  return createDocument({ title, content: doc, temporary: true });
}

/** Overwrites an existing scratch document's Plate content by ID. */
export async function updateSeededDocument(
  id: string,
  doc: PlateValue,
): Promise<void> {
  await writeDocument(id, doc, TEMP);
}

/** Returns the stored Plate value for a scratch document by ID. */
export async function readStoredDocument(id: string): Promise<PlateValue> {
  return readDocumentValue(id, TEMP);
}

/** Removes every scratch document after a test finishes. */
export async function resetTemporaryDocuments(): Promise<void> {
  await clearTemporaryDocuments();
}
