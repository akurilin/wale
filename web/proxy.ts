import { type NextRequest, NextResponse } from "next/server";
import {
  API_TOKEN_PATH_RE,
  getAppUrl,
  getAppOrigin,
  getSessionCookieName,
  isAllowedMutationOrigin,
  readBearerApiToken,
  sanitizeNextPath,
  verifySessionToken,
} from "@/lib/auth/session";

import { AUTH_METADATA, MCP_PATH, REGISTER_PATH, RESOURCE_METADATA, REVOKE_PATH, TOKEN_PATH, AUTHORIZE_PATH } from "@/lib/mcp/protocol";

const PUBLIC_OAUTH_POSTS = new Set([REGISTER_PATH, TOKEN_PATH, REVOKE_PATH]);
const GONE = 410;
const PUBLIC_PATHS = new Set([
  AUTH_METADATA,
  RESOURCE_METADATA,
  RESOURCE_METADATA + MCP_PATH,
  "/login",
  "/api/health",
  "/api/version",
  "/api/auth/google",
  "/api/auth/google/callback",
  "/api/auth/logout",
]);

/** Strictly anchored public reviewer share page & API routes. */
const PUBLIC_SHARE_PAGE_RE = /^\/s\/[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{24}$/;
const PUBLIC_SHARE_API_RE =
  /^\/api\/share\/[A-Za-z0-9_-]{12}\.[A-Za-z0-9_-]{24}(?:\/(?:identity|comments(?:\/rc_[A-Za-z0-9_-]{8,36})?|assets\/ast_[A-Za-z0-9_-]{8,36}))?$/;
const OWNER_IMMUTABLE_ASSET_RE = /^\/api\/assets\/ast_[A-Za-z0-9_-]{8,36}$/;

function isPublicSharePath(pathname: string): boolean {
  return (
    PUBLIC_SHARE_PAGE_RE.test(pathname) || PUBLIC_SHARE_API_RE.test(pathname)
  );
}

// GET only: Next.js answers HEAD by running the GET handler, and the first
// Hugo export pins the slug and date, so a `curl -I` probe would pin them.
function isApiTokenRead(request: NextRequest): boolean {
  return (
    request.method.toUpperCase() === "GET" &&
    API_TOKEN_PATH_RE.test(request.nextUrl.pathname) &&
    readBearerApiToken(request) !== null
  );
}

/**
 * Default-deny Next.js 16 Proxy gate.
 * - Rejects cross-origin mutations with 403.
 * - Allows only explicit public auth/health routes without a session, plus
 *   explicit bearer-token routes that verify credentials in the handler.
 * - Redirects unauthenticated page requests to `/login?next=...` and returns
 *   401 JSON for unauthenticated `/api/*` requests.
 */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;

  // MCP authenticates its own bearer. Public OAuth clients may POST without a browser Origin.
  if (pathname === MCP_PATH || (request.method === "POST" && PUBLIC_OAUTH_POSTS.has(pathname))) {
    const origin = request.headers.get("origin");
    if (origin !== null && origin !== getAppOrigin()) {
      return NextResponse.json({ error: "Forbidden origin." }, { status: 403, headers: { "Cache-Control": "no-store" } });
    }
    return NextResponse.next();
  }

  // Only bearer-only handlers can bypass the Origin check for CLI writes.
  const tokenWrite =
    ((pathname === "/api/import/hugo" && request.method === "POST") ||
      (/^\/api\/articles\/[^/]+$/.test(pathname) && request.method === "DELETE")) &&
    readBearerApiToken(request) !== null;
  if (!tokenWrite && !isAllowedMutationOrigin(request)) {
    return NextResponse.json(
      { error: "Forbidden origin." },
      { status: 403, headers: { "cache-control": "no-store" } },
    );
  }

  // Old scratch URLs must never silently open or modify the real workspace.
  if (request.nextUrl.searchParams.get("tmp") === "true") {
    return NextResponse.json({ error: "Scratch mode has retired." }, { status: GONE });
  }

  if (PUBLIC_PATHS.has(pathname)) {
    return NextResponse.next();
  }

  if (isPublicSharePath(pathname)) {
    const response = NextResponse.next();
    response.headers.set("cache-control", "private, no-store");
    response.headers.set("x-robots-tag", "noindex, nofollow");
    // Use `same-origin` (NOT `no-referrer`) so cross-origin links never leak
    // the secret share token while same-origin requests keep standard Origin/Referer.
    response.headers.set("referrer-policy", "same-origin");
    return response;
  }

  // The route verifies the token and its permissions against Postgres.
  if (tokenWrite || isApiTokenRead(request)) {
    const response = NextResponse.next();
    response.headers.set("cache-control", "private, no-store");
    return response;
  }

  const token = request.cookies.get(getSessionCookieName())?.value;
  const session = verifySessionToken(token);

  // The consent page validates the callback and parameters before putting them in a login return URL.
  const consentPage = pathname === AUTHORIZE_PATH && request.method === "GET";
  if (!session && !consentPage) {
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
  if (pathname === AUTHORIZE_PATH) {
    response.headers.set("content-security-policy", "frame-ancestors 'none'");
    response.headers.set("referrer-policy", "same-origin");
  }
  // Keep `no-transform` on SSE chat streams so compression middleware and
  // reverse proxies do not buffer streamed assistant tokens. Let immutable
  // owner asset responses manage their own `private, max-age=..., immutable`
  // cache header inside the route handler.
  if (!OWNER_IMMUTABLE_ASSET_RE.test(pathname)) {
    response.headers.set(
      "cache-control",
      pathname === "/api/chat"
        ? "private, no-cache, no-store, no-transform"
        : "private, no-store",
    );
  }
  return response;
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|favicon\\.ico|icon\\.svg).*)"],
};
