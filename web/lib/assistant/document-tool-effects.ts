export type DocumentToolCompletion = {
  effect: "document" | "workspace" | "comments" | "checklist" | "hugo";
  documentIds: string[];
  review: boolean;
};

// Only successful writes need to refresh the editor. Read tools have no effect.
const effects = new Map<string, DocumentToolCompletion["effect"]>([
  ["edit_document", "document"],
  ["create_article", "workspace"],
  ["rename_article", "workspace"],
  ["restore_article", "workspace"],
  ["delete_article", "workspace"],
  ["add_comment", "comments"],
  ["reply_to_comment", "comments"],
  ["resolve_comment", "comments"],
  ["delete_comment", "comments"],
  ["add_checklist_tasks", "checklist"],
  ["update_checklist_task", "checklist"],
  ["delete_checklist_task", "checklist"],
  ["update_hugo_metadata", "hugo"],
]);

export function extractToolTargetDocId(args: unknown, result: unknown) {
  for (const source of [result, args]) {
    const id = (source as { documentId?: unknown } | null)?.documentId;
    if (typeof id === "string" && id.trim()) return id;
  }
  return undefined;
}

export function documentToolCompletion(
  toolName: string,
  args: unknown,
  result: unknown,
): DocumentToolCompletion | null {
  const effect = effects.get(toolName);
  const receipt = result as {
    ok?: unknown;
    affectedDocumentIds?: unknown;
    review?: unknown;
  } | null;
  if (!effect || receipt?.ok !== true) return null;

  // A move can also change the article the passage came from.
  const target = extractToolTargetDocId(args, result);
  const documentIds = new Set<string>();
  if (target) documentIds.add(target);
  if (Array.isArray(receipt.affectedDocumentIds)) {
    for (const id of receipt.affectedDocumentIds) {
      if (typeof id === "string" && id.trim()) documentIds.add(id);
    }
  }

  return {
    effect,
    documentIds: [...documentIds],
    review:
      effect === "document" &&
      (receipt.review === true || (args as { review?: unknown } | null)?.review === true),
  };
}
