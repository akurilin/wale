import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { isValidDocumentId } from "@/lib/document/storage";
import {
  getDocumentShareState,
  getOrCreateShareLink,
} from "@/lib/share/storage";

const createShareLinkSchema = z.object({
  docId: z.string().min(4).max(64),
  replace: z.boolean().optional(),
});

/** Reads the document's single-link sharing state (`?docId=...`). */
export const GET = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const docId = searchParams.get("docId");

  if (!docId || !isValidDocumentId(docId)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  try {
    const state = await getDocumentShareState(docId);
    return NextResponse.json(state, {
      headers: { "cache-control": "no-store" },
    });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Failed to load share link." },
      { status: 500 },
    );
  }
});

/**
 * Returns the document's single active review link, creating one if none
 * exists. Pass `{ replace: true }` to revoke any existing active link and mint
 * a fresh URL while preserving previously collected reviewer feedback.
 */
export const POST = withAuth(async (req: Request) => {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = createShareLinkSchema.safeParse(rawBody);
  if (!parsed.success || !isValidDocumentId(parsed.data.docId)) {
    return NextResponse.json(
      { error: "Invalid share link payload." },
      { status: 400 },
    );
  }

  try {
    const { link, created } = await getOrCreateShareLink({
      docId: parsed.data.docId,
      replace: parsed.data.replace ?? false,
    });

    return NextResponse.json(
      { link, created },
      { status: created ? 201 : 200, headers: { "cache-control": "no-store" } },
    );
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json(
        { error: "Document not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { error: "Failed to create share link." },
      { status: 500 },
    );
  }
});
