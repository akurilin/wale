import { withAuth } from "@/lib/auth/server";
import { isValidPlateDocumentInput } from "@/lib/document/plate-doc";
import {
  isValidDocumentId,
  readDocument,
  writeDocument,
} from "@/lib/document/storage";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { type NextRequest, NextResponse } from "next/server";

const INVALID_ID = NextResponse.json(
  { error: "Invalid document id." },
  { status: 400 },
);

/** Returns the raw Plate JSON document for the requested document ID. */
export const GET = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";
  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  try {
    const raw = await readDocument(id, { temporary: useTempStorage });
    return new NextResponse(raw, {
      headers: { "Content-Type": "application/json" },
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

/** Persists a full Plate document snapshot from the client. */
export const PUT = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";
  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  let body: { content?: unknown };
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

  try {
    await writeDocument(id, body.content, { temporary: useTempStorage });
    return NextResponse.json({ ok: true });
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
