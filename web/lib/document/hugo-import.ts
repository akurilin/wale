import { createHash } from "node:crypto";
import { unzipSync } from "fflate";
import {
  extractAssetIdsFromDoc,
  prepareImageAsset,
  saveImageAsset,
} from "@/lib/assets/storage";
import { MAX_IMAGE_UPLOAD_BYTES } from "@/lib/assets/types";
import { getSql } from "@/lib/db/client";
import { renderHugoMarkdown } from "./hugo-export";
import { HugoImportError, parseHugoSource } from "./hugo-front-matter";
import { hugoColumns } from "./hugo-meta";
import { parseHugoReference } from "./hugo-reference";
import { parseMarkdownToPlate } from "./markdown-to-plate";
import { isValidPlateDocumentInput, normalizeDocument } from "./plate-doc";
import { generateDocumentId } from "./storage";

const MAX_BUNDLE_BYTES = 32 * 1024 * 1024;
const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
const SOURCE_PATH = /^content\/blog\/([a-z0-9]+(?:-[a-z0-9]+)*)(\/index)?\.md$/;

function unpackBundle(bytes: Uint8Array, slug: string) {
  const names = new Set<string>();
  let total = 0;
  try {
    return unzipSync(bytes, {
      filter({ name, originalSize }) {
        if (name === slug + "/") return false;
        const filename = name.slice(slug.length + 1);
        total += originalSize;
        if (
          !name.startsWith(slug + "/") ||
          !/^[^/\\]+$/.test(filename) ||
          names.has(name)
        ) {
          throw new HugoImportError(
            "Expected unique files under " + slug + "/.",
          );
        }
        if (total > MAX_BUNDLE_BYTES || originalSize > MAX_IMAGE_UPLOAD_BYTES) {
          throw new HugoImportError("Bundle exceeds the import size limit.");
        }
        names.add(name);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof HugoImportError) throw error;
    throw new HugoImportError("Invalid Hugo ZIP file.");
  }
}

// CommonMark link destinations cannot contain the spaces in Hugo shortcodes.
// Give the editor a clickable URL and keep the original syntax on the link.
function parseArticleBody(body: string, imageIds: Map<string, string>) {
  const references = new Map<string, { url: string; shortcode: string }>();
  const pattern = /\]\((\{\{< [^{}\n]+ >\}\})\)/g;
  const markdown = body.replace(pattern, (original, shortcode) => {
    const reference = parseHugoReference(shortcode);
    if (!reference) return original;
    const key = "#wale-hugo-ref-" + references.size;
    references.set(key, { url: reference.url, shortcode });
    return "](" + key + ")";
  });
  return normalizeDocument(
    parseMarkdownToPlate(markdown, { imageIds, references }).nodes,
  );
}

async function readSource(file: File, sourcePath: string) {
  const path = SOURCE_PATH.exec(sourcePath);
  if (!path)
    throw new HugoImportError(
      "Expected content/blog/<slug>.md or content/blog/<slug>/index.md.",
    );
  if (file.size > MAX_BUNDLE_BYTES)
    throw new HugoImportError("File exceeds the import size limit.");
  const slug = path[1];
  const bytes = new Uint8Array(await file.arrayBuffer());
  const entries = file.name.endsWith(".zip") ? unpackBundle(bytes, slug) : null;
  if (entries && !path[2])
    throw new HugoImportError("Use the bundle's index.md as sourcePath.");
  const index = slug + "/index.md";
  const markdown = entries ? entries[index] : bytes;
  if (!markdown || markdown.length > MAX_MARKDOWN_BYTES) {
    throw new HugoImportError("Expected a Markdown file up to 2 MiB.");
  }
  const source = Buffer.from(markdown).toString("utf8");
  if (!Buffer.from(source).equals(markdown) || source.includes("\0")) {
    throw new HugoImportError("Expected UTF-8 Markdown without null bytes.");
  }
  const parsed = parseHugoSource(source, slug);
  // Hash file contents in stable order so ZIP timestamps don't affect retries.
  const hash = createHash("sha256").update(markdown);
  const images = [];
  for (const name of Object.keys(entries ?? {}).sort()) {
    if (!entries || name === index) continue;
    const image = await prepareImageAsset(entries[name], name, "hugo");
    if (name !== slug + "/" + image.filename) {
      throw new HugoImportError(
        "Use the image filename " + image.filename + " for " + name,
      );
    }
    hash
      .update("\0" + name + "\0")
      .update(createHash("sha256").update(entries[name]).digest());
    images.push(image);
  }
  const imageIds = new Map(images.map((image) => [image.filename, image.id]));
  const doc = parseArticleBody(parsed.body, imageIds);
  if (!isValidPlateDocumentInput(doc))
    throw new HugoImportError("Unsupported article structure.");
  if (extractAssetIdsFromDoc(doc).size !== images.length) {
    throw new HugoImportError(
      "Each bundled image must appear in its own Markdown paragraph.",
    );
  }
  const article = { ...parsed, doc, id: generateDocumentId() };
  const filenames = new Map(images.map((image) => [image.id, image.filename]));
  const exported = renderHugoMarkdown(article, filenames);
  if (source !== exported) {
    const actual = exported.split("\n");
    const lines = source.split("\n");
    const index = lines.findIndex((line, i) => line !== actual[i]);
    const line = index < 0 ? lines.length + 1 : index + 1;
    throw new HugoImportError(
      "Markdown round trip differs at line " +
        line +
        ". Check formatting and unsupported syntax.",
    );
  }
  return { article, images, hash: hash.digest("hex") };
}

export async function importHugo(
  file: File,
  sourcePath: string,
  modifiedAt: string | null,
  dryRun: boolean,
) {
  const { article, images, hash } = await readSource(file, sourcePath);
  const { id, title, doc, hugo, layout } = article;
  const sql = getSql();
  return sql.begin(async (tx) => {
    const [existing] = await tx<
      { id: string; source_path: string; source_hash: string }[]
    >`
      select id, source_path, source_hash from documents
      where deleted_at is null and (source_path = ${sourcePath} or hugo_slug = ${hugo.slug})
      order by source_path = ${sourcePath} desc nulls last limit 1
    `;
    if (existing) {
      const same =
        existing.source_path === sourcePath && existing.source_hash === hash;
      return { status: same ? "skipped" : "conflict", documentId: existing.id };
    }
    if (dryRun) return { status: "would_create", documentId: null };

    // A failed image insert rolls back the article and its other assets too.
    const timestamp = tx`coalesce(${modifiedAt}::timestamptz, now())`;
    const [created] = await tx`
      insert into documents ${tx({
        id,
        title,
        doc: tx.json(doc as never),
        ...hugoColumns(hugo),
        hugo_layout: tx.json(layout),
        source_path: sourcePath,
        source_hash: hash,
        updated_at: timestamp,
        content_modified_at: timestamp,
      })}
      on conflict (source_path) where deleted_at is null do nothing returning id
    `;
    if (!created) return { status: "conflict", documentId: null };
    for (const image of images) await saveImageAsset(tx, image);
    return { status: "created", documentId: id };
  });
}
