import { z } from "zod";
import {
  createReviewerSessionToken,
  generateReviewerId,
  getReviewerCookieOptions,
} from "@/lib/auth/session";
import { shareJson, withShareToken } from "@/lib/share/server";
import { claimReviewerCopy } from "@/lib/share/storage";
import { MAX_REVIEWER_NAME_LENGTH } from "@/lib/share/types";

const identitySchema = z.object({
  name: z.string().min(1).max(MAX_REVIEWER_NAME_LENGTH),
});

/**
 * Establishes or updates the caller's signed reviewer identity cookie and
 * claims/renames their isolated `reviewer_copies` row on this share link.
 * Automatically allocates a unique modified display name (e.g. `"Phil 2"`) when
 * another reviewer on the same document already holds the requested name.
 */
export const POST = withShareToken(async ({ req, link, reviewer }) => {
  let rawBody: unknown;
  try {
    rawBody = await req.json();
  } catch {
    return shareJson({ error: "Invalid JSON body." }, { status: 400 });
  }

  const parsed = identitySchema.safeParse(rawBody);
  if (!parsed.success) {
    return shareJson(
      { error: "Please enter a display name (1–60 characters)." },
      { status: 400 },
    );
  }

  const reviewerId = reviewer?.reviewerId ?? generateReviewerId();

  try {
    const claimed = await claimReviewerCopy({
      shareLinkId: link.id,
      reviewerId,
      requestedName: parsed.data.name,
    });

    if (!claimed.ok) {
      return shareJson(
        { error: claimed.error, code: claimed.code },
        { status: claimed.status },
      );
    }

    // Store the reviewer's preferred (requested) name in their site-wide cookie
    // as a convenient default for future articles; this article always reads its
    // authoritative disambiguated name from `reviewer_copies`.
    const token = createReviewerSessionToken({
      reviewerId,
      name: claimed.requestedName,
    });
    const cookieOpts = getReviewerCookieOptions();

    const response = shareJson({
      reviewer: {
        name: claimed.assignedName,
        requestedName: claimed.requestedName,
        disambiguated: claimed.disambiguated,
      },
    });
    response.cookies.set(cookieOpts.name, token, {
      httpOnly: cookieOpts.httpOnly,
      sameSite: cookieOpts.sameSite,
      secure: cookieOpts.secure,
      path: cookieOpts.path,
      maxAge: cookieOpts.maxAge,
    });
    return response;
  } catch {
    return shareJson(
      { error: "Could not save your name. Please try again." },
      { status: 500 },
    );
  }
});
