import { tool } from "ai";
import { z } from "zod";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { readHugoMeta, updateHugoMeta } from "@/lib/document/hugo-meta";
import {
  HUGO_FIELD_HINTS,
  hugoMetaPatchSchema,
  slugifyForHugo,
  type HugoMeta,
} from "@/lib/document/hugo-meta-schema";
import { readDocumentForHugoExport } from "@/lib/document/storage";
import { documentIdFor, type ToolSurface, withValidatedDocument } from "./document-tool-guard";

/**
 * Tools over the article's Hugo front matter (the Hugo panel in the top bar),
 * so the writer can ask the assistant to fill in the description, subtitle,
 * tagline and tags. Writes must keep their names in `document-tool-effects.ts` so
 * the editor refetches the panel when they finish.
 */

const HUGO_TOOLS_INSTRUCTIONS = [
  "Articles are published to the writer's Hugo blog. Each article's front matter (description, subtitle, tagline, tags, categories, popular, slug, date, draft) is stored with the article and written into the export; the title comes from the article title. Use read_hugo_metadata to see it and update_hugo_metadata to change it, always passing the target `documentId`.",
  "When asked to fill it in, read the document first and write in the writer's voice: plain, specific, no hype. Follow each field's hint exactly, especially the tagline length. Leave fields the writer already filled alone unless asked to rewrite them. Match the style of existing tags if the writer mentions any.",
  "Do not change slug or date once they are set unless the writer asks: they fix the post's URL and publish date. Only set draft to false when the writer says to publish.",
  "Do not claim a change unless the tool returned ok: true.",
].join(" ");

/** The model sees every field, with unset ones as null and what the export will use for them. */
function view(hugo: HugoMeta, title: string, docId: string) {
  return {
    documentId: docId,
    title,
    ...hugo,
    exportDefaults: {
      slug: hugo.slug ? undefined : `${slugifyForHugo(title, docId)} (pinned on first export)`,
      date: hugo.date ? undefined : "the time of first export (then pinned)",
    },
    hints: HUGO_FIELD_HINTS,
  };
}

async function withTitle(docId: string, run: (title: string, id: string) => Promise<object>) {
  return withValidatedDocument(docId, async (id) => {
    const article = await readDocumentForHugoExport(id);
    if (!article) throw new DocumentNotFoundError(id);
    return await run(article.title, id);
  });
}

export function buildHugoCapabilities(surface: ToolSurface = "app") {
  const documentIdSchema = documentIdFor(surface);
  const updateHugoInputSchema = hugoMetaPatchSchema
    .extend({
      documentId: documentIdSchema,
    })
    .refine(
      (input) => {
        const { documentId: _documentId, ...patch } = input;
        return Object.keys(patch).length > 0;
      },
      { message: "Pass at least one Hugo metadata field to update." },
    );

  const tools = {
    read_hugo_metadata: tool({
      description:
        "Read an article's Hugo front matter: description, subtitle, tagline, tags, categories, popular, draft, slug and date, with each field's writing hint.",
      inputSchema: z.object({ documentId: documentIdSchema }),
      execute: async ({ documentId }) =>
        withTitle(documentId, async (title, id) => ({
          ok: true as const,
          ...view(await readHugoMeta(id), title, id),
        })),
    }),
    update_hugo_metadata: tool({
      description:
        "Set one or more Hugo front matter fields on an article. Only the fields you pass change; pass an empty string (or [] for tags) to clear one. Returns the full updated front matter.",
      inputSchema: updateHugoInputSchema,
      execute: async ({ documentId, ...patch }, options) => {
        if (options?.abortSignal?.aborted) {
          return {
            ok: false as const,
            documentId,
            error: "Request was cancelled.",
          };
        }
        return withTitle(documentId, async (title, id) => ({
          ok: true as const,
          ...view(await updateHugoMeta(id, patch), title, id),
        }));
      },
    }),
  };
  return { tools, instructions: [HUGO_TOOLS_INSTRUCTIONS] };
}
