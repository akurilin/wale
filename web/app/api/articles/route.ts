import { NextResponse } from "next/server";
import { withReadAuth } from "@/lib/auth/server";
import { listArticlesForApi } from "@/lib/document/storage";

/**
 * Lists every article for agents holding the personal API token, so they can
 * find an article's `id` by title or Hugo slug before downloading its bundle
 * from `/api/export/hugo/<id>`. Shape is documented in `/api/openapi.json`.
 */
export const GET = withReadAuth(async () => {
  try {
    return NextResponse.json({ articles: await listArticlesForApi() });
  } catch (err) {
    console.error("[api/articles] List failed:", err);
    return NextResponse.json(
      { error: "Failed to list articles." },
      { status: 500 },
    );
  }
});
