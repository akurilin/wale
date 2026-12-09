import { type NextRequest, NextResponse } from "next/server";
import { withAuth } from "@/lib/auth/server";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { readHugoMeta, updateHugoMeta } from "@/lib/document/hugo-meta";
import { hugoMetaPatchSchema } from "@/lib/document/hugo-meta-schema";
import { isValidDocumentId } from "@/lib/document/storage";

const BAD_REQUEST = 400;
const NOT_FOUND = 404;

function notFound() {
  return NextResponse.json({ error: "Document not found." }, { status: NOT_FOUND });
}

/** The editor refetches after an export pins the slug/date or the assistant edits a field. */
export const GET = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  if (!id || !isValidDocumentId(id)) {
    return NextResponse.json({ error: "Invalid document id." }, { status: BAD_REQUEST });
  }
  try {
    return NextResponse.json({ hugo: await readHugoMeta(id) });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) return notFound();
    throw error;
  }
});

/** Saves only the fields in the body; `""`, `[]` or `null` clears one. */
export const PATCH = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const patch = hugoMetaPatchSchema.safeParse(await req.json().catch(() => null));
  if (!id || !isValidDocumentId(id) || !patch.success) {
    return NextResponse.json(
      { error: patch.error?.issues[0]?.message ?? "Invalid Hugo metadata update." },
      { status: BAD_REQUEST },
    );
  }
  try {
    return NextResponse.json({ hugo: await updateHugoMeta(id, patch.data) });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) return notFound();
    throw error;
  }
});
