import { NextResponse } from "next/server";
import {
  getReviewerSessionFromRequest,
  isAllowedMutationOrigin,
} from "@/lib/auth/session";
import { extractAssetIdsFromDoc, getAssetBinary } from "@/lib/assets/storage";
import { isValidAssetId } from "@/lib/assets/types";
import { SHARE_PRIVACY_HEADERS, shareJson } from "@/lib/share/server";
import { resolveReviewerShareView } from "@/lib/share/storage";

export const runtime = "nodejs";

type ShareAssetRouteContext = {
  params: Promise<{ token: string; id: string }>;
};

/**
 * Serves an image asset to an unauthenticated reviewer ONLY when:
 * 1. The share capability token is valid, active (not revoked), and its parent
 *    document is not soft-deleted; and
 * 2. The requested `assetId` appears in the calling reviewer's effective
 *    sanitized document (their own locked copy, or the live draft if unlocked).
 *
 * Strictly serves `Cache-Control: private, no-store` so revoking a share link
 * immediately cuts off access without stale browser caches.
 */
export async function GET(
  req: Request,
  context: ShareAssetRouteContext,
): Promise<Response> {
  if (!isAllowedMutationOrigin(req)) {
    return shareJson(
      { error: "Forbidden origin.", code: "forbidden_origin" },
      { status: 403 },
    );
  }

  const { token, id } = await context.params;
  if (!isValidAssetId(id)) {
    return shareJson({ error: "Asset not found." }, { status: 404 });
  }

  const reviewer = getReviewerSessionFromRequest(req);
  const view = await resolveReviewerShareView(token, reviewer?.reviewerId);
  if (!view) {
    return shareJson(
      {
        error: "This share link is no longer available.",
        code: "link_unavailable",
      },
      { status: 404 },
    );
  }

  const allowedIds = extractAssetIdsFromDoc(view.doc);
  if (!allowedIds.has(id)) {
    return shareJson({ error: "Asset not found." }, { status: 404 });
  }

  const asset = await getAssetBinary(id);
  if (!asset) {
    return shareJson({ error: "Asset not found." }, { status: 404 });
  }

  return new NextResponse(new Uint8Array(asset.data), {
    status: 200,
    headers: {
      ...SHARE_PRIVACY_HEADERS,
      "Content-Type": asset.meta.mimeType,
      "Content-Length": String(asset.data.byteLength),
      "Content-Disposition": `inline; filename="${asset.meta.filename}"`,
      "X-Content-Type-Options": "nosniff",
    },
  });
}
