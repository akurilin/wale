import { withAuth } from "@/lib/auth/server";
import { isValidPlateDocumentInput } from "@/lib/document/plate-doc";
import {
  getDocumentRevision,
  isValidDocumentId,
  readDocumentValue,
  writeDocument,
} from "@/lib/document/storage";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { type NextRequest, NextResponse } from "next/server";

const INVALID_ID = NextResponse.json(
  { error: "Invalid document id." },
  { status: 400 },
);

function revisionHeaders(revision: string): Record<string, string> {
  return {
    ETag: `"${revision}"`,
    "Cache-Control": "no-store",
  };
}

/** Returns the raw Plate JSON document for the requested document ID. */
export const GET = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";
  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  try {
    const doc = await readDocumentValue(id, { temporary: useTempStorage });
    const revision = getDocumentRevision(doc);
    return new NextResponse(JSON.stringify(doc), {
      headers: {
        "Content-Type": "application/json",
        ...revisionHeaders(revision),
      },
    });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to read document." },
      { status: 500 },
    );
  }
});

/**
 * Persists a full Plate document snapshot from the client with optimistic
 * concurrency control (`If-Match` header).
 */
export const PUT = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";
  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  let body: {
    content?: unknown;
    conflictOverride?: unknown;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!isValidPlateDocumentInput(body.content)) {
    return NextResponse.json(
      { error: "Invalid document content." },
      { status: 400 },
    );
  }

  const expectedRevision = req.headers.get("if-match")?.match(/^"([^"]+)"$/)?.[1];
  if (!expectedRevision) {
    return NextResponse.json(
      { error: "Missing If-Match revision precondition." },
      { status: 428 },
    );
  }

  const revisionReason =
    body.conflictOverride === true ? "conflict" : "autosave";

  try {
    const result = await writeDocument(id, body.content, {
      temporary: useTempStorage,
      expectedRevision,
      revisionReason,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error: "Document was modified elsewhere.",
          conflict: true,
          doc: result.currentDoc,
        },
        {
          status: 409,
          headers: revisionHeaders(result.currentRevision),
        },
      );
    }

    return NextResponse.json(
      { ok: true },
      { headers: revisionHeaders(result.revision) },
    );
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to write document." },
      { status: 500 },
    );
  }
});
