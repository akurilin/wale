import {
  assetStorage,
  extractAssetIdsFromDoc,
  getAssetsMetadataByIds,
} from "@/lib/assets/storage";
import type { AssetMetadata } from "@/lib/assets/types";
import type { ZipEntryInput } from "./export-zip";
import { getFootnotes, legacyFootnoteReplacements } from "./footnotes";
import { renderImportedHeader, type HugoLayout } from "./hugo-front-matter";
import type { FrozenHugoMeta } from "./hugo-meta";
import type { HugoMeta } from "./hugo-meta-schema";
import { getNodeText, isTextLeaf, type PlateValue } from "./plate-doc";
import { plateDocToMarkdown } from "./plate-to-markdown";

/** Escapes a string value for a TOML basic string (`"..."`). */
export function escapeTomlString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\r/g, "\\r")
    .replace(/\n/g, "\\n")
    .replace(/\t/g, "\\t");
}

/**
 * Builds TOML (`+++`) front matter matching `~/code/hugosite/archetypes/blog.md`,
 * filled from the article's stored Hugo metadata. Unset fields keep the
 * archetype's empty defaults so the file always has the same keys.
 */
export function buildHugoFrontMatter({
  title,
  hugo,
}: {
  title: string;
  hugo: HugoMeta & { date: string };
}): string {
  const str = (value: string | null) => `"${escapeTomlString(value ?? "")}"`;
  const tags = (hugo.tags ?? []).map(str).join(", ");
  return [
    "+++",
    `title = ${str(title.trim() || "Untitled")}`,
    `date = ${str(hugo.date)}`,
    `draft = ${hugo.draft}`,
    `description = ${str(hugo.description)}`,
    `subtitle = ${str(hugo.subtitle)}`,
    `tagline = ${str(hugo.tagline)}`,
    `tags = [${tags}]`,
    ...(hugo.categories === null ? [] : [`categories = [${hugo.categories.map(str).join(", ")}]`]),
    ...(hugo.popular === null ? [] : [`popular = ${hugo.popular}`]),
    "+++",
  ].join("\n");
}

function splitFilename(filename: string): { stem: string; ext: string } {
  const lastDot = filename.lastIndexOf(".");
  if (lastDot <= 0) return { stem: filename, ext: "" };
  return {
    stem: filename.slice(0, lastDot),
    ext: filename.slice(lastDot),
  };
}

/**
 * Deterministically assigns collision-free filenames for a set of assets once
 * so Markdown links and ZIP entries always match. When two assets share the
 * same base filename (e.g. two `screenshot.png` uploads), each colliding asset
 * gets a content-derived `-<sha8>` suffix so reordering images never renames files.
 */
export function buildUniqueAssetFilenames(
  assetIds: Iterable<string>,
  metadataMap: Map<string, AssetMetadata>,
): Map<string, string> {
  const uniqueIds = Array.from(new Set(assetIds)).filter((id) =>
    metadataMap.has(id),
  );

  // Count how many distinct assets share each raw filename.
  const filenameCounts = new Map<string, number>();
  for (const id of uniqueIds) {
    const meta = metadataMap.get(id)!;
    filenameCounts.set(meta.filename, (filenameCounts.get(meta.filename) ?? 0) + 1);
  }

  const assigned = new Map<string, string>();
  const usedNames = new Set<string>();

  for (const id of uniqueIds) {
    const meta = metadataMap.get(id)!;
    const { stem, ext } = splitFilename(meta.filename);
    const hasCollision = (filenameCounts.get(meta.filename) ?? 0) > 1;
    let candidate = hasCollision
      ? `${stem}-${meta.sha256.slice(0, 8)}${ext}`
      : meta.filename;

    // Secondary guard if two distinct asset IDs share both filename and sha256.
    if (usedNames.has(candidate)) {
      const idSuffix = id.replace(/^ast_/, "").slice(0, 6).toLowerCase();
      candidate = `${stem}-${meta.sha256.slice(0, 8)}-${idSuffix}${ext}`;
    }

    usedNames.add(candidate);
    assigned.set(id, candidate);
  }

  return assigned;
}

/**
 * Omits a leading `# H1` block when it duplicates the document title, because
 * `hugosite`'s `layouts/blog/single.html` renders `<h1>{{ .Title }}</h1>` from
 * front matter automatically.
 */
function stripDuplicateLeadingTitle(
  doc: PlateValue,
  title: string,
): PlateValue {
  if (doc.length === 0) return doc;
  const first = doc[0];
  if (first.type !== "h1") return doc;
  const headingText = getNodeText(first).trim().toLowerCase();
  const normalizedTitle = title.trim().toLowerCase();
  if (headingText.length > 0 && headingText === normalizedTitle) {
    return doc.slice(1);
  }
  return doc;
}

function prepareHugoFootnotes(doc: PlateValue): PlateValue {
  // Convert older superscripts on the export copy only, including mixed drafts.
  const replacements = legacyFootnoteReplacements(doc);
  const blocks = replacements.length ? structuredClone(doc) : doc;
  for (const { path, start, end, text } of replacements) {
    const leaf = blocks[path[0]].children[path[1]];
    if (isTextLeaf(leaf)) {
      leaf.text = leaf.text.slice(0, start) + text + leaf.text.slice(end);
    }
  }

  // Hugo renders its own <hr> and backlinks. Only strip redundant decoration
  // next to linked definitions at the end, preserving ordinary section breaks.
  const { definitions, numbers, noteBlocks } = getFootnotes(blocks);
  if (!numbers.size) return blocks;
  const linkedStarts = new Set(
    [...definitions].filter(([label]) => numbers.has(label))
      .map(([, note]) => note.marker.path[0]),
  );
  const omit = new Set<number>();
  let beforeNote = false;
  for (let i = blocks.length - 1; i >= 0; i--) {
    const block = blocks[i];
    if (noteBlocks.has(i)) {
      beforeNote = linkedStarts.has(i);
      continue;
    }
    if (block.type === "p" && !getNodeText(block).trim()) continue;
    const heading = /^h[1-6]$/.test(block.type) &&
      /^(?:notes|footnotes)$/i.test(getNodeText(block).trim());
    if (!beforeNote || (block.type !== "hr" && !heading)) break;
    omit.add(i);
  }
  return blocks.filter((_, index) => !omit.has(index));
}

export type HugoExportDoc = {
  layout?: HugoLayout | null;
  id: string;
  title: string;
  doc: PlateValue;
  /** Stored front matter with `slug` and `date` already frozen by the caller. */
  hugo: FrozenHugoMeta;
};

/** Both download formats and import validation use this exact serializer. */
export function renderHugoMarkdown(
  article: HugoExportDoc,
  filenameByAssetId = new Map<string, string>(),
): string {
  // Imported headings and footnote dividers are part of the authored Markdown.
  const bodyDoc = article.layout ? article.doc : prepareHugoFootnotes(
    stripDuplicateLeadingTitle(article.doc, article.title),
  );
  const markdownBody = plateDocToMarkdown(bodyDoc, {
    resolveImage: (img) => {
      const filename = filenameByAssetId.get(img.assetId);
      if (!filename) return null;
      return {
        src: filename,
        alt: img.alt,
        title: img.caption.trim() || undefined,
      };
    },
  });

  const frontMatter = article.layout
    ? renderImportedHeader(article.layout, article.title, article.hugo)
    : buildHugoFrontMatter(article);
  const markdown = markdownBody.trim().length > 0
    ? frontMatter + "\n\n" + markdownBody
    : frontMatter + "\n";
  if (article.layout?.trailingWhitespace !== undefined && markdownBody.trim()) {
    return markdown.trimEnd() + article.layout.trailingWhitespace;
  }
  return article.layout?.finalNewline === false ? markdown.trimEnd() : markdown;
}

/**
 * Generates streaming ZIP entries for a self-contained Hugo Leaf Bundle:
 *   `<slug>/index.md`
 *   `<slug>/<image-1>.png`
 *   `<slug>/<image-2>.jpg`
 *
 * Ready to unzip straight into `~/code/hugosite/content/blog/`.
 */
export async function* generateHugoBundleZipEntries(
  article: HugoExportDoc,
): AsyncGenerator<ZipEntryInput> {
  const { slug } = article.hugo;
  const referencedIds = Array.from(extractAssetIdsFromDoc(article.doc));
  const metadataMap = await getAssetsMetadataByIds(referencedIds);
  const filenameByAssetId = buildUniqueAssetFilenames(
    referencedIds,
    metadataMap,
  );

  const indexMd = renderHugoMarkdown(article, filenameByAssetId);
  yield {
    name: `${slug}/index.md`,
    content: indexMd,
    compression: "deflate",
  };

  for (const [assetId, filename] of filenameByAssetId) {
    const meta = metadataMap.get(assetId);
    if (!meta) continue;
    const bytes = await assetStorage.get(meta.sha256);
    if (!bytes) continue;
    yield {
      name: `${slug}/${filename}`,
      content: bytes,
      compression: "store",
    };
  }
}
