/**
 * Client-safe names of the assistant tools that change the article's Hugo
 * front matter. The editor refetches it when one of these finishes.
 */
export const HUGO_MUTATING_TOOLS: ReadonlySet<string> = new Set([
  "update_hugo_metadata",
]);
