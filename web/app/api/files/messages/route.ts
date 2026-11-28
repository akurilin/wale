import {
  isValidDocumentId,
  readDocumentMessages,
  writeDocumentMessages,
} from "@/lib/document/storage";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { NextResponse } from "next/server";

const INVALID_ID = NextResponse.json(
  { error: "Invalid document id." },
  { status: 400 },
);

/** Returns persisted chat messages for a document. */
export async function GET(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const useTempStorage = searchParams.get("tmp") === "true";

  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  try {
    const messages = await readDocumentMessages(id, {
      temporary: useTempStorage,
    });
    return NextResponse.json({ messages });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to read messages." },
      { status: 500 },
    );
  }
}

/** Persists chat messages for a document. */
export async function PUT(req: Request) {
  const { searchParams } = new URL(req.url);
  const id = searchParams.get("id");
  const useTempStorage = searchParams.get("tmp") === "true";

  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  let body: { messages?: unknown };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  if (!Array.isArray(body.messages)) {
    return NextResponse.json(
      { error: "messages must be an array." },
      { status: 400 },
    );
  }

  try {
    await writeDocumentMessages(id, body.messages, {
      temporary: useTempStorage,
    });
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to write messages." },
      { status: 500 },
    );
  }
}
