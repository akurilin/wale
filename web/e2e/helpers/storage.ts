import type { JSONContent } from "@tiptap/core";
import {
  clearTemporaryDocuments,
  readDocument,
  writeDocument,
} from "../../lib/document/storage";

/**
 * Test-side access to the scratch document namespace (`?tmp=true`).
 * Specs seed fixtures and assert on saved content through the same storage
 * layer the app uses, so they never depend on how documents are persisted.
 */
const TEMP = { temporary: true } as const;

/** Creates or overwrites a scratch document with the given TipTap tree. */
export async function seedDocument(
  filename: string,
  doc: JSONContent,
): Promise<void> {
  await writeDocument(filename, doc, TEMP);
}

/** Returns the stored TipTap tree for a scratch document. */
export async function readStoredDocument(
  filename: string,
): Promise<JSONContent> {
  return JSON.parse(await readDocument(filename, TEMP)) as JSONContent;
}

/**
 * Removes every scratch document. Playwright runs specs serially (one worker),
 * so clearing the whole namespace after each test is safe and simpler than
 * tracking each file a test created.
 */
export async function resetTemporaryDocuments(): Promise<void> {
  await clearTemporaryDocuments();
}
