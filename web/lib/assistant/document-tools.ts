import { tool } from "ai";
import { z } from "zod";
import {
  addCommentForAssistant,
  deleteCommentForAssistant,
  editDocument,
  readCommentsForAssistant,
  readDocumentForAssistant,
  replyToCommentForAssistant,
  resolveCommentForAssistant,
} from "@/lib/document/agent-document";
import type { AssistantDocumentHandle } from "./types";

const editableBlockTypeSchema = z.enum(["p", "h1", "h2", "h3", "blockquote"]);
const inlineMarkSchema = z.enum([
  "bold",
  "italic",
  "underline",
  "strikethrough",
  "code",
  "highlight",
]);

const readDocumentInputSchema = z.object({});

const editDocumentInputSchema = z.object({
  baseRevision: z.string().trim().min(1),
  operations: z
    .array(
      z.discriminatedUnion("type", [
        z.object({
          type: z.literal("replace_text"),
          blockId: z.string().trim().min(1),
          expectedText: z.string(),
          newText: z.string(),
        }),
        z.object({
          type: z.literal("set_block_type"),
          blockId: z.string().trim().min(1),
          blockType: editableBlockTypeSchema,
        }),
        z.object({
          type: z.literal("apply_mark"),
          blockId: z.string().trim().min(1),
          from: z.number().int().min(0),
          to: z.number().int().min(0),
          mark: inlineMarkSchema,
        }),
        z.object({
          type: z.literal("set_link"),
          blockId: z.string().trim().min(1),
          text: z
            .string()
            .min(1)
            .describe("Exact substring within the block to wrap as a clickable hyperlink."),
          url: z
            .string()
            .trim()
            .min(1)
            .describe("Destination URL (http://, https://, mailto:, tel:, or relative /path)."),
          occurrence: z
            .number()
            .int()
            .min(1)
            .optional()
            .default(1)
            .describe(
              "1-based occurrence of text within the block when the substring appears multiple times.",
            ),
        }),
        z.object({
          type: z.literal("remove_link"),
          blockId: z.string().trim().min(1),
          text: z
            .string()
            .min(1)
            .describe("Exact linked substring within the block whose hyperlink should be removed."),
          occurrence: z
            .number()
            .int()
            .min(1)
            .optional()
            .default(1)
            .describe(
              "1-based occurrence of text within the block when the substring appears multiple times.",
            ),
        }),
        z.object({
          type: z.literal("insert_block"),
          index: z.number().int().min(0),
          blockType: editableBlockTypeSchema,
          text: z.string(),
        }),
        z.object({
          type: z.literal("delete_block"),
          blockId: z.string().trim().min(1),
        }),
        z.object({
          type: z.literal("split_block"),
          blockId: z.string().trim().min(1),
          at: z
            .number()
            .int()
            .positive()
            .optional()
            .describe(
              "Optional character offset to split at. Omit to split the block on all blank lines (\\n\\n) into separate blocks.",
            ),
        }),
      ]),
    )
    .min(1),
});

const readCommentsInputSchema = z.object({
  includeResolved: z
    .boolean()
    .optional()
    .default(false)
    .describe("Set true to include resolved comments in addition to open ones."),
});

const addCommentInputSchema = z.object({
  blockId: z
    .string()
    .trim()
    .min(1)
    .describe("Stable block ID from read_document containing the target text."),
  quotedText: z
    .string()
    .min(1)
    .describe(
      "Exact substring within that block to highlight and anchor the inline margin comment to.",
    ),
  occurrence: z
    .number()
    .int()
    .min(1)
    .optional()
    .default(1)
    .describe(
      "1-based occurrence of quotedText within the block when the substring appears multiple times.",
    ),
  comment: z
    .string()
    .trim()
    .min(1)
    .describe("The comment message to display in the margin bubble."),
});

const replyToCommentInputSchema = z.object({
  commentId: z
    .string()
    .trim()
    .min(1)
    .describe("ID of the existing comment thread from read_comments."),
  message: z
    .string()
    .trim()
    .min(1)
    .describe("Reply message to append to the comment thread."),
});

const commentIdInputSchema = z.object({
  commentId: z
    .string()
    .trim()
    .min(1)
    .describe("ID of the comment thread from read_comments or add_comment."),
});

const DOCUMENT_TOOLS_INSTRUCTIONS = [
  "The current document is available through tools.",
  "Use read_document to inspect the canonical document before making document-specific claims.",
  "Use edit_document to modify the document.",
  "Do not claim an edit was made unless edit_document returned ok: true.",
  "Use read_comments to inspect existing inline margin comments on the document.",
  "Use add_comment to leave an inline margin comment anchored to an exact quotedText substring inside a block from read_document (never invent a blockId or quotedText), reply_to_comment to respond inside an existing comment thread, resolve_comment to resolve a comment thread, and delete_comment to permanently remove a comment thread (including unanchored comments). Do not claim a comment was added, resolved, or deleted unless the tool returned ok: true. When both editing text and adding comments in the same task, finish text edits before adding comments so anchors stay attached to the final wording.",
  "Prefer semantic operations such as set_block_type, apply_mark, set_link, remove_link, insert_block, delete_block, and split_block using each block's stable id from read_document. To add clickable hyperlinks to text in a block, use set_link with the exact substring and URL (you can insert or update text first and then call set_link in the same or next edit_document call). If multiple sections or stanzas live inside one block separated by blank lines, use split_block before turning section titles into headings.",
  "When replacing text, copy the exact expectedText from read_document so conflicts are detected cleanly.",
].join(" ");

/**
 * Builds the per-document tool bundle exposed to the model.
 * The tools close over the current document handle so the assistant runtime
 * does not need to thread filenames through each tool invocation manually.
 */
export function buildDocumentTools(document: AssistantDocumentHandle) {
  return {
    read_document: tool({
      description:
        "Read the current document's blocks with their stable IDs, types (p, h1, h2, h3, blockquote, code_block, hr, etc.), plain text, and any existing hyperlinks.",
      inputSchema: readDocumentInputSchema,
      execute: async () =>
        readDocumentForAssistant(document.id, {
          temporary: document.temporary,
        }),
    }),
    edit_document: tool({
      description:
        "Apply atomic semantic document operations: replace_text, set_block_type (p/h1/h2/h3/blockquote), apply_mark (bold/italic/underline/strikethrough/code/highlight), set_link, remove_link, insert_block, delete_block, or split_block (split a block on blank lines or at an offset).",
      inputSchema: editDocumentInputSchema,
      execute: async (input) =>
        editDocument(document.id, input, {
          temporary: document.temporary,
        }),
    }),
    read_comments: tool({
      description:
        "Read the current document's inline margin comments, including each comment's id, status, anchored blockIds, live highlighted text, and full conversation thread.",
      inputSchema: readCommentsInputSchema,
      execute: async ({ includeResolved }) =>
        readCommentsForAssistant(document.id, {
          temporary: document.temporary,
          includeResolved,
        }),
    }),
    add_comment: tool({
      description:
        "Create a new Google Docs-style inline margin comment highlighted on an exact quoted substring within a block. Appears in the margin rail just like a user comment.",
      inputSchema: addCommentInputSchema,
      execute: async (input) =>
        addCommentForAssistant(document.id, input, {
          temporary: document.temporary,
        }),
    }),
    reply_to_comment: tool({
      description:
        "Reply to an existing inline margin comment thread on the current document by commentId.",
      inputSchema: replyToCommentInputSchema,
      execute: async ({ commentId, message }) =>
        replyToCommentForAssistant(document.id, commentId, message, {
          temporary: document.temporary,
        }),
    }),
    resolve_comment: tool({
      description:
        "Resolve an inline margin comment thread and remove its highlight mark from the document (works for both anchored and unanchored comments).",
      inputSchema: commentIdInputSchema,
      execute: async ({ commentId }) =>
        resolveCommentForAssistant(document.id, commentId, {
          temporary: document.temporary,
        }),
    }),
    delete_comment: tool({
      description:
        "Permanently delete an inline margin comment thread and remove its highlight mark from the document (works for both anchored and unanchored comments).",
      inputSchema: commentIdInputSchema,
      execute: async ({ commentId }) =>
        deleteCommentForAssistant(document.id, commentId, {
          temporary: document.temporary,
        }),
    }),
  };
}

/**
 * Returns the per-document tool bundle paired with its co-located prompt
 * instructions so sidebar tool availability and prompt guidance cannot drift.
 */
export function buildDocumentCapabilities(document: AssistantDocumentHandle) {
  return {
    tools: buildDocumentTools(document),
    instructions: [DOCUMENT_TOOLS_INSTRUCTIONS],
  };
}
