import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { NextResponse } from "next/server";
import { verifyApiTokenRequest } from "./api-token";
import {
  type AuthSession,
  getSessionCookieName,
  getSessionFromRequest,
  isAllowedMutationOrigin,
  verifySessionToken,
} from "./session";

/**
 * Reads and verifies the current session from Next.js Server Component cookies.
 */
export async function getSession(): Promise<AuthSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(getSessionCookieName())?.value;
  return verifySessionToken(token);
}

/**
 * Server Component guard for protected pages. Redirects to `/login` when
 * unauthenticated, preserving the requested path+query in `?next=...`.
 */
export async function requirePageAuth(nextPath = "/"): Promise<AuthSession> {
  const session = await getSession();
  if (!session) {
    const loginUrl =
      nextPath && nextPath !== "/"
        ? `/login?next=${encodeURIComponent(nextPath)}`
        : "/login";
    redirect(loginUrl);
  }
  return session;
}

/**
 * Defense-in-depth wrapper for protected API Route Handlers. Verifies both
 * the signed session cookie and (for mutations) same-origin `Origin` header.
 */
export function withAuth<
  TReq extends Request = Request,
  TArgs extends unknown[] = [],
>(
  handler: (req: TReq, ...args: TArgs) => Response | Promise<Response>,
): (req: TReq, ...args: TArgs) => Promise<Response> {
  return async (req: TReq, ...args: TArgs): Promise<Response> => {
    if (!isAllowedMutationOrigin(req)) {
      return NextResponse.json(
        { error: "Forbidden origin." },
        { status: 403, headers: { "cache-control": "no-store" } },
      );
    }

    const session = getSessionFromRequest(req);
    if (!session) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    return handler(req, ...args);
  };
}

/**
 * Like `withAuth`, for the read-only download routes an agent may call: also
 * accepts the personal API token (`Authorization: Bearer wale_pat_…`). Only
 * wrap GET handlers with this; the token must never authorize writes.
 * The proxy lets bearer requests through only for paths in
 * `API_TOKEN_PATH_RE` (`lib/auth/session.ts`), so a route also needs adding
 * there and to `/api/openapi.json`.
 */
export function withReadAuth<
  TReq extends Request = Request,
  TArgs extends unknown[] = [],
>(
  handler: (req: TReq, ...args: TArgs) => Response | Promise<Response>,
): (req: TReq, ...args: TArgs) => Promise<Response> {
  return async (req: TReq, ...args: TArgs): Promise<Response> => {
    const method = req.method.toUpperCase();
    const isRead = method === "GET" || method === "HEAD";
    const authorized =
      getSessionFromRequest(req) !== null ||
      (isRead && (await verifyApiTokenRequest(req)));
    if (!authorized) {
      return NextResponse.json(
        { error: "Authentication required." },
        { status: 401, headers: { "cache-control": "no-store" } },
      );
    }

    return handler(req, ...args);
  };
}
