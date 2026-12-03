import { withAuth } from "@/lib/auth/server";
import { buildZipBuffer, type ZipEntryInput } from "@/lib/document/export-zip";
import { plateDocToMarkdown } from "@/lib/document/plate-to-markdown";
import { listDocumentsForExport } from "@/lib/document/storage";
import { type NextRequest, NextResponse } from "next/server";

function slugifyTitle(title: string): string {
  const slug = title
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 60);
  return slug || "untitled";
}

/**
 * Downloads a zip archive containing every active document as both readable
 * Markdown (`markdown/*.md`) and lossless JSON (`raw/*.json`, including
 * comments and chat history) plus a `manifest.json`.
 */
export const GET = withAuth(async (req: NextRequest) => {
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";

  try {
    const docs = await listDocumentsForExport({ temporary: useTempStorage });
    const entries: ZipEntryInput[] = [];
    const manifestDocs: Array<{
      id: string;
      title: string;
      markdownPath: string;
      rawPath: string;
      updatedAt: string;
    }> = [];

    for (const doc of docs) {
      const base = `${slugifyTitle(doc.title)}-${doc.id}`;
      const markdownPath = `markdown/${base}.md`;
      const rawPath = `raw/${base}.json`;

      entries.push({
        name: markdownPath,
        content: plateDocToMarkdown(doc.doc, doc.title),
      });
      entries.push({
        name: rawPath,
        content: JSON.stringify(doc, null, 2),
      });

      manifestDocs.push({
        id: doc.id,
        title: doc.title,
        markdownPath,
        rawPath,
        updatedAt: doc.updatedAt,
      });
    }

    entries.push({
      name: "manifest.json",
      content: JSON.stringify(
        {
          exportedAt: new Date().toISOString(),
          documentCount: docs.length,
          documents: manifestDocs,
        },
        null,
        2,
      ),
    });

    const zip = buildZipBuffer(entries);
    const dateStamp = new Date().toISOString().slice(0, 10);

    return new NextResponse(new Uint8Array(zip), {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="wale-backup-${dateStamp}.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to export documents." },
      { status: 500 },
    );
  }
});
