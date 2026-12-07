import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import {
  assetStorage,
  extractAssetIdsFromDoc,
  getAssetsMetadataByIds,
} from "@/lib/assets/storage";
import {
  createStreamingZipStream,
  type ZipEntryInput,
} from "@/lib/document/export-zip";
import { buildUniqueAssetFilenames } from "@/lib/document/hugo-export";
import { plateDocToMarkdown } from "@/lib/document/plate-to-markdown";
import {
  listActiveDocumentIdsForExport,
  readDocumentForBackupExport,
  readDocumentForHugoExport,
} from "@/lib/document/storage";

export const runtime = "nodejs";

function slugifyTitle(title: string): string {
  const slug = title
    .normalize("NFKD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "untitled";
}

async function* generateWorkspaceBackupEntries(): AsyncGenerator<ZipEntryInput> {
  const docIds = await listActiveDocumentIdsForExport();

  // Pass 1: discover every asset referenced across active documents so we can
  // assign deterministic archive paths once before streaming Markdown & binaries.
  const allReferencedAssetIds = new Set<string>();
  const docAssetIds = new Map<string, Set<string>>();

  // Read documents one at a time while emitting raw JSON + Markdown? To resolve
  // `../assets/<filename>` in Markdown deterministically without buffering all
  // documents in memory, we stream each doc once after resolving asset filenames
  // from a lightweight metadata scan.
  const loadedDocsMeta: Array<{ id: string; assetIds: Set<string> }> = [];
  for (const id of docIds) {
    const doc = await readDocumentForHugoExport(id);
    if (!doc) continue;
    const refs = extractAssetIdsFromDoc(doc.doc);
    docAssetIds.set(id, refs);
    for (const assetId of refs) {
      allReferencedAssetIds.add(assetId);
    }
    loadedDocsMeta.push({ id, assetIds: refs });
  }

  const assetMetaMap = await getAssetsMetadataByIds(allReferencedAssetIds);
  const archiveNameByAssetId = buildUniqueAssetFilenames(
    allReferencedAssetIds,
    assetMetaMap,
  );

  const manifestDocs: Array<{
    id: string;
    title: string;
    markdownPath: string;
    rawPath: string;
    assetIds: string[];
    updatedAt: string;
  }> = [];

  for (const { id } of loadedDocsMeta) {
    const doc = await readDocumentForBackupExport(id);
    if (!doc) continue;

    const base = `${slugifyTitle(doc.title)}-${doc.id}`;
    const markdownPath = `markdown/${base}.md`;
    const rawPath = `raw/${base}.json`;
    const refs = Array.from(docAssetIds.get(id) ?? []);

    yield {
      name: markdownPath,
      content: plateDocToMarkdown(doc.doc, {
        title: doc.title,
        resolveImage: (img) => {
          const archiveName = archiveNameByAssetId.get(img.assetId);
          if (!archiveName) return null;
          return {
            src: `../assets/${archiveName}`,
            alt: img.alt,
            title: img.caption.trim() || undefined,
          };
        },
      }),
      compression: "deflate",
    };

    yield {
      name: rawPath,
      content: JSON.stringify(doc, null, 2),
      compression: "deflate",
    };

    manifestDocs.push({
      id: doc.id,
      title: doc.title,
      markdownPath,
      rawPath,
      assetIds: refs,
      updatedAt: doc.updatedAt,
    });
  }

  const manifestAssets: Array<{
    id: string;
    filename: string;
    archivePath: string;
    mimeType: string;
    width: number;
    height: number;
    byteSize: number;
    sha256: string;
  }> = [];

  for (const [assetId, archiveName] of archiveNameByAssetId) {
    const meta = assetMetaMap.get(assetId);
    if (!meta) continue;
    const bytes = await assetStorage.get(meta.sha256);
    if (!bytes) continue;

    const archivePath = `assets/${archiveName}`;
    yield {
      name: archivePath,
      content: bytes,
      compression: "store",
    };

    manifestAssets.push({
      id: meta.id,
      filename: meta.filename,
      archivePath,
      mimeType: meta.mimeType,
      width: meta.width,
      height: meta.height,
      byteSize: meta.byteSize,
      sha256: meta.sha256,
    });
  }

  yield {
    name: "manifest.json",
    content: JSON.stringify(
      {
        exportedAt: new Date().toISOString(),
        documentCount: manifestDocs.length,
        assetCount: manifestAssets.length,
        documents: manifestDocs,
        assets: manifestAssets,
      },
      null,
      2,
    ),
    compression: "deflate",
  };
}

/**
 * Streams a ZIP backup archive containing every active document as both
 * readable Markdown (`markdown/*.md`) and lossless JSON (`raw/*.json`,
 * including comments and chat history), every referenced image asset
 * (`assets/*`, stored uncompressed), and a `manifest.json` mapping.
 */
export const GET = withAuth(async () => {
  try {
    const stream = createStreamingZipStream(generateWorkspaceBackupEntries());
    const dateStamp = new Date().toISOString().slice(0, 10);

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="wale-backup-${dateStamp}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[api/export] Backup export failed:", err);
    return NextResponse.json(
      { error: "Failed to export documents." },
      { status: 500 },
    );
  }
});
