import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import { createStreamingZipStream } from "@/lib/document/export-zip";
import {
  generateHugoBundleZipEntries,
  slugifyForHugo,
} from "@/lib/document/hugo-export";
import {
  isValidDocumentId,
  readDocumentForHugoExport,
} from "@/lib/document/storage";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ docId: string }>;
};

/**
 * Downloads a single active article as a ready-to-drop Hugo Leaf Bundle ZIP
 * (`<slug>/index.md` with TOML front matter + co-located image files stored
 * uncompressed). Unzip directly into `content/blog/`.
 */
export const GET = withAuth(async (_req: Request, context: RouteContext) => {
  try {
    const { docId } = await context.params;
    if (!isValidDocumentId(docId)) {
      return NextResponse.json(
        { error: "Invalid document ID." },
        { status: 400 },
      );
    }

    const article = await readDocumentForHugoExport(docId);
    if (!article) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }

    const slug = slugifyForHugo(article.title, article.id);
    const stream = createStreamingZipStream(
      generateHugoBundleZipEntries(article),
    );

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${slug}-hugo.zip"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (err) {
    console.error("[api/export/hugo] Export failed:", err);
    return NextResponse.json(
      { error: "Failed to export Hugo bundle." },
      { status: 500 },
    );
  }
});
