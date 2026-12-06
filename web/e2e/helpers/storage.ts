import type {
  PersistedChatSession,
  PersistedChatSessions,
} from "../../lib/assistant/chat-session";
import { assertTestDatabase } from "./database";
import type { DocumentMeta } from "../../lib/document/envelope";
import {
  createEmptyDocument,
  getNodeText,
  type PlateValue,
} from "../../lib/document/plate-doc";
import { clearTemporaryAppSettings } from "../../lib/settings/storage";
import {
  clearTemporaryDocuments,
  createDocument,
  type DocumentSummary,
  readDocumentChatSession,
  readDocumentChatSessions,
  readDocumentMeta,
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

/** Returns the persisted AI chat session for a scratch document by ID. */
export async function readStoredChatSession(
  id: string,
): Promise<PersistedChatSession> {
  return readDocumentChatSession(id, TEMP);
}

/** Returns all persisted AI chat sessions for a scratch document by ID. */
export async function readStoredChatSessions(
  id: string,
): Promise<PersistedChatSessions> {
  return readDocumentChatSessions(id, TEMP);
}

/** Returns the persisted metadata envelope (including usage) for a scratch document. */
export async function readStoredDocumentMeta(id: string): Promise<DocumentMeta> {
  return readDocumentMeta(id, TEMP);
}

/** Removes every scratch document and temporary settings after a test finishes. */
export async function resetTemporaryDocuments(): Promise<void> {
  await assertTestDatabase();
  await Promise.all([clearTemporaryDocuments(), clearTemporaryAppSettings()]);
}
