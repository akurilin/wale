import { NextResponse } from "next/server";
import { readApiToken, rotateApiToken } from "@/lib/auth/api-token";
import { withAuth } from "@/lib/auth/server";

/**
 * Session-only management of the personal API token. `withAuth` (not
 * `withReadAuth`) on purpose: the token can never read or replace itself.
 */

/** Returns the current token (`{ apiToken: null }` before the first one). */
export const GET = withAuth(async () => {
  try {
    return NextResponse.json({ apiToken: await readApiToken() });
  } catch {
    return NextResponse.json(
      { error: "Failed to read API token." },
      { status: 500 },
    );
  }
});

/** Generates the first token or rotates the existing one. */
export const POST = withAuth(async () => {
  try {
    return NextResponse.json({ apiToken: await rotateApiToken() });
  } catch {
    return NextResponse.json(
      { error: "Failed to generate API token." },
      { status: 500 },
    );
  }
});
