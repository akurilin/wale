import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import {
  deleteReviewerCopy,
  isValidReviewerCopyId,
} from "@/lib/share/storage";

type RouteContext = {
  params: Promise<{ id: string }>;
};

/** Permanently deletes an individual reviewer's copy and all of their comments. */
export const DELETE = withAuth(async (_req: Request, context: RouteContext) => {
  const { id } = await context.params;

  if (!isValidReviewerCopyId(id)) {
    return NextResponse.json(
      { error: "Invalid reviewer copy id." },
      { status: 400 },
    );
  }

  try {
    const deleted = await deleteReviewerCopy(id);
    if (!deleted) {
      return NextResponse.json(
        { error: "Reviewer copy not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { ok: true },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Failed to delete reviewer copy." },
      { status: 500 },
    );
  }
});
