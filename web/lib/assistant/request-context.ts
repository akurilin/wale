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

export type RequestContextSkill = {
  command: string;
  prompt: string;
};

function buildCurrentTimeNote(now?: Date): string {
  // Rounded to the minute so rapid multi-step turns share the exact same value.
  const base =
    now && Number.isFinite(now.getTime()) ? now : new Date();
  const rounded = new Date(base.getTime());
  rounded.setSeconds(0, 0);
  return `Current time: ${rounded.toISOString()}`;
}

/**
 * Builds the request-only metadata block (timestamp + optional review mode,
 * invoked skill, selection, and excerpt) attached to a user turn instead of
 * the system prompt.
 */
export function buildRequestContextSuffix({
  documentContext,
  reviewMode,
  checklistTaskId,
  walkthrough,
  skill,
  now,
}: {
  documentContext?: RequestContextDocumentInfo;
  reviewMode?: boolean;
  /** Set when the message came from a checklist task's "Send to assistant". */
  checklistTaskId?: string;
  walkthrough?: string;
  /** Set when the user's message invokes a saved `/<command>` skill. */
  skill?: RequestContextSkill;
  now?: Date;
} = {}): string {
  const sections = [REQUEST_CONTEXT_HEADER, buildCurrentTimeNote(now)];

  if (reviewMode) {
    sections.push(
      'Review mode: The user submitted this message with "Review" (⌘↵) to inspect your edits as an interactive diff. Read the document and apply your suggested edits using `edit_document` with `review: true` so the user can accept or reject each change individually in the diff review UI—rather than only listing suggestions in chat.',
    );
  }

  if (checklistTaskId) {
    sections.push(
      `Checklist task: The user sent this message from their article checklist (task id ${JSON.stringify(checklistTaskId)}). Carry the task out. Once it is fully done, mark it complete with \`update_checklist_task\` (done: true); if you only got part of the way, leave it open and say what is left.`,
    );
  }

  if (walkthrough) sections.push(walkthrough);

  if (skill && skill.command && skill.prompt) {
    sections.push(
      `Invoked skill (/${skill.command}):\nFollow these skill instructions for this request (alongside any extra direction in the writer's message):\n"""\n${skill.prompt}\n"""`,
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
