import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import { getAssetBinary } from "@/lib/assets/storage";
import { isValidAssetId } from "@/lib/assets/types";

export const runtime = "nodejs";

type RouteContext = {
  params: Promise<{ id: string }>;
};

/**
 * Serves an immutable image asset to the authenticated workspace owner.
 * Supports ETag/If-None-Match and long-lived private immutable caching.
 */
export const GET = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  if (!isValidAssetId(id)) {
    return NextResponse.json({ error: "Invalid asset ID." }, { status: 400 });
  }

  const asset = await getAssetBinary(id);
  if (!asset) {
    return NextResponse.json({ error: "Asset not found." }, { status: 404 });
  }

  const etag = `"${asset.meta.sha256}"`;
  const ifNoneMatch = req.headers.get("if-none-match");
  if (ifNoneMatch && ifNoneMatch.replace(/^W\//, "") === etag) {
    return new NextResponse(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": "private, max-age=31536000, immutable",
        "X-Content-Type-Options": "nosniff",
      },
    });
  }

  return new NextResponse(new Uint8Array(asset.data), {
    status: 200,
    headers: {
      "Content-Type": asset.meta.mimeType,
      "Content-Length": String(asset.data.byteLength),
      "Content-Disposition": `inline; filename="${asset.meta.filename}"`,
      "X-Content-Type-Options": "nosniff",
      ETag: etag,
      "Cache-Control": "private, max-age=31536000, immutable",
    },
  });
});
