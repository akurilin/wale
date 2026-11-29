import { NextResponse } from "next/server";
import {
  getAppUrl,
  getSessionCookieOptions,
  isAllowedMutationOrigin,
} from "@/lib/auth/session";

/**
 * Clears the session cookie and redirects to `/login`. Enforces same-origin
 * `Origin` checks so a third-party site cannot force-log the user out.
 */
export async function POST(req: Request) {
  if (!isAllowedMutationOrigin(req)) {
    return NextResponse.json(
      { error: "Forbidden origin." },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  const response = NextResponse.redirect(new URL("/login", getAppUrl()), 303);
  response.cookies.set({
    ...getSessionCookieOptions(),
    value: "",
    maxAge: 0,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}
