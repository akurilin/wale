import type { ModelMessage, UIMessage } from "ai";
import {
  buildRequestContextSuffix,
  REQUEST_CONTEXT_HEADER,
} from "./request-context";

export { buildRequestContextSuffix, REQUEST_CONTEXT_HEADER };

const MAX_SIDEBAR_MESSAGES = 20;
const MAX_SIDEBAR_CONTEXT_CHARS = 6_000;

/**
 * Heading delimiting the highlighted passage inside comment prompts. Exported
 * so the deterministic mock model stays in sync with the real prompt format.
 */
export const HIGHLIGHTED_TEXT_HEADING = "Currently highlighted text:";

/**
 * Line inside `[Request context]` (and inline comment dynamic instructions)
 * identifying the currently open article's documentId for explicit-ID tools.
 */
export const ACTIVE_DOCUMENT_ID_PREFIX = "Active article documentId: ";

/**
 * Stable base identity and universal guardrails shared by every Wale surface
 * (sidebar chat and inline margin comments). Kept completely free of dynamic
 * per-request values so provider prompt caching can hit across the system
 * prompt and conversation history.
 */
function buildBasePrompt(modelId: string): string {
  return [
    "You are Wale, an AI writing assistant embedded in a document editor.",
    `You are running as the model "${modelId}", served through OpenRouter.`,
    "Help the user with their writing clearly, accurately, and concisely.",
    "Never edit or modify the document text unless the user explicitly asks you to make edits. When the user is having a conversation, brainstorming, asking questions, or requesting feedback—or whenever it is unclear whether they want you to change the text—reply conversationally (suggesting wording in chat if helpful) without editing the document, and ask before making changes if unsure.",
    "Use the provided document context when it is relevant, and say when context is missing instead of inventing it.",
    "Only cite or insert URLs that came from the user, the current document, the sidebar conversation, or your web tool results—never invent URLs or placeholder links (such as `YOUR-USERNAME`).",
  ].join(" ");
}

/**
 * Appends a labeled suffix block as a trailing text part onto a single user
 * `ModelMessage` without mutating the input message.
 */
export function appendRequestContextToUserMessage(
  message: ModelMessage,
  suffix: string,
): ModelMessage {
  if (message.role !== "user" || !suffix) return message;

  const suffixPart = {
    type: "text" as const,
    text: `\n\n${suffix}`,
  };

  return typeof message.content === "string"
    ? {
        ...message,
        content: [{ type: "text", text: message.content }, suffixPart],
      }
    : {
        ...message,
        content: [...message.content, suffixPart],
      };
}

/**
 * Appends a labeled request-only context block onto the final user message in
 * the model-facing message array without mutating the input array or persisted
 * chat history.
 */
export function appendRequestContextToLastUserMessage(
  messages: ReadonlyArray<ModelMessage>,
  requestContext: string,
): ModelMessage[] {
  if (!requestContext) return [...messages];

  let lastUserIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserIndex = i;
      break;
    }
  }
  if (lastUserIndex === -1) return [...messages];

  return messages.map((message, index) =>
    index === lastUserIndex
      ? appendRequestContextToUserMessage(message, requestContext)
      : message,
  );
}

/**
 * Replays each user turn's frozen `[Request context]` onto its matching
 * `ModelMessage` so earlier turns stay byte-identical across multi-turn chats
 * for provider prompt caching. Falls back to `fallbackLatestContext` on the
 * final user message when no frozen entry was provided for it.
 */
export function applyRequestContextsToUserMessages({
  messages,
  uiMessages,
  requestContexts,
  fallbackLatestContext,
  activeDocumentId,
}: {
  messages: ReadonlyArray<ModelMessage>;
  uiMessages: ReadonlyArray<UIMessage>;
  requestContexts?: Readonly<Record<string, string>>;
  fallbackLatestContext: string;
  activeDocumentId?: string;
}): ModelMessage[] {
  const userUiIds = uiMessages
    .filter((message) => message.role === "user")
    .map((message) => message.id);

  let lastUserMessageIndex = -1;
  for (let i = messages.length - 1; i >= 0; i--) {
    if (messages[i].role === "user") {
      lastUserMessageIndex = i;
      break;
    }
  }
  if (lastUserMessageIndex === -1) return [...messages];

  const activeDocLine = activeDocumentId
    ? `${ACTIVE_DOCUMENT_ID_PREFIX}${activeDocumentId}`
    : undefined;

  let userTurnIndex = 0;
  return messages.map((message, index) => {
    if (message.role !== "user") return message;
    const uiId = userUiIds[userTurnIndex];
    userTurnIndex += 1;

    const frozen = uiId ? requestContexts?.[uiId]?.trim() : undefined;
    const baseContext =
      frozen ||
      (index === lastUserMessageIndex ? fallbackLatestContext : undefined);

    let contextToAttach = baseContext;
    if (activeDocLine) {
      if (!contextToAttach) {
        contextToAttach = `${REQUEST_CONTEXT_HEADER}\n\n${activeDocLine}`;
      } else if (!contextToAttach.includes(ACTIVE_DOCUMENT_ID_PREFIX)) {
        contextToAttach = `${contextToAttach}\n\n${activeDocLine}`;
      }
    }

    return contextToAttach
      ? appendRequestContextToUserMessage(message, contextToAttach)
      : message;
  });
}

function extractUIMessageText(message: UIMessage): string {
  return message.parts
    .filter(
      (part): part is Extract<UIMessage["parts"][number], { type: "text" }> =>
        part.type === "text" && typeof part.text === "string",
    )
    .map((part) => part.text.trim())
    .filter((text) => text.length > 0)
    .join("\n");
}

/**
 * Formats the active branch of a document's sidebar chat session into a
 * bounded plain-text transcript for inline comment context. Lives here (server
 * only) so client components importing `chat-session.ts` don't pull prompt code.
 */
export function formatSidebarChatContext(messages: UIMessage[]): string | null {
  const recent = messages
    .filter((m) => m.role === "user" || m.role === "assistant")
    .slice(-MAX_SIDEBAR_MESSAGES);

  const lines: string[] = [];
  for (const message of recent) {
    const text = extractUIMessageText(message);
    if (!text) continue;
    const speaker = message.role === "user" ? "User" : "Wale";
    lines.push(`${speaker}: ${text}`);
  }

  if (lines.length === 0) return null;

  const joined = lines.join("\n\n");
  if (joined.length <= MAX_SIDEBAR_CONTEXT_CHARS) {
    return joined;
  }

  return `...[earlier messages omitted]\n\n${joined.slice(-MAX_SIDEBAR_CONTEXT_CHARS)}`;
}

/**
 * Builds the static system prompt for the sidebar chat surface.
 * Capability instructions come directly from the mounted tool bundles so tool
 * availability and prompt guidance cannot drift apart. Per-request values
 * (timestamp, editor selection, excerpt) are appended to the latest user
 * message via `buildRequestContextSuffix` so provider prompt caches can reuse
 * both instructions and conversation history across turns.
 */
export function buildChatSystemPrompt({
  modelId,
  capabilityInstructions,
}: {
  modelId: string;
  capabilityInstructions: ReadonlyArray<string>;
}): string {
  return [buildBasePrompt(modelId), ...capabilityInstructions].join("\n\n");
}

/**
 * Builds the inline margin comment system prompt split into a cacheable static
 * instruction block (base rules + comment policy + capability instructions)
 * and a per-comment dynamic block (highlighted span + sidebar context + essay).
 */
export function buildCommentSystemPromptParts({
  modelId,
  capabilityInstructions,
  activeDocumentId,
  highlightedText,
  essayMarkdown,
  essayTruncated = false,
  sidebarContext,
}: {
  modelId: string;
  capabilityInstructions: ReadonlyArray<string>;
  activeDocumentId?: string;
  highlightedText: string;
  essayMarkdown: string;
  essayTruncated?: boolean;
  sidebarContext: string | null;
}): {
  staticInstructions: string;
  dynamicInstructions: string;
} {
  const staticInstructions = [
    buildBasePrompt(modelId),
    [
      "You are responding inside an inline margin comment (like Google Docs). Keep replies brief and thoughtful.",
      "Treat the highlighted span as an anchor and starting point—not a hard editing boundary. Writers often highlight a single word, phrase, or sentence as a convenient place to leave a comment even when the best edit naturally spills into surrounding sentences, transitions, adjacent paragraphs, or other parts of the essay.",
      "When the writer explicitly asks you to edit, rewrite, tighten, fix, rephrase, link, cut, move, or merge text, never awkwardly contort prose just to stay inside the highlighted span—you are completely free to edit outside the selection whenever that produces a better or more natural result. Choose whichever of these two editing paths fits best:",
      "1. Use `read_document` and then `edit_document` (passing the Active article documentId) whenever a cleaner or more complete edit touches anything outside the highlighted span—such as smoothing surrounding sentences or transitions, fixing adjacent capitalization/punctuation/spacing, merging/splitting/moving/deleting blocks, or making related updates elsewhere in the document (preferring targeted `replace_substring`, `delete_block`, `insert_block`, `insert_markdown`, `set_link`, etc. over full-block `replace_text`). On long manuscripts, pass `blockIds` or `startIndex`/`limit` to `read_document` instead of reading the whole document; after `edit_document` succeeds, do not call `read_document` again just to verify your edit (`edit_document` already returns `updatedBlocks` and the new `revision`).",
      "2. Use `replace_highlighted_text` when the edit naturally stays strictly inside the highlighted span, passing only the exact replacement for that span (do not include surrounding unhighlighted text). Inline Markdown such as `[link text](https://example.com)`, `**bold**`, `*italic*`, and `` `code` `` is automatically converted into rich clickable links and formatting.",
      "Never mix `replace_highlighted_text` and `edit_document` in the same turn, and never claim an edit was made unless the tool returned `ok: true`.",
      "Never edit the document speculatively when the writer is asking a question, discussing an idea, seeking feedback, or when their intent is ambiguous—answer conversationally without calling any edit tool, and suggest wording in your reply if helpful.",
    ].join(" "),
    ...capabilityInstructions,
  ].join("\n\n");

  const dynamicSections = [
    ...(activeDocumentId
      ? [`${ACTIVE_DOCUMENT_ID_PREFIX}${activeDocumentId}`]
      : []),
    `${HIGHLIGHTED_TEXT_HEADING}\n"""\n${highlightedText}\n"""`,
  ];

  if (sidebarContext) {
    dynamicSections.push(
      `Recent sidebar chat conversation for this document (the writer may reference details, links, or profiles discussed here):\n"""\n${sidebarContext}\n"""`,
    );
  }

  const essayHeading = essayTruncated
    ? "Essay context (excerpted around the highlighted passage to fit the model context window):"
    : "Full essay for context:";
  dynamicSections.push(`${essayHeading}\n"""\n${essayMarkdown}\n"""`);

  return {
    staticInstructions,
    dynamicInstructions: dynamicSections.join("\n\n"),
  };
}

/**
 * Builds the combined system prompt string for an inline margin comment
 * ("Ask Wale") thread.
 */
export function buildCommentSystemPrompt(
  params: Parameters<typeof buildCommentSystemPromptParts>[0],
): string {
  const { staticInstructions, dynamicInstructions } =
    buildCommentSystemPromptParts(params);
  return `${staticInstructions}\n\n${dynamicInstructions}`;
}
