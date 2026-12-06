import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  createReviewerSessionToken,
  getReviewerCookieName,
  getReviewerCookieOptions,
  getReviewerSessionFromRequest,
  isAllowedMutationOrigin,
  type ReviewerSession,
  shouldRenewReviewerSession,
  verifyReviewerSessionToken,
} from "@/lib/auth/session";
import {
  type ResolvedActiveShareLink,
  type ResolvedActiveShareLinkMeta,
  resolveActiveShareLinkByToken,
  resolveActiveShareLinkMetaByToken,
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
export function shareJson(
  body: unknown,
  init?: { status?: number },
): NextResponse {
  return NextResponse.json(body, {
    status: init?.status ?? 200,
    headers: SHARE_PRIVACY_HEADERS,
  });
}

type ShareRouteContext<
  TParams extends { token: string } = { token: string },
> = {
  params: Promise<TParams>;
};

function attachSlidingReviewerCookie(
  response: Response,
  reviewer: ReviewerSession | null,
): void {
  if (!reviewer || !shouldRenewReviewerSession(reviewer)) return;
  if (!(response instanceof NextResponse)) return;
  // Don't overwrite if the route itself (e.g. /identity) just set a fresh cookie.
  if (response.headers.get("set-cookie")) return;

  const renewed = createReviewerSessionToken({
    reviewerId: reviewer.reviewerId,
    name: reviewer.name,
  });
  const opts = getReviewerCookieOptions();
  response.cookies.set(opts.name, renewed, {
    httpOnly: opts.httpOnly,
    sameSite: opts.sameSite,
    secure: opts.secure,
    path: opts.path,
    maxAge: opts.maxAge,
  });
}

/**
 * Lightweight defense-in-depth wrapper for public reviewer endpoints that do
 * not need the full `snapshot_doc` JSONB payload (GET polling, identity,
 * replies/edits/deletes).
 */
export function withShareToken<
  TParams extends { token: string } = { token: string },
>(
  handler: (ctx: {
    req: Request;
    params: TParams;
    link: ResolvedActiveShareLinkMeta;
    reviewer: ReviewerSession | null;
  }) => Response | Promise<Response>,
): (req: Request, context: ShareRouteContext<TParams>) => Promise<Response> {
  return async (req, context) => {
    if (!isAllowedMutationOrigin(req)) {
      return shareJson(
        { error: "Forbidden origin.", code: "forbidden_origin" },
        { status: 403 },
      );
    }

    const params = await context.params;
    const link = await resolveActiveShareLinkMetaByToken(params.token);
    if (!link) {
      return shareJson(
        {
          error: "This share link is no longer available.",
          code: "link_unavailable",
        },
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
    attachSlidingReviewerCookie(response, reviewer);
    return response;
  };
}

/**
 * Full-snapshot variant of `withShareToken` for endpoints that validate anchor
 * bounds against `snapshotDoc` (`POST /api/share/[token]/comments`).
 */
export function withShareSnapshotToken<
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
      return shareJson(
        { error: "Forbidden origin.", code: "forbidden_origin" },
        { status: 403 },
      );
    }

    const params = await context.params;
    const link = await resolveActiveShareLinkByToken(params.token);
    if (!link) {
      return shareJson(
        {
          error: "This share link is no longer available.",
          code: "link_unavailable",
        },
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
    attachSlidingReviewerCookie(response, reviewer);
    return response;
  };
}
