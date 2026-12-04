import type { AssistantDocumentContext, AssistantMode } from "./types";

/**
 * Builds the shared assistant identity and operating constraints used for every
 * chat request. The model ID is the one actually serving this request, since
 * each document can pick a different OpenRouter model.
 */
const buildBaseChatPrompt = (modelId: string) =>
  [
    "You are Wale, an AI writing assistant embedded in a document editor.",
    `You are running as the model "${modelId}", served through OpenRouter.`,
    `The current time is ${new Date().toISOString()}.`,
    "Help the user with their writing clearly, accurately, and concisely.",
    "Use the provided document context when it is relevant, and say when context is missing instead of inventing it.",
  ].join(" ");

/**
 * Adds document-specific instructions and any focused editor context to the
 * base prompt. This keeps the tool guidance close to the context it depends on.
 */
const buildChatContextPrompt = (
  modelId: string,
  documentContext: AssistantDocumentContext | undefined,
  hasDocumentTools: boolean,
  hasWebTools: boolean,
) => {
  const sections = [buildBaseChatPrompt(modelId)];

  if (hasDocumentTools) {
    sections.push(
      [
        "The current document is available through tools.",
        "Use read_document to inspect the canonical document before making document-specific claims.",
        "Use edit_document to modify the document.",
        "Do not claim an edit was made unless edit_document returned ok: true.",
        "Use read_comments to inspect existing inline margin comments on the document.",
        "Use add_comment to leave an inline margin comment anchored to an exact quotedText substring inside a block from read_document (never invent a blockId or quotedText), reply_to_comment to respond inside an existing comment thread, resolve_comment to resolve a comment thread, and delete_comment to permanently remove a comment thread (including unanchored comments). Do not claim a comment was added, resolved, or deleted unless the tool returned ok: true. When both editing text and adding comments in the same task, finish text edits before adding comments so anchors stay attached to the final wording.",
        "Prefer semantic operations such as set_block_type, apply_mark, set_link, remove_link, insert_block, delete_block, and split_block using each block's stable id from read_document. To add clickable hyperlinks to text in a block, use set_link with the exact substring and URL (you can insert or update text first and then call set_link in the same or next edit_document call). If multiple sections or stanzas live inside one block separated by blank lines, use split_block before turning section titles into headings.",
        "When replacing text, copy the exact expectedText from read_document so conflicts are detected cleanly.",
      ].join(" "),
    );
  }

  if (hasWebTools) {
    sections.push(
      [
        "You also have live web research tools powered by Firecrawl: web_search (search the web), read_webpage (fetch any http/https page as clean Markdown along with its outgoing links), and map_website (discover subpages and URLs on a website).",
        "When the user asks you to inspect a webpage, GitHub profile, repository, documentation site, or look up online information, use these tools rather than guessing from memory. You can follow links returned by read_webpage or map_website in subsequent read_webpage calls to inspect deeper pages (such as individual repositories linked from a profile).",
        "Only cite or insert URLs that came from the user, the current document, or your web tool results—never invent URLs.",
      ].join(" "),
    );
  }

  if (!documentContext) {
    return sections.join("\n\n");
  }

  sections.push("Document context:");

  if (documentContext.selectionText) {
    sections.push(`Current selection:\n${documentContext.selectionText}`);
  }

  if (documentContext.excerpt) {
    sections.push(`Document excerpt:\n${documentContext.excerpt}`);
  }

  return sections.join("\n\n");
};

/**
 * Selects the prompt builder for the current assistant mode.
 * There is only one mode today, but the switch keeps future mode-specific
 * prompt logic from leaking into the route or runtime setup.
 */
export function buildSystemPrompt({
  mode,
  modelId,
  hasDocumentTools,
  hasWebTools = false,
  documentContext,
}: {
  mode: AssistantMode;
  modelId: string;
  hasDocumentTools: boolean;
  hasWebTools?: boolean;
  documentContext?: AssistantDocumentContext;
}) {
  switch (mode) {
    case "chat":
      return buildChatContextPrompt(
        modelId,
        documentContext,
        hasDocumentTools,
        hasWebTools,
      );
  }
}
