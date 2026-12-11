import { revokeToken } from "@/lib/mcp/oauth";
import { noCache, oauthEndpoint, readOAuthBody } from "@/lib/mcp/oauth-http";

export const POST = oauthEndpoint(async (req) => {
  await revokeToken(await readOAuthBody(req));
  return new Response(null, { headers: noCache });
});
