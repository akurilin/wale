import type { UIMessage } from "ai";
import type { AssistantDocumentContext } from "./types";

const MAX_SIDEBAR_MESSAGES = 20;
const MAX_SIDEBAR_CONTEXT_CHARS = 6_000;

/**
 * Heading delimiting the highlighted passage inside comment prompts. Exported
 * so the deterministic mock model stays in sync with the real prompt format.
 */
export const HIGHLIGHTED_TEXT_HEADING = "Currently highlighted text:";

/**
 * Stable base identity and universal guardrails shared by every Wale surface
 * (sidebar chat and inline margin comments). Kept free of per-request dynamic
 * timestamps at the prefix so provider prompt caching can hit on the static
 * instructions block.
 */
function buildBasePrompt(modelId: string): string {
  return [
    "You are Wale, an AI writing assistant embedded in a document editor.",
    `You are running as the model "${modelId}", served through OpenRouter.`,
    "Help the user with their writing clearly, accurately, and concisely.",
    "Use the provided document context when it is relevant, and say when context is missing instead of inventing it.",
    "Only cite or insert URLs that came from the user, the current document, the sidebar conversation, or your web tool results—never invent URLs or placeholder links (such as `YOUR-USERNAME`).",
  ].join(" ");
}

function buildCurrentTimeNote(): string {
  // Rounded to the minute and placed after static tool guidance so prompt
  // prefixes stay cacheable across turns.
  const now = new Date();
  now.setSeconds(0, 0);
  return `Current time: ${now.toISOString()}`;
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
 * Builds the system prompt for the sidebar chat surface.
 * Capability instructions come directly from the mounted tool bundles so tool
 * availability and prompt guidance cannot drift apart.
 */
export function buildChatSystemPrompt({
  modelId,
  capabilityInstructions,
  documentContext,
}: {
  modelId: string;
  capabilityInstructions: ReadonlyArray<string>;
  documentContext?: AssistantDocumentContext;
}): string {
  const sections = [buildBasePrompt(modelId), ...capabilityInstructions];

  sections.push(buildCurrentTimeNote());

  if (documentContext) {
    sections.push("Document context:");
    if (documentContext.selectionText) {
      sections.push(`Current selection:\n${documentContext.selectionText}`);
    }
    if (documentContext.excerpt) {
      sections.push(`Document excerpt:\n${documentContext.excerpt}`);
    }
  }

  return sections.join("\n\n");
}

/**
 * Builds the system prompt for an inline margin comment ("Ask Wale") thread.
 * Shares Wale's base identity, URL safety rule, and cross-surface capability
 * instructions with the sidebar chat, while adding comment-scoped editing
 * guidance, the highlighted span, recent sidebar context, and the full essay.
 */
export function buildCommentSystemPrompt({
  modelId,
  capabilityInstructions,
  highlightedText,
  essayMarkdown,
  sidebarContext,
}: {
  modelId: string;
  capabilityInstructions: ReadonlyArray<string>;
  highlightedText: string;
  essayMarkdown: string;
  sidebarContext: string | null;
}): string {
  const sections = [
    buildBasePrompt(modelId),
    [
      "You are responding inside an inline margin comment (like Google Docs). Keep replies brief, thoughtful, and directly tied to the highlighted passage.",
      "When the writer asks you to rewrite, tighten, fix, rephrase, link, or modify the highlighted text, call the `replace_highlighted_text` tool with the exact replacement for that highlighted span (do not include surrounding unhighlighted text).",
      "In `replace_highlighted_text`, inline Markdown such as `[link text](https://example.com)`, `**bold**`, `*italic*`, and `` `code` `` is automatically converted into rich clickable links and formatting in the editor.",
      "When they are only asking a question or seeking feedback, answer concisely without calling the tool.",
    ].join(" "),
    ...capabilityInstructions,
    buildCurrentTimeNote(),
    `${HIGHLIGHTED_TEXT_HEADING}\n"""\n${highlightedText}\n"""`,
  ];

  if (sidebarContext) {
    sections.push(
      `Recent sidebar chat conversation for this document (the writer may reference details, links, or profiles discussed here):\n"""\n${sidebarContext}\n"""`,
    );
  }

  sections.push(`Full essay for context:\n"""\n${essayMarkdown}\n"""`);

  return sections.join("\n\n");
}
