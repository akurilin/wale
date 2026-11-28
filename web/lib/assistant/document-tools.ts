import { tool } from "ai";
import { z } from "zod";
import {
  editDocument,
  readDocumentForAssistant,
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

/**
 * Builds the per-document tool bundle exposed to the model.
 * The tools close over the current document handle so the assistant runtime
 * does not need to thread filenames through each tool invocation manually.
 */
export function buildDocumentTools(document: AssistantDocumentHandle) {
  return {
    read_document: tool({
      description:
        "Read the current document's blocks with their stable IDs, types (p, h1, h2, h3, blockquote, code_block, hr, etc.), and plain text.",
      inputSchema: readDocumentInputSchema,
      execute: async () =>
        readDocumentForAssistant(document.id, {
          temporary: document.temporary,
        }),
    }),
    edit_document: tool({
      description:
        "Apply atomic semantic document operations: replace_text, set_block_type (p/h1/h2/h3/blockquote), apply_mark (bold/italic/underline/strikethrough/code/highlight), insert_block, delete_block, or split_block (split a block on blank lines or at an offset).",
      inputSchema: editDocumentInputSchema,
      execute: async (input) =>
        editDocument(document.id, input, {
          temporary: document.temporary,
        }),
    }),
  };
}
