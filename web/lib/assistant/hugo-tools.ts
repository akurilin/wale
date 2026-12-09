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
import type { AssistantDocumentHandle } from "./types";

/**
 * Tools over the article's Hugo front matter (the Hugo panel in the top bar),
 * so the writer can ask the assistant to fill in the description, subtitle,
 * tagline and tags. Writes must keep their names in `hugo-tool-names.ts` so
 * the editor refetches the panel when they finish.
 */

const HUGO_TOOLS_INSTRUCTIONS = [
  "This article is published to the writer's Hugo blog. Its front matter (description, subtitle, tagline, tags, slug, date, draft) is stored with the article and written into the export; the title comes from the article title. Use read_hugo_metadata to see it and update_hugo_metadata to change it.",
  "When asked to fill it in, read the document first and write in the writer's voice: plain, specific, no hype. Follow each field's hint exactly, especially the tagline length. Leave fields the writer already filled alone unless asked to rewrite them. Match the style of existing tags if the writer mentions any.",
  "Do not change slug or date once they are set unless the writer asks: they fix the post's URL and publish date. Only set draft to false when the writer says to publish.",
  "Do not claim a change unless the tool returned ok: true.",
].join(" ");

/** The model sees every field, with unset ones as null and what the export will use for them. */
function view(hugo: HugoMeta, title: string, docId: string) {
  return {
    title,
    description: hugo.description ?? null,
    subtitle: hugo.subtitle ?? null,
    tagline: hugo.tagline ?? null,
    tags: hugo.tags ?? [],
    draft: hugo.draft ?? true,
    slug: hugo.slug ?? null,
    date: hugo.date ?? null,
    exportDefaults: {
      slug: hugo.slug ? undefined : `${slugifyForHugo(title, docId)} (pinned on first export)`,
      date: hugo.date ? undefined : "the time of first export (then pinned)",
    },
    hints: HUGO_FIELD_HINTS,
  };
}

async function withTitle(docId: string, run: (title: string) => Promise<object>) {
  try {
    const article = await readDocumentForHugoExport(docId);
    if (!article) throw new DocumentNotFoundError(docId);
    return await run(article.title);
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      return { ok: false as const, error: "Document not found." };
    }
    throw error;
  }
}

export function buildHugoCapabilities(document: AssistantDocumentHandle) {
  const tools = {
    read_hugo_metadata: tool({
      description:
        "Read the article's Hugo front matter: description, subtitle, tagline, tags, draft, slug and date, with each field's writing hint.",
      inputSchema: z.object({}),
      execute: async () =>
        withTitle(document.id, async (title) => ({
          ok: true as const,
          ...view(await readHugoMeta(document.id), title, document.id),
        })),
    }),
    update_hugo_metadata: tool({
      description:
        "Set one or more Hugo front matter fields. Only the fields you pass change; pass an empty string (or [] for tags) to clear one. Returns the full updated front matter.",
      inputSchema: hugoMetaPatchSchema.refine(
        (patch) => Object.keys(patch).length > 0,
        { message: "Pass at least one field." },
      ),
      execute: async (patch) =>
        withTitle(document.id, async (title) => ({
          ok: true as const,
          ...view(await updateHugoMeta(document.id, patch), title, document.id),
        })),
    }),
  };
  return { tools, instructions: [HUGO_TOOLS_INSTRUCTIONS] };
}
