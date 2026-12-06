import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  getReviewerCookieName,
  getReviewerSessionFromRequest,
  isAllowedMutationOrigin,
  type ReviewerSession,
  verifyReviewerSessionToken,
} from "@/lib/auth/session";
import {
  type ResolvedActiveShareLink,
  resolveActiveShareLinkByToken,
} from "./storage";

export const SHARE_PRIVACY_HEADERS: Record<string, string> = {
  "cache-control": "private, no-store",
  "x-robots-tag": "noindex, nofollow",
  "referrer-policy": "same-origin",
};

/** Reads and verifies the reviewer identity cookie inside Server Components. */
export async function getReviewerSession(): Promise<ReviewerSession | null> {
  const cookieStore = await cookies();
  const token = cookieStore.get(getReviewerCookieName())?.value;
  return verifyReviewerSessionToken(token);
}

/** Builds a JSON response with mandatory share privacy/no-cache headers. */
export function shareJson(body: unknown, init?: { status?: number }): NextResponse {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: SHARE_PRIVACY_HEADERS,
  });
}

type ShareRouteContext<TParams extends { token: string } = { token: string }> = {
  params: Promise<TParams>;
};

/**
 * Defense-in-depth wrapper for public reviewer API endpoints:
 * - Enforces same-origin CSRF check on mutations.
 * - Resolves and verifies the share token against an active, non-revoked link
 *   on a non-deleted document (uniform 404 otherwise).
 * - Attaches privacy headers (`private, no-store`, `noindex`, `same-origin`).
 */
export function withShareToken<
  TParams extends { token: string } = { token: string },
>(
  handler: (ctx: {
    req: Request;
    params: TParams;
    link: ResolvedActiveShareLink;
    reviewer: ReviewerSession | null;
  }) => Response | Promise<Response>,
): (req: Request, context: ShareRouteContext<TParams>) => Promise<Response> {
  return async (req, context) => {
    if (!isAllowedMutationOrigin(req)) {
      return shareJson({ error: "Forbidden origin." }, { status: 403 });
    }

    const params = await context.params;
    const link = await resolveActiveShareLinkByToken(params.token);
    if (!link) {
      return shareJson(
        { error: "This share link is no longer available." },
        { status: 404 },
      );
    }

    const reviewer = getReviewerSessionFromRequest(req);
    const response = await handler({ req, params, link, reviewer });

    for (const [key, value] of Object.entries(SHARE_PRIVACY_HEADERS)) {
      if (!response.headers.has(key)) {
        response.headers.set(key, value);
      }
    }
    return response;
  };
}
