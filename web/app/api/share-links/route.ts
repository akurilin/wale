import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { isValidDocumentId } from "@/lib/document/storage";
import { createShareLink, listShareLinks } from "@/lib/share/storage";
import { MAX_LINK_LABEL_LENGTH } from "@/lib/share/types";

const createShareLinkSchema = z.object({
  docId: z.string().min(4).max(64),
  label: z.string().max(MAX_LINK_LABEL_LENGTH).optional(),
  expectedRevision: z.string().min(1).max(128).optional(),
});

/** Lists all share links for a document (`?docId=...`). */
export const GET = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const docId = searchParams.get("docId");
  const temporary = searchParams.get("tmp") === "true";

  if (!docId || !isValidDocumentId(docId)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: 400 });
  }

  try {
    const links = await listShareLinks(docId, { temporary });
    return NextResponse.json(
      { links },
      { headers: { "cache-control": "no-store" } },
    );
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to list share links." },
      { status: 500 },
    );
  }
});

/** Creates a frozen read-only share snapshot for a document. */
export const POST = withAuth(async (req: Request) => {
  const { searchParams } = new URL(req.url);
  const temporary = searchParams.get("tmp") === "true";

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
    const result = await createShareLink({
      docId: parsed.data.docId,
      label: parsed.data.label,
      expectedRevision: parsed.data.expectedRevision,
      temporary,
    });

    if (!result.ok) {
      return NextResponse.json(
        {
          error:
            "The document changed before the snapshot could be locked. Reload and try again.",
          conflict: true,
          currentRevision: result.currentRevision,
        },
        { status: 409 },
      );
    }

    return NextResponse.json(
      { link: result.link },
      { status: 201, headers: { "cache-control": "no-store" } },
    );
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to create share link." },
      { status: 500 },
    );
  }
});
