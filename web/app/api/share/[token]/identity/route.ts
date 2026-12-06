import { z } from "zod";
import {
  createReviewerSessionToken,
  generateReviewerId,
  getReviewerCookieOptions,
} from "@/lib/auth/session";
import { shareJson, withShareToken } from "@/lib/share/server";
import {
  OWNER_DISPLAY_NAME,
  sanitizeReviewerName,
  updateReviewerDisplayNameOnLink,
} from "@/lib/share/storage";
import { MAX_REVIEWER_NAME_LENGTH } from "@/lib/share/types";

const identitySchema = z.object({
  name: z.string().min(1).max(MAX_REVIEWER_NAME_LENGTH),
});

/**
 * Establishes or updates the caller's signed reviewer identity cookie.
 * Preserves the existing `reviewerId` when renaming so the reviewer keeps
 * access to all their previously posted comments on this browser.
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

  const cleanName = sanitizeReviewerName(parsed.data.name);
  if (!cleanName) {
    return shareJson(
      { error: "Please enter a display name." },
      { status: 400 },
    );
  }

  if (cleanName.toLowerCase() === OWNER_DISPLAY_NAME.toLowerCase()) {
    return shareJson(
      { error: `Please use your own name instead of "${OWNER_DISPLAY_NAME}".` },
      { status: 400 },
    );
  }

  const reviewerId = reviewer?.reviewerId ?? generateReviewerId();
  if (reviewer && reviewer.name !== cleanName) {
    await updateReviewerDisplayNameOnLink(link.id, reviewerId, cleanName).catch(
      () => {},
    );
  }
  const token = createReviewerSessionToken({ reviewerId, name: cleanName });
  const cookieOpts = getReviewerCookieOptions();

  const response = shareJson({ reviewer: { name: cleanName } });
  response.cookies.set(cookieOpts.name, token, {
    httpOnly: cookieOpts.httpOnly,
    sameSite: cookieOpts.sameSite,
    secure: cookieOpts.secure,
    path: cookieOpts.path,
    maxAge: cookieOpts.maxAge,
  });
  return response;
});
