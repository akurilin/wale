import { type NextRequest, NextResponse } from "next/server";
import {
  getAppUrl,
  getSessionCookieName,
  isAllowedMutationOrigin,
  sanitizeNextPath,
  verifySessionToken,
} from "@/lib/auth/session";

const PUBLIC_PATHS = new Set([
  "/login",
  "/api/health",
  "/api/auth/google",
  "/api/auth/google/callback",
  "/api/auth/logout",
]);

/**
 * Default-deny Next.js 16 Proxy gate.
 * - Rejects cross-origin mutations with 403.
 * - Allows only explicit public auth/health routes without a session.
 * - Redirects unauthenticated page requests to `/login?next=...` and returns
 *   401 JSON for unauthenticated `/api/*` requests.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  if (!isAllowedMutationOrigin(request)) {
    return NextResponse.json(
      { error: "Forbidden origin." },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  if (PUBLIC_PATHS.has(pathname)) {
    return NextResponse.next();
  }

  const token = request.cookies.get(getSessionCookieName())?.value;
  const session = verifySessionToken(token);

  if (!session) {
    if (pathname.startsWith("/api/")) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    const loginUrl = new URL("/login", getAppUrl());
    const nextPath = sanitizeNextPath(`${pathname}${search}`);
    if (nextPath !== "/") {
      loginUrl.searchParams.set("next", nextPath);
    }
    const redirectResponse = NextResponse.redirect(loginUrl);
    redirectResponse.headers.set("cache-control", "no-store");
    return redirectResponse;
  }

  const response = NextResponse.next();
  // Keep `no-transform` on SSE chat streams so compression middleware and
  // reverse proxies do not buffer streamed assistant tokens.
  response.headers.set(
    "cache-control",
    pathname === "/api/chat"
      ? "private, no-cache, no-store, no-transform"
      : "private, no-store",
  );
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg).*)"],
};
