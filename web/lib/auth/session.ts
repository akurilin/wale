import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Fixed 7-day session lifetime. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

/** 30-day lifetime for external reviewer identity cookies. */
export const REVIEWER_SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;

/** Short-lived OAuth PKCE/state/nonce transaction cookie lifetime (10 minutes). */
export const OAUTH_TX_TTL_SECONDS = 10 * 60;

/** Exact shape of a share link ID (12 base64url chars = 9 random bytes). */
export const SHARE_LINK_ID_RE = /^[A-Za-z0-9_-]{12}$/;

/** Exact shape of a share capability token (`<12-char id>.<24-char HMAC>`). */
export const SHARE_TOKEN_RE = /^([A-Za-z0-9_-]{12})\.([A-Za-z0-9_-]{24})$/;

/** Exact shape of a feedback comment ID (`rc_` + 8..36 base64url chars). */
export const FEEDBACK_COMMENT_ID_RE = /^rc_[A-Za-z0-9_-]{8,36}$/;

/** Exact shape of a reviewer copy ID (`cp_` + 8..36 base64url chars). */
export const REVIEWER_COPY_ID_RE = /^cp_[A-Za-z0-9_-]{8,36}$/;

/** Minimum byte length required for AUTH_SECRET so we never sign with a weak key. */
const MIN_AUTH_SECRET_BYTES = 32;

export type AuthSession = {
  email: string;
  sub?: string;
  iat: number;
  exp: number;
};

export type ReviewerSession = {
  reviewerId: string;
  name: string;
  iat: number;
  exp: number;
};

export type OAuthTransaction = {
  state: string;
  nonce: string;
  codeVerifier: string;
  next: string;
  exp: number;
};

/**
 * Resolves the canonical public origin for redirects, OAuth callbacks, and
 * CSRF Origin checks. Prefers explicit `APP_URL`, falls back to Render's
 * built-in `RENDER_EXTERNAL_URL`, and finally `http://localhost:$PORT` locally.
 */
export function getAppUrl(): string {
  const configured =
    process.env.APP_URL?.trim() || process.env.RENDER_EXTERNAL_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  const port = process.env.PORT?.trim() || "3000";
  return `http://localhost:${port}`;
}

export function getAppOrigin(): string {
  return new URL(getAppUrl()).origin;
}

export function isSecureApp(): boolean {
  return getAppUrl().startsWith("https://");
}

/**
 * Uses the `__Host-` prefix on HTTPS (enforcing Secure, Path=/, and host-only
 * scoping) and an app-specific name on localhost so cookies don't collide with
 * other local projects.
 */
export function getSessionCookieName(): string {
  return isSecureApp() ? "__Host-wale_session" : "wale_session";
}

export function getOAuthTxCookieName(): string {
  return isSecureApp() ? "__Host-wale_oauth" : "wale_oauth";
}

export function getReviewerCookieName(): string {
  return isSecureApp() ? "__Host-wale_reviewer" : "wale_reviewer";
}

function readValidAuthSecret(): string | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < MIN_AUTH_SECRET_BYTES) {
    return null;
  }
  return secret;
}

export function requireAuthSecret(): string {
  const secret = readValidAuthSecret();
  if (!secret) {
    throw new Error(
      `AUTH_SECRET must be set and at least ${MIN_AUTH_SECRET_BYTES} bytes.`,
    );
  }
  return secret;
}

export function getAllowedEmail(): string | null {
  const raw = process.env.ALLOWED_EMAIL?.trim().toLowerCase();
  return raw ? raw : null;
}

export function getAllowedGoogleSub(): string | null {
  const raw = process.env.ALLOWED_GOOGLE_SUB?.trim();
  return raw ? raw : null;
}

/**
 * Checks whether an authenticated Google identity is allowed into this
 * deployment. Fails closed if `ALLOWED_EMAIL` is unset. If `ALLOWED_GOOGLE_SUB`
 * is also configured (recommended for non-Gmail/non-Workspace addresses), both
 * must match.
 */
export function isAllowedIdentity(email: string, sub?: string): boolean {
  const allowedEmail = getAllowedEmail();
  if (!allowedEmail) return false;
  if (email.trim().toLowerCase() !== allowedEmail) return false;

  const allowedSub = getAllowedGoogleSub();
  if (allowedSub && sub !== allowedSub) return false;

  return true;
}

/**
 * Lazily reads Google OAuth credentials so build, typecheck, and Playwright
 * tests do not need real Google credentials.
 */
export function getGoogleOAuthConfig(): {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
} {
  const clientId = process.env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = process.env.GOOGLE_CLIENT_SECRET?.trim();
  if (!clientId || !clientSecret) {
    throw new Error(
      "GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET must be configured for Google sign-in.",
    );
  }
  return {
    clientId,
    clientSecret,
    redirectUri: `${getAppUrl()}/api/auth/google/callback`,
  };
}

export function timingSafeStringEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  if (bufA.length !== bufB.length) return false;
  return timingSafeEqual(bufA, bufB);
}

function signPayload(payload: object, purpose?: string): string {
  const secret = requireAuthSecret();
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const input = purpose ? `${purpose}.${encoded}` : encoded;
  const sig = createHmac("sha256", secret).update(input).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyPayload<T extends { exp?: unknown }>(
  token: string | undefined,
  purpose?: string,
): T | null {
  if (!token) return null;
  const secret = readValidAuthSecret();
  if (!secret) return null;

  const dotIndex = token.indexOf(".");
  if (dotIndex <= 0 || token.indexOf(".", dotIndex + 1) !== -1) {
    return null;
  }

  const encoded = token.slice(0, dotIndex);
  const providedSig = token.slice(dotIndex + 1);
  if (!providedSig) return null;

  const input = purpose ? `${purpose}.${encoded}` : encoded;
  const expectedSig = createHmac("sha256", secret)
    .update(input)
    .digest("base64url");
  if (!timingSafeStringEqual(providedSig, expectedSig)) {
    return null;
  }

  try {
    const parsed = JSON.parse(
      Buffer.from(encoded, "base64url").toString("utf8"),
    ) as T;
    if (typeof parsed.exp !== "number" || Date.now() >= parsed.exp * 1000) {
      return null;
    }
    return parsed;
  } catch {
    return null;
  }
}

const REVIEWER_COOKIE_PURPOSE = "reviewer-session-v1";
const SHARE_LINK_MAC_PURPOSE = "share-link-v1";

/** Generates a 12-char base64url share link identifier. */
export function generateShareLinkId(): string {
  return randomBytes(9).toString("base64url");
}

/** Generates a 24-char random salt stored on `share_links` for MAC derivation. */
export function generateShareLinkSalt(): string {
  return randomBytes(18).toString("base64url");
}

/**
 * Derives the unguessable share token `<linkId>.<24-char HMAC>` deterministically
 * from `(linkId, salt)` and `AUTH_SECRET` so the owner can re-copy the URL
 * anytime without storing raw bearer tokens in Postgres.
 */
export function buildShareToken(linkId: string, salt: string): string {
  const secret = requireAuthSecret();
  const mac = createHmac("sha256", secret)
    .update(`${SHARE_LINK_MAC_PURPOSE}.${linkId}.${salt}`)
    .digest()
    .subarray(0, 18)
    .toString("base64url");
  return `${linkId}.${mac}`;
}

export function parseShareToken(
  token: string,
): { linkId: string; mac: string } | null {
  const match = SHARE_TOKEN_RE.exec(token);
  if (!match) return null;
  return { linkId: match[1], mac: match[2] };
}

export function verifyShareToken(token: string, salt: string): boolean {
  const parsed = parseShareToken(token);
  if (!parsed) return false;
  if (!readValidAuthSecret()) return false;
  const expected = buildShareToken(parsed.linkId, salt);
  return timingSafeStringEqual(token, expected);
}

const API_TOKEN_MAC_PURPOSE = "api-token-v1";

/**
 * Visible prefix of the personal API token, so it is recognizable in a shell
 * history or `.env` file (and by secret scanners), e.g. `wale_pat_3vQ…`.
 */
export const API_TOKEN_PREFIX = "wale_pat_";

/** Exact shape of a personal API token: prefix + 32-byte HMAC in base64url. */
export const API_TOKEN_RE = /^wale_pat_[A-Za-z0-9_-]{43}$/;

/**
 * Read routes for personal API tokens. Import and deletion verify bearer tokens separately.
 * `/api/openapi.json` (spec), `/api/articles` (list) and
 * `/api/export/hugo/<docId>` (Hugo bundle ZIP). Their handlers must use
 * `withReadAuth`, which verifies the token itself, and the spec must
 * describe each one. The ID segment is matched loosely on purpose: the
 * handler validates it, so a bad ID gets its documented 400, not a 401.
 */
export const API_TOKEN_PATH_RE =
  /^\/api\/(?:openapi\.json|articles|export\/hugo\/[^/]+)$/;

/** Generates the random salt stored in `api_token` that the token derives from. */
export function generateApiTokenSalt(): string {
  return randomBytes(18).toString("base64url");
}

/**
 * Derives the personal API token from its stored salt and `AUTH_SECRET`, the
 * same way share links work, so the raw bearer token never lives in Postgres
 * yet the owner can re-copy it from Settings at any time.
 */
export function buildApiToken(salt: string): string {
  const secret = requireAuthSecret();
  const mac = createHmac("sha256", secret)
    .update(`${API_TOKEN_MAC_PURPOSE}.${salt}`)
    .digest("base64url");
  return `${API_TOKEN_PREFIX}${mac}`;
}

/** Extracts a well-formed personal API token from `Authorization: Bearer …`. */
export function readBearerApiToken(req: Request): string | null {
  const header = req.headers.get("authorization");
  const match = header ? /^Bearer\s+(\S+)$/i.exec(header.trim()) : null;
  if (!match || !API_TOKEN_RE.test(match[1])) return null;
  return match[1];
}

/** Generates a random opaque reviewer identifier (`r_<16 base64url chars>`). */
export function generateReviewerId(): string {
  return `r_${randomBytes(12).toString("base64url")}`;
}

export function createReviewerSessionToken({
  reviewerId,
  name,
}: {
  reviewerId: string;
  name: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: ReviewerSession = {
    reviewerId,
    name: name.trim(),
    iat: now,
    exp: now + REVIEWER_SESSION_TTL_SECONDS,
  };
  return signPayload(payload, REVIEWER_COOKIE_PURPOSE);
}

export function verifyReviewerSessionToken(
  token: string | undefined,
): ReviewerSession | null {
  const payload = verifyPayload<Partial<ReviewerSession>>(
    token,
    REVIEWER_COOKIE_PURPOSE,
  );
  if (
    !payload ||
    typeof payload.reviewerId !== "string" ||
    !/^r_[A-Za-z0-9_-]{8,36}$/.test(payload.reviewerId) ||
    typeof payload.name !== "string" ||
    payload.name.trim().length === 0 ||
    payload.name.length > 60 ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  return {
    reviewerId: payload.reviewerId,
    name: payload.name.trim(),
    iat: payload.iat,
    exp: payload.exp,
  };
}

export function getReviewerSessionFromRequest(
  req: Request,
): ReviewerSession | null {
  const token = parseCookieHeader(
    req.headers.get("cookie"),
    getReviewerCookieName(),
  );
  return verifyReviewerSessionToken(token);
}

/** Returns true when a reviewer cookie is >7 days old and should be slid forward. */
export function shouldRenewReviewerSession(session: ReviewerSession): boolean {
  const ageSeconds = Math.floor(Date.now() / 1000) - session.iat;
  return ageSeconds >= 7 * 24 * 60 * 60;
}

export function getReviewerCookieOptions() {
  return {
    name: getReviewerCookieName(),
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureApp(),
    path: "/",
    maxAge: REVIEWER_SESSION_TTL_SECONDS,
  };
}

export function createSessionToken({
  email,
  sub,
}: {
  email: string;
  sub?: string;
}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload: AuthSession = {
    email: email.trim().toLowerCase(),
    ...(sub ? { sub } : {}),
    iat: now,
    exp: now + SESSION_TTL_SECONDS,
  };
  return signPayload(payload);
}

/**
 * Verifies the signed session cookie and re-checks the current `ALLOWED_EMAIL`
 * (and optional `ALLOWED_GOOGLE_SUB`) so changing env vars immediately revokes
 * previous sessions.
 */
export function verifySessionToken(
  token: string | undefined,
): AuthSession | null {
  const payload = verifyPayload<Partial<AuthSession>>(token);
  if (
    !payload ||
    typeof payload.email !== "string" ||
    typeof payload.iat !== "number" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }

  if (payload.sub !== undefined && typeof payload.sub !== "string") {
    return null;
  }

  if (!isAllowedIdentity(payload.email, payload.sub)) {
    return null;
  }

  return {
    email: payload.email,
    ...(payload.sub ? { sub: payload.sub } : {}),
    iat: payload.iat,
    exp: payload.exp,
  };
}

const SAFE_NEXT_PATH_RE =
  /^\/(?:settings|oauth\/authorize|d\/[A-Za-z0-9_-]{4,64}(?:\/feedback)?)?$/;

/**
 * Restricts post-login redirect targets to protected same-origin app routes
 * (`/`, `/settings`, `/d/<docId>`, `/d/<docId>/feedback`) preventing open
 * redirects and login/logout loops.
 */
export function sanitizeNextPath(rawNext: string | null | undefined): string {
  if (!rawNext || !rawNext.startsWith("/") || rawNext.startsWith("//")) {
    return "/";
  }
  try {
    const appOrigin = getAppOrigin();
    const parsed = new URL(rawNext, appOrigin);
    if (parsed.origin !== appOrigin || !SAFE_NEXT_PATH_RE.test(parsed.pathname)) {
      return "/";
    }
    return `${parsed.pathname}${parsed.search}`;
  } catch {
    return "/";
  }
}

export function createOAuthTransaction(next: string | null | undefined): {
  token: string;
  state: string;
  nonce: string;
  codeChallenge: string;
} {
  const state = randomBytes(32).toString("base64url");
  const nonce = randomBytes(32).toString("base64url");
  const codeVerifier = randomBytes(32).toString("base64url");
  const codeChallenge = createHash("sha256")
    .update(codeVerifier)
    .digest("base64url");
  const now = Math.floor(Date.now() / 1000);

  const payload: OAuthTransaction = {
    state,
    nonce,
    codeVerifier,
    next: sanitizeNextPath(next),
    exp: now + OAUTH_TX_TTL_SECONDS,
  };

  return {
    token: signPayload(payload),
    state,
    nonce,
    codeChallenge,
  };
}

export function verifyOAuthTransaction(
  token: string | undefined,
): OAuthTransaction | null {
  const payload = verifyPayload<Partial<OAuthTransaction>>(token);
  if (
    !payload ||
    typeof payload.state !== "string" ||
    typeof payload.nonce !== "string" ||
    typeof payload.codeVerifier !== "string" ||
    typeof payload.next !== "string" ||
    typeof payload.exp !== "number"
  ) {
    return null;
  }
  return {
    state: payload.state,
    nonce: payload.nonce,
    codeVerifier: payload.codeVerifier,
    next: sanitizeNextPath(payload.next),
    exp: payload.exp,
  };
}

export function parseCookieHeader(
  cookieHeader: string | null,
  name: string,
): string | undefined {
  if (!cookieHeader) return undefined;
  for (const part of cookieHeader.split(";")) {
    const eqIndex = part.indexOf("=");
    if (eqIndex <= 0) continue;
    const key = part.slice(0, eqIndex).trim();
    if (key === name) {
      const value = part.slice(eqIndex + 1).trim();
      try {
        return decodeURIComponent(value);
      } catch {
        return value;
      }
    }
  }
  return undefined;
}

export function getSessionFromRequest(req: Request): AuthSession | null {
  const token = parseCookieHeader(
    req.headers.get("cookie"),
    getSessionCookieName(),
  );
  return verifySessionToken(token);
}

/**
 * Blocks cross-origin cookie-authenticated mutations (CSRF). Safe read methods
 * pass; non-GET/HEAD/OPTIONS requests must present a matching `Origin` (or
 * `Referer` origin fallback) equal to the canonical app origin.
 */
export function isAllowedMutationOrigin(req: Request): boolean {
  const method = req.method.toUpperCase();
  if (method === "GET" || method === "HEAD" || method === "OPTIONS") {
    return true;
  }

  const expectedOrigin = getAppOrigin();
  const origin = req.headers.get("origin");
  if (origin) {
    return origin === expectedOrigin;
  }

  const referer = req.headers.get("referer");
  if (referer) {
    try {
      return new URL(referer).origin === expectedOrigin;
    } catch {
      return false;
    }
  }

  return false;
}

export function getSessionCookieOptions() {
  return {
    name: getSessionCookieName(),
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureApp(),
    path: "/",
    maxAge: SESSION_TTL_SECONDS,
  };
}

export function getOAuthTxCookieOptions() {
  return {
    name: getOAuthTxCookieName(),
    httpOnly: true,
    sameSite: "lax" as const,
    secure: isSecureApp(),
    path: "/",
    maxAge: OAUTH_TX_TTL_SECONDS,
  };
}
