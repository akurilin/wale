import { withAuth } from "@/lib/auth/server";
import { listGrants, revokeGrant } from "@/lib/mcp/oauth";
import { noCache, OAuthError, oauthEndpoint, readOAuthBody } from "@/lib/mcp/oauth-http";

export const GET = withAuth(async () =>
  Response.json({ grants: await listGrants() }, { headers: noCache }),
);
export const DELETE = withAuth(
  oauthEndpoint(async (req) => {
    const { id } = await readOAuthBody(req);
    if (typeof id !== "string" || !id) throw new OAuthError("invalid_request", "Missing connection ID.");
    await revokeGrant(id);
    return Response.json({ ok: true }, { headers: noCache });
  }),
);
