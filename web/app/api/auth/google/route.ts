import { type NextRequest, NextResponse } from "next/server";
import {
  createOAuthTransaction,
  getAppUrl,
  getGoogleOAuthConfig,
  getOAuthTxCookieOptions,
} from "@/lib/auth/session";

const GOOGLE_AUTHORIZE_URL = "https://accounts.google.com/o/oauth2/v2/auth";

/**
 * Initiates Google OIDC Authorization Code flow with PKCE, state, and nonce.
 * Never sets `login_hint` so the configured owner email is not disclosed to
 * unauthenticated visitors.
 */
export async function GET(req: NextRequest) {
  let oauthConfig: ReturnType<typeof getGoogleOAuthConfig>;
  let tx: ReturnType<typeof createOAuthTransaction>;
  try {
    oauthConfig = getGoogleOAuthConfig();
    tx = createOAuthTransaction(req.nextUrl.searchParams.get("next"));
  } catch (error) {
    console.error("Google sign-in is misconfigured:", error);
    return NextResponse.redirect(
      new URL("/login?error=misconfigured", getAppUrl()),
    );
  }

  const authorizeUrl = new URL(GOOGLE_AUTHORIZE_URL);
  authorizeUrl.searchParams.set("client_id", oauthConfig.clientId);
  authorizeUrl.searchParams.set("redirect_uri", oauthConfig.redirectUri);
  authorizeUrl.searchParams.set("response_type", "code");
  authorizeUrl.searchParams.set("scope", "openid email");
  authorizeUrl.searchParams.set("state", tx.state);
  authorizeUrl.searchParams.set("nonce", tx.nonce);
  authorizeUrl.searchParams.set("code_challenge", tx.codeChallenge);
  authorizeUrl.searchParams.set("code_challenge_method", "S256");
  authorizeUrl.searchParams.set("prompt", "select_account");

  const response = NextResponse.redirect(authorizeUrl);
  response.cookies.set({
    ...getOAuthTxCookieOptions(),
    value: tx.token,
  });
  response.headers.set("cache-control", "no-store");
  return response;
}
