import { NextResponse } from "next/server";
import {
  createApiToken,
  rotateApiToken,
  setImportAccess,
} from "@/lib/auth/api-token";
import { withAuth } from "@/lib/auth/server";

/**
 * Session-only management of the personal API token; Settings loads the
 * current one on the server. `withAuth` (not `withReadAuth`) on purpose: the
 * token can never create or replace itself.
 */

/** Generates the first token; returns the existing one if there already is one. */
export const POST = withAuth(async () => {
  try {
    return NextResponse.json({ apiToken: await createApiToken() });
  } catch (err) {
    console.error("[api/settings/api-token] Create failed:", err);
    return NextResponse.json(
      { error: "Failed to generate API token." },
      { status: 500 },
    );
  }
});

/** Replaces the token, locking out whatever holds the old one. */
export const PUT = withAuth(async () => {
  try {
    return NextResponse.json({ apiToken: await rotateApiToken() });
  } catch (err) {
    console.error("[api/settings/api-token] Rotate failed:", err);
    return NextResponse.json(
      { error: "Failed to rotate API token." },
      { status: 500 },
    );
  }
});

const BAD_REQUEST = 400;
const NOT_FOUND = 404;

export const PATCH = withAuth(async (req) => {
  const body = await req.json().catch(() => null);
  if (typeof body?.allowImport !== "boolean") {
    return NextResponse.json(
      { error: "Expected allowImport." },
      { status: BAD_REQUEST },
    );
  }
  const apiToken = await setImportAccess(body.allowImport);
  if (!apiToken) {
    return NextResponse.json(
      { error: "Generate a token first." },
      { status: NOT_FOUND },
    );
  }
  return NextResponse.json({ apiToken });
});
