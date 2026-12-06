import type { ModelMessage, UIMessage } from "ai";
import type { AssistantDocumentContext } from "./types";

const MAX_SIDEBAR_MESSAGES = 20;
const MAX_SIDEBAR_CONTEXT_CHARS = 6_000;

/**
 * Heading delimiting the highlighted passage inside comment prompts. Exported
 * so the deterministic mock model stays in sync with the real prompt format.
 */
export const HIGHLIGHTED_TEXT_HEADING = "Currently highlighted text:";

/**
 * Delimiter for per-request dynamic context (current time, editor selection,
 * excerpt) appended to the latest user message so the system prompt and prior
 * conversation history stay byte-identical for provider prompt caching.
 */
export const REQUEST_CONTEXT_HEADER = "[Request context]";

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

function buildCurrentTimeNote(now: Date = new Date()): string {
  // Rounded to the minute so rapid multi-step turns share the exact same value.
  const rounded = new Date(now.getTime());
  rounded.setSeconds(0, 0);
  return `Current time: ${rounded.toISOString()}`;
}

/**
 * Builds the request-only metadata block (timestamp + optional selection and
 * excerpt) appended to the latest user message instead of the system prompt.
 */
export function buildRequestContextSuffix({
  documentContext,
  now,
}: {
  documentContext?: AssistantDocumentContext;
  now?: Date;
} = {}): string {
  const sections = [REQUEST_CONTEXT_HEADER, buildCurrentTimeNote(now)];

  if (documentContext?.selectionText) {
    sections.push(`Current selection:\n${documentContext.selectionText}`);
  }
  if (documentContext?.excerpt) {
    sections.push(`Document excerpt:\n${documentContext.excerpt}`);
  }

  return sections.join("\n\n");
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

  const target = messages[lastUserIndex];
  if (target.role !== "user") return [...messages];

  const suffixPart = {
    type: "text" as const,
    text: `\n\n${requestContext}`,
  };

  const updatedUserMessage: ModelMessage =
    typeof target.content === "string"
      ? {
          ...target,
          content: [{ type: "text", text: target.content }, suffixPart],
        }
      : {
          ...target,
          content: [...target.content, suffixPart],
        };

  return messages.map((message, index) =>
    index === lastUserIndex ? updatedUserMessage : message,
  );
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
 * Builds the system prompt for an inline margin comment ("Ask Wale") thread.
 * Shares Wale's base identity, URL safety rule, and cross-surface capability
 * instructions with the sidebar chat, while adding comment-scoped editing
 * guidance, the highlighted span, recent sidebar context, and the budgeted
 * essay context.
 */
export function buildCommentSystemPrompt({
  modelId,
  capabilityInstructions,
  highlightedText,
  essayMarkdown,
  essayTruncated = false,
  sidebarContext,
}: {
  modelId: string;
  capabilityInstructions: ReadonlyArray<string>;
  highlightedText: string;
  essayMarkdown: string;
  essayTruncated?: boolean;
  sidebarContext: string | null;
}): string {
  const sections = [
    buildBasePrompt(modelId),
    [
      "You are responding inside an inline margin comment (like Google Docs). Keep replies brief, thoughtful, and directly tied to the highlighted passage.",
      "You have two editing paths when the writer explicitly asks you to edit, rewrite, tighten, fix, rephrase, link, cut, move, or merge text:",
      "1. If the change stays strictly inside the highlighted span, call `replace_highlighted_text` with the exact replacement for that highlighted span (do not include surrounding unhighlighted text). Inline Markdown such as `[link text](https://example.com)`, `**bold**`, `*italic*`, and `` `code` `` is automatically converted into rich clickable links and formatting.",
      "2. If the change needs to touch anything outside the highlighted span—such as merging text into an adjacent paragraph, fixing surrounding capitalization/punctuation/spacing, moving or deleting a block, or editing another part of the essay—call `read_document` and then `edit_document` (strongly preferring surgical `replace_substring`, `delete_block`, `insert_block`, `set_link`, etc. over full-block `replace_text`).",
      "Never mix `replace_highlighted_text` and `edit_document` in the same turn, and never claim an edit was made unless the tool returned `ok: true`.",
      "Never edit the document speculatively when the writer is asking a question, discussing an idea, seeking feedback, or when their intent is ambiguous—answer conversationally without calling any edit tool, and suggest wording in your reply if helpful.",
    ].join(" "),
    ...capabilityInstructions,
    `${HIGHLIGHTED_TEXT_HEADING}\n"""\n${highlightedText}\n"""`,
  ];

  if (sidebarContext) {
    sections.push(
      `Recent sidebar chat conversation for this document (the writer may reference details, links, or profiles discussed here):\n"""\n${sidebarContext}\n"""`,
    );
  }

  const essayHeading = essayTruncated
    ? "Essay context (excerpted around the highlighted passage to fit the model context window):"
    : "Full essay for context:";
  sections.push(`${essayHeading}\n"""\n${essayMarkdown}\n"""`);

  return sections.join("\n\n");
}
