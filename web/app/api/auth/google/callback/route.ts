import { type NextRequest, NextResponse } from "next/server";
import {
  createSessionToken,
  getAppUrl,
  getGoogleOAuthConfig,
  getOAuthTxCookieName,
  getOAuthTxCookieOptions,
  getSessionCookieOptions,
  isAllowedIdentity,
  sanitizeNextPath,
  timingSafeStringEqual,
  verifyOAuthTransaction,
} from "@/lib/auth/session";

const GOOGLE_TOKEN_URL = "https://oauth2.googleapis.com/token";
const VALID_GOOGLE_ISSUERS = new Set([
  "https://accounts.google.com",
  "accounts.google.com",
]);

type GoogleIdTokenClaims = {
  iss?: unknown;
  aud?: unknown;
  exp?: unknown;
  nonce?: unknown;
  sub?: unknown;
  email?: unknown;
  email_verified?: unknown;
};

function decodeJwtPayload(jwt: string): GoogleIdTokenClaims | null {
  const parts = jwt.split(".");
  if (parts.length !== 3 || !parts[1]) return null;
  try {
    return JSON.parse(
      Buffer.from(parts[1], "base64url").toString("utf8"),
    ) as GoogleIdTokenClaims;
  } catch {
    return null;
  }
}

function redirectToLogin(errorCode?: string): NextResponse {
  const target = new URL("/login", getAppUrl());
  if (errorCode) {
    target.searchParams.set("error", errorCode);
  }
  const response = NextResponse.redirect(target);
  response.cookies.set({
    ...getOAuthTxCookieOptions(),
    value: "",
    maxAge: 0,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}

/**
 * Handles Google's OAuth callback: verifies state/PKCE/nonce, exchanges the
 * authorization code directly with Google over TLS, validates the ID token
 * claims against `ALLOWED_EMAIL` (and optional `ALLOWED_GOOGLE_SUB`), and
 * issues a fixed 7-day signed `HttpOnly` session cookie.
 */
export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;

  if (searchParams.get("error")) {
    return redirectToLogin("cancelled");
  }

  const code = searchParams.get("code");
  const state = searchParams.get("state");
  const txCookie = req.cookies.get(getOAuthTxCookieName())?.value;
  const tx = verifyOAuthTransaction(txCookie);

  if (!code || !state || !tx || !timingSafeStringEqual(state, tx.state)) {
    return redirectToLogin("invalid_state");
  }

  let oauthConfig: ReturnType<typeof getGoogleOAuthConfig>;
  try {
    oauthConfig = getGoogleOAuthConfig();
  } catch (error) {
    console.error("Google OAuth callback misconfigured:", error);
    return redirectToLogin("misconfigured");
  }

  let idToken: string | undefined;
  try {
    const tokenRes = await fetch(GOOGLE_TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        code,
        client_id: oauthConfig.clientId,
        client_secret: oauthConfig.clientSecret,
        redirect_uri: oauthConfig.redirectUri,
        grant_type: "authorization_code",
        code_verifier: tx.codeVerifier,
      }),
      cache: "no-store",
    });

    if (!tokenRes.ok) {
      console.error("Google token exchange failed:", tokenRes.status);
      return redirectToLogin("oauth_failed");
    }

    const tokenBody = (await tokenRes.json()) as { id_token?: unknown };
    if (typeof tokenBody.id_token === "string") {
      idToken = tokenBody.id_token;
    }
  } catch (error) {
    console.error("Google token exchange error:", error);
    return redirectToLogin("oauth_failed");
  }

  if (!idToken) {
    return redirectToLogin("oauth_failed");
  }

  // Per OIDC Core §3.1.3.7, an ID token obtained directly from the token
  // endpoint over TLS with client_secret + PKCE may rely on TLS transport
  // integrity while still strictly validating iss, aud, exp, and nonce.
  const claims = decodeJwtPayload(idToken);
  if (
    !claims ||
    typeof claims.iss !== "string" ||
    !VALID_GOOGLE_ISSUERS.has(claims.iss) ||
    claims.aud !== oauthConfig.clientId ||
    typeof claims.exp !== "number" ||
    Date.now() >= claims.exp * 1000 ||
    typeof claims.nonce !== "string" ||
    !timingSafeStringEqual(claims.nonce, tx.nonce) ||
    typeof claims.sub !== "string" ||
    !claims.sub ||
    typeof claims.email !== "string"
  ) {
    return redirectToLogin("oauth_failed");
  }

  if (
    claims.email_verified !== true ||
    !isAllowedIdentity(claims.email, claims.sub)
  ) {
    return redirectToLogin("unauthorized");
  }

  const sessionToken = createSessionToken({
    email: claims.email,
    sub: claims.sub,
  });

  const redirectTarget = new URL(sanitizeNextPath(tx.next), getAppUrl());
  const response = NextResponse.redirect(redirectTarget);
  response.cookies.set({
    ...getOAuthTxCookieOptions(),
    value: "",
    maxAge: 0,
  });
  response.cookies.set({
    ...getSessionCookieOptions(),
    value: sessionToken,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}
