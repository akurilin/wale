import { withAuth } from "@/lib/auth/server";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { getNodeText } from "@/lib/document/plate-doc";
import {
  getDocumentRevision,
  isValidDocumentId,
  listDocumentRevisions,
  readDocumentRevision,
  restoreDocumentRevision,
} from "@/lib/document/storage";
import { type NextRequest, NextResponse } from "next/server";

const INVALID_ID = NextResponse.json(
  { error: "Invalid document id." },
  { status: 400 },
);

function parseRevisionId(raw: unknown): number | null {
  const n = typeof raw === "number" ? raw : Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) return null;
  return n;
}

/**
 * Lists saved revisions for a document, or returns a single revision's full
 * content when `?revisionId=...` is provided.
 */
export const GET = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";
  const revisionIdParam = req.nextUrl.searchParams.get("revisionId");

  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  try {
    if (revisionIdParam !== null) {
      const revisionId = parseRevisionId(revisionIdParam);
      if (revisionId === null) {
        return NextResponse.json(
          { error: "Invalid revision id." },
          { status: 400 },
        );
      }

      const revision = await readDocumentRevision(id, revisionId, {
        temporary: useTempStorage,
      });
      if (!revision) {
        return NextResponse.json(
          { error: "Revision not found." },
          { status: 404 },
        );
      }

      const paragraphs = revision.doc
        .map((block) => getNodeText(block))
        .join("\n\n");

      return NextResponse.json({
        revision: {
          ...revision,
          text: paragraphs,
        },
      });
    }

    const revisions = await listDocumentRevisions(id, {
      temporary: useTempStorage,
    });
    return NextResponse.json({ revisions });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Failed to load revisions." },
      { status: 500 },
    );
  }
});

/** Restores a saved revision onto the active document (snapshotting current state first). */
export const POST = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";

  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  let body: { revisionId?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const revisionId = parseRevisionId(body.revisionId);
  if (revisionId === null) {
    return NextResponse.json(
      { error: "Invalid revision id." },
      { status: 400 },
    );
  }

  try {
    const doc = await restoreDocumentRevision(id, revisionId, {
      temporary: useTempStorage,
    });
    if (!doc) {
      return NextResponse.json(
        { error: "Revision not found." },
        { status: 404 },
      );
    }
    const revision = getDocumentRevision(doc);
    return NextResponse.json(
      { ok: true, doc, revision },
      {
        headers: {
          ETag: `"${revision}"`,
          "X-Document-Revision": revision,
          "Cache-Control": "no-store",
        },
      },
    );
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Failed to restore revision." },
      { status: 500 },
    );
  }
});
