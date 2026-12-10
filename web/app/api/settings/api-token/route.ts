import { NextResponse } from "next/server";
import {
  createApiToken,
  rotateApiToken,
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
