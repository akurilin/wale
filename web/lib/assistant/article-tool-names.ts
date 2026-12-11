/**
 * Client-safe names of the assistant tools that create, rename, or delete
 * articles in the workspace. The editor refreshes the document list when one
 * of these succeeds.
 */
export const WORKSPACE_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  "create_article",
  "rename_article",
  "restore_article",
  "delete_article",
]);
