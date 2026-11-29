import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/** Fixed 7-day session lifetime. */
export const SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

/** Short-lived OAuth PKCE/state/nonce transaction cookie lifetime (10 minutes). */
export const OAUTH_TX_TTL_SECONDS = 10 * 60;

/** Minimum byte length required for AUTH_SECRET so we never sign with a weak key. */
const MIN_AUTH_SECRET_BYTES = 32;

export type AuthSession = {
  email: string;
  sub?: string;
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

function readValidAuthSecret(): string | null {
  const secret = process.env.AUTH_SECRET;
  if (!secret || Buffer.byteLength(secret, "utf8") < MIN_AUTH_SECRET_BYTES) {
    return null;
  }
  return secret;
}

function requireAuthSecret(): string {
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

function signPayload(payload: object): string {
  const secret = requireAuthSecret();
  const encoded = Buffer.from(JSON.stringify(payload), "utf8").toString(
    "base64url",
  );
  const sig = createHmac("sha256", secret).update(encoded).digest("base64url");
  return `${encoded}.${sig}`;
}

function verifyPayload<T extends { exp?: unknown }>(
  token: string | undefined,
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

  const expectedSig = createHmac("sha256", secret)
    .update(encoded)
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

/**
 * Restricts post-login redirect targets to the editor root (`/` + optional
 * query string such as `?doc=...`) on the same origin, preventing open
 * redirects and login/logout loops.
 */
export function sanitizeNextPath(rawNext: string | null | undefined): string {
  if (!rawNext || !rawNext.startsWith("/") || rawNext.startsWith("//")) {
    return "/";
  }
  try {
    const appOrigin = getAppOrigin();
    const parsed = new URL(rawNext, appOrigin);
    if (parsed.origin !== appOrigin || parsed.pathname !== "/") {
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
