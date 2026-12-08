import type { ArticleTask, Checklist } from "./envelope";
import { readDocumentMeta, updateDocumentMeta } from "./storage";

/** Server-side reads and row-locked edits of a document's checklist. */

function normalize(checklist: Checklist | undefined): Checklist {
  return { tasks: checklist?.tasks ?? [] };
}

export async function readChecklist(docId: string): Promise<Checklist> {
  return normalize((await readDocumentMeta(docId)).checklist);
}

/**
 * Applies `mutate` to the checklist under the document's row lock, so an edit
 * from the assistant never drops a task the writer just added in the UI.
 * Returns the saved checklist and whatever `mutate` returned.
 */
export async function updateChecklist<T>(
  docId: string,
  mutate: (tasks: ArticleTask[]) => T,
): Promise<{ checklist: Checklist; result: T }> {
  let checklist: Checklist = { tasks: [] };
  let result!: T;
  await updateDocumentMeta(docId, (meta) => {
    const tasks = [...normalize(meta.checklist).tasks];
    result = mutate(tasks);
    checklist = { tasks };
    meta.checklist = checklist;
  });
  return { checklist, result };
}
