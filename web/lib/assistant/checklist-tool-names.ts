/**
 * Client-safe names of the assistant tools that change the article checklist.
 * The editor refetches the checklist when one of these finishes.
 */
export const CHECKLIST_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  "add_checklist_tasks",
  "update_checklist_task",
  "delete_checklist_task",
]);
