import { exchangeToken } from "@/lib/mcp/oauth";
import { noCache, oauthEndpoint, readOAuthBody } from "@/lib/mcp/oauth-http";

export const POST = oauthEndpoint(async (req) =>
  Response.json(await exchangeToken(await readOAuthBody(req)), { headers: noCache }),
);
