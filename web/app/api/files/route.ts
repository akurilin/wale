import { withAuth } from "@/lib/auth/server";
import {
  createDocument,
  deleteDocument,
  isValidDocumentId,
  listDocuments,
  renameDocument,
} from "@/lib/document/storage";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { NextResponse } from "next/server";

/** Returns all documents (`{ id, title }`) in the requested namespace. */
export const GET = withAuth(async (req: Request) => {
  const useTempStorage = new URL(req.url).searchParams.get("tmp") === "true";

  try {
    const files = await listDocuments({ temporary: useTempStorage });
    return NextResponse.json({ files });
  } catch {
    return NextResponse.json(
      { error: "Failed to list documents." },
      { status: 500 },
    );
  }
});

/** Creates a new document with a random ID and optional title. */
export const POST = withAuth(async (req: Request) => {
  const useTempStorage = new URL(req.url).searchParams.get("tmp") === "true";

  let body: { title?: string } = {};
  try {
    body = await req.json();
  } catch {
    // Empty body is fine — defaults to "Untitled"
  }

  try {
    const file = await createDocument({
      title: body.title,
      temporary: useTempStorage,
    });
    return NextResponse.json({ file }, { status: 201 });
  } catch {
    return NextResponse.json(
      { error: "Failed to create document." },
      { status: 500 },
    );
  }
});

/** Renames a document's title by ID. Expects `{ id, title }`. */
export const PATCH = withAuth(async (req: Request) => {
  const useTempStorage = new URL(req.url).searchParams.get("tmp") === "true";

  let body: { id?: string; title?: string };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!body.id || !isValidDocumentId(body.id)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  if (!body.title || !body.title.trim()) {
    return NextResponse.json({ error: "Title is required." }, { status: 400 });
  }

  try {
    const file = await renameDocument(body.id, body.title, {
      temporary: useTempStorage,
    });
    return NextResponse.json({ ok: true, file });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to rename document." },
      { status: 500 },
    );
  }
});

/** Deletes a document by ID (`?id=...`). */
export const DELETE = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const useTempStorage = searchParams.get("tmp") === "true";

  if (!id || !isValidDocumentId(id)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  try {
    await deleteDocument(id, { temporary: useTempStorage });
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to delete document." },
      { status: 500 },
    );
  }
});
