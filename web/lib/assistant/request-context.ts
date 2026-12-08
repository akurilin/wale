/**
 * Client- and server-safe helpers for per-turn request context blocks.
 *
 * Freezing each user turn's `[Request context]` (rounded timestamp, optional
 * review-mode directive, editor selection, excerpt) and replaying it verbatim
 * on later turns keeps prior conversation history byte-identical so provider
 * prompt caches actually hit across turns.
 */
export const REQUEST_CONTEXT_HEADER = "[Request context]";

export type RequestContextDocumentInfo = {
  selectionText?: string;
  excerpt?: string;
};

function buildCurrentTimeNote(now: Date = new Date()): string {
  // Rounded to the minute so rapid multi-step turns share the exact same value.
  const rounded = new Date(now.getTime());
  rounded.setSeconds(0, 0);
  return `Current time: ${rounded.toISOString()}`;
}

/**
 * Builds the request-only metadata block (timestamp + optional review mode,
 * selection, and excerpt) attached to a user turn instead of the system prompt.
 */
export function buildRequestContextSuffix({
  documentContext,
  reviewMode,
  now,
}: {
  documentContext?: RequestContextDocumentInfo;
  reviewMode?: boolean;
  now?: Date;
} = {}): string {
  const sections = [REQUEST_CONTEXT_HEADER, buildCurrentTimeNote(now)];

  if (reviewMode) {
    sections.push(
      'Review mode: The user submitted this message with "Review" (⌘↵) to inspect your edits as an interactive diff. Read the document and apply your suggested edits using `edit_document` with `review: true` so the user can accept or reject each change individually in the diff review UI—rather than only listing suggestions in chat.',
    );
  }

  if (documentContext?.selectionText) {
    sections.push(`Current selection:\n${documentContext.selectionText}`);
  }
  if (documentContext?.excerpt) {
    sections.push(`Document excerpt:\n${documentContext.excerpt}`);
  }

  return sections.join("\n\n");
}
