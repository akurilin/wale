import { NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import { isValidDocumentId } from "@/lib/document/storage";
import {
  countOpenFeedbackForDocument,
  isValidReviewerCopyId,
  readDocumentFeedbackPayload,
} from "@/lib/share/storage";

/**
 * Loads owner feedback review data for a document (`?docId=...`), or a fast
 * open-count summary when `?countOnly=true` is passed (for editor top-bar refresh).
 */
export const GET = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const docId = searchParams.get("docId");
  const countOnly = searchParams.get("countOnly") === "true";
  const reviewerParam = searchParams.get("reviewer");

  if (!docId || !isValidDocumentId(docId)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  if (countOnly) {
    try {
      const openCount = await countOpenFeedbackForDocument(docId);
      return NextResponse.json(
        { openCount },
        { headers: { "cache-control": "no-store" } },
      );
    } catch {
      return NextResponse.json(
        { error: "Failed to count feedback." },
        { status: 500 },
      );
    }
  }

  let selectedCopyId: string | null | undefined;
  if (reviewerParam === "all") {
    selectedCopyId = null;
  } else if (reviewerParam) {
    if (!isValidReviewerCopyId(reviewerParam)) {
      return NextResponse.json(
        { error: "Invalid reviewer copy id." },
        { status: 400 },
      );
    }
    selectedCopyId = reviewerParam;
  }

  try {
    const payload = await readDocumentFeedbackPayload(docId, {
      selectedCopyId,
    });
    if (!payload) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(payload, {
      headers: { "cache-control": "no-store" },
    });
  } catch {
    return NextResponse.json(
      { error: "Failed to load feedback." },
      { status: 500 },
    );
  }
});
