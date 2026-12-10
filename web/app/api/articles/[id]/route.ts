import { NextResponse } from "next/server";
import { verifyApiTokenRequest } from "@/lib/auth/api-token";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { deleteDocument, isValidDocumentId } from "@/lib/document/storage";

const NO_CONTENT = 204;
const BAD_REQUEST = 400;
const UNAUTHORIZED = 401;
const NOT_FOUND = 404;

type RouteContext = { params: Promise<{ id: string }> };

// Agent writes require a valid bearer token even when a session cookie is present.
export async function DELETE(req: Request, context: RouteContext) {
  if (!(await verifyApiTokenRequest(req))) {
    return NextResponse.json({ error: "Invalid token." }, { status: UNAUTHORIZED });
  }

  const { id } = await context.params;
  if (!isValidDocumentId(id)) {
    return NextResponse.json({ error: "Invalid article ID." }, { status: BAD_REQUEST });
  }

  try {
    await deleteDocument(id);
    return new NextResponse(null, { status: NO_CONTENT });
  } catch (error) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Article not found." }, { status: NOT_FOUND });
    }
    throw error;
  }
}
