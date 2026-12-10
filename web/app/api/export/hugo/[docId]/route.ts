import { NextResponse } from "next/server";
import { withReadAuth } from "@/lib/auth/server";
import { createStreamingZipStream } from "@/lib/document/export-zip";
import { extractAssetIdsFromDoc } from "@/lib/assets/storage";
import { generateHugoBundleZipEntries, renderHugoMarkdown } from "@/lib/document/hugo-export";
import { freezeHugoIdentity } from "@/lib/document/hugo-meta";
import {
  isValidDocumentId,
  readDocumentForHugoExport,
} from "@/lib/document/storage";

const BAD_REQUEST = 400;
const CONFLICT = 409;

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ docId: string }>;
};

/**
 * Downloads a single active article as a ready-to-drop Hugo Leaf Bundle ZIP
 * (`<slug>/index.md` with TOML front matter + co-located image files stored
 * uncompressed). Unzip directly into `content/blog/`.
 *
 * `?tz=America/New_York` is the writer's time zone, used for the post date
 * pinned on first export. Also reachable with the personal API token, so an
 * agent in the Hugo repo can pull the latest version itself.
 */
export const GET = withReadAuth(async (req: Request, context: RouteContext) => {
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

    const params = new URL(req.url).searchParams;
    const format = params.get("format") ?? "bundle";
    if (format !== "bundle" && format !== "markdown") {
      return NextResponse.json({ error: "Expected bundle or markdown." }, { status: BAD_REQUEST });
    }
    if (format === "markdown" && extractAssetIdsFromDoc(article.doc).size) {
      return NextResponse.json({ error: "Download the bundle to include images." }, { status: CONFLICT });
    }
    const timeZone = params.get("tz") ?? undefined;
    const hugo = await freezeHugoIdentity(docId, {
      title: article.title,
      timeZone,
    });
    const document = { ...article, hugo };
    if (format === "markdown") {
      return new Response(renderHugoMarkdown(document), {
        headers: {
          "Content-Type": "text/markdown; charset=utf-8",
          "Content-Disposition": `attachment; filename="${hugo.slug}.md"`,
          "Cache-Control": "no-store",
        },
      });
    }
    const stream = createStreamingZipStream(generateHugoBundleZipEntries(document));

    return new Response(stream, {
      status: 200,
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${hugo.slug}-hugo.zip"`,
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
