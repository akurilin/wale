import {
  type AssistantModelTier,
  isAssistantModelTier,
} from "@/lib/assistant/model-ids";
import { withAuth } from "@/lib/auth/server";
import {
  isValidDocumentId,
  readDocumentMeta,
  updateDocumentMeta,
} from "@/lib/document/storage";
import { DocumentNotFoundError } from "@/lib/document/errors";
import { type NextRequest, NextResponse } from "next/server";

const INVALID_ID = NextResponse.json(
  { error: "Invalid document id." },
  { status: 400 },
);

/** Keep the usage poll small even when an article has extensive notes. */
export const GET = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";
  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  try {
    const meta = await readDocumentMeta(id, { temporary: useTempStorage });
    return NextResponse.json({
      usage: meta.usage,
      selectedModel: meta.selectedModel,
      selectedModelTier: meta.selectedModelTier,
    });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to read document metadata." },
      { status: 500 },
    );
  }
});

/** Updates metadata fields on a document envelope. */
export const PUT = withAuth(async (req: NextRequest) => {
  const id = req.nextUrl.searchParams.get("id");
  const useTempStorage = req.nextUrl.searchParams.get("tmp") === "true";
  if (!id || !isValidDocumentId(id)) {
    return INVALID_ID;
  }

  let body: { selectedModel?: string; selectedModelTier?: AssistantModelTier };
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  try {
    await updateDocumentMeta(id, { temporary: useTempStorage }, (meta) => {
      if (body.selectedModel !== undefined) {
        meta.selectedModel = body.selectedModel || undefined;
      }
      if (isAssistantModelTier(body.selectedModelTier)) {
        meta.selectedModelTier = body.selectedModelTier;
      }
    });
    return NextResponse.json({ ok: true });
  } catch (error: unknown) {
    if (error instanceof DocumentNotFoundError) {
      return NextResponse.json({ error: "Document not found." }, { status: 404 });
    }
    return NextResponse.json(
      { error: "Failed to update document metadata." },
      { status: 500 },
    );
  }
});
