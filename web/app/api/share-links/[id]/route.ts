import { NextResponse } from "next/server";
import { z } from "zod";
import { withAuth } from "@/lib/auth/server";
import {
  deleteShareLink,
  isValidShareLinkId,
  updateShareLink,
} from "@/lib/share/storage";
import { MAX_LINK_LABEL_LENGTH } from "@/lib/share/types";

type RouteContext = {
  params: Promise<{ id: string }>;
};

const patchShareLinkSchema = z
  .object({
    label: z.string().max(MAX_LINK_LABEL_LENGTH).optional(),
    revoke: z.literal(true).optional(),
  })
  .refine((data) => data.label !== undefined || data.revoke === true, {
    message: "Provide label or revoke.",
  });

/** Renames a share link's private label and/or permanently revokes access. */
export const PATCH = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidShareLinkId(id)) {
    return NextResponse.json({ error: "Invalid share link id." }, { status: 400 });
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
    const link = await updateShareLink(id, parsed.data, { temporary });
    if (!link) {
      return NextResponse.json(
        { error: "Share link not found." },
        { status: 404 },
      );
    }
    return NextResponse.json(
      { link },
      { headers: { "cache-control": "no-store" } },
    );
  } catch {
    return NextResponse.json(
      { error: "Failed to update share link." },
      { status: 500 },
    );
  }
});

/** Permanently deletes a share link, its frozen snapshot, and its comments. */
export const DELETE = withAuth(async (req: Request, context: RouteContext) => {
  const { id } = await context.params;
  const temporary = new URL(req.url).searchParams.get("tmp") === "true";

  if (!isValidShareLinkId(id)) {
    return NextResponse.json({ error: "Invalid share link id." }, { status: 400 });
  }

  try {
    const deleted = await deleteShareLink(id, { temporary });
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
