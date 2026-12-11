import { constants as http } from "node:http2";
import { withAuth } from "@/lib/auth/server";
import { issueCode, validateConsent, verifyConsentClient } from "@/lib/mcp/oauth";
import { noCache, OAuthError, oauthEndpoint, readOAuthBody } from "@/lib/mcp/oauth-http";

export const POST = withAuth(
  oauthEndpoint(async (req) => {
    const body = await readOAuthBody(req);
    const consent = validateConsent(body, await verifyConsentClient(body));
    const url = new URL(consent.redirectUri);
    if (body.decision === "approve") url.searchParams.set("code", await issueCode(consent));
    else if (body.decision === "deny") url.searchParams.set("error", "access_denied");
    else throw new OAuthError("invalid_request", "Choose Approve or Deny.");
    if (consent.state !== undefined) url.searchParams.set("state", consent.state);
    return new Response(null, {
      status: http.HTTP_STATUS_SEE_OTHER,
      headers: { ...noCache, Location: url.href },
    });
  }),
);
