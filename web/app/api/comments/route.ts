import { withAuth } from "@/lib/auth/server";
import {
  createComment,
  listComments,
} from "@/lib/document/comments";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { isValidDocumentId } from "@/lib/document/storage";
import { NextResponse } from "next/server";

/** Lists open (or all non-deleted) comments for a document (`?docId=...`). */
export const GET = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const docId = searchParams.get("docId");
  const temporary = searchParams.get("tmp") === "true";
  const includeResolved = searchParams.get("includeResolved") === "true";

  if (!docId || !isValidDocumentId(docId)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  try {
    const comments = await listComments(docId, { temporary, includeResolved });
    return NextResponse.json(
      { comments },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to list comments." },
      { status: 500 },
    );
  }
});

/** Creates a new comment thread anchored to a passage in a document. */
export const POST = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const temporary = searchParams.get("tmp") === "true";

  let body: {
    id?: string;
    docId?: string;
    quotedText?: string;
    initialMessage?: string;
  };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!body.docId || !isValidDocumentId(body.docId)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  if (!body.initialMessage || !body.initialMessage.trim()) {
    return NextResponse.json(
      { error: "Initial comment message is required." },
      { status: 400 },
    );
  }

  try {
    const comment = await createComment({
      id: body.id,
      docId: body.docId,
      quotedText: body.quotedText ?? "",
      initialMessage: body.initialMessage,
      temporary,
    });
    return NextResponse.json({ comment }, { status: 201 });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to create comment." },
      { status: 500 },
    );
  }
});
