import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import {
  deleteShareLink,
  getDocumentShareState,
  isValidShareLinkId,
  revokeShareLink,
} from "@/lib/share/storage";

type RouteContext = {
  params: Promise<{ id: string }>;
};

const patchShareLinkSchema = z.object({
  revoke: z.literal(true),
});

/** Permanently revokes a share link while preserving collected reviewer feedback. */
export const PATCH = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;

  if (!isValidShareLinkId(id)) {
    return NextResponse.json(
      { error: "Invalid share link id." },
      { status: 400 },
    );
  }

  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return NextResponse.json({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = patchShareLinkSchema.safeParse(rawBody);
  if (!parsed.success) {
    return NextResponse.json(
      { error: "Invalid update payload." },
      { status: 400 },
    );
  }

  try {
    const link = await revokeShareLink(id);
    if (!link) {
      return NextResponse.json(
        { error: "Share link not found." },
        { status: 404 },
      );
    }
    const state = await getDocumentShareState(link.documentId);
    return NextResponse.json(
      { link, state },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Failed to revoke share link." },
      { status: 500 },
    );
  }
});

/** Permanently deletes a share link and cascades deletion of its reviewer copies. */
export const DELETE = withAuth(async (_req: Request, context: RouteContext) => {
  const { id } = await context.params;

  if (!isValidShareLinkId(id)) {
    return NextResponse.json(
      { error: "Invalid share link id." },
      { status: 400 },
    );
  }

  try {
    const deleted = await deleteShareLink(id);
    if (!deleted) {
      return NextResponse.json(
        { error: "Share link not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { ok: true },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Failed to delete share link." },
      { status: 500 },
    );
  }
});
