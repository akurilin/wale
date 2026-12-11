import { constants as http } from "node:http2";
import { registerClient } from "@/lib/mcp/oauth";
import { noCache, oauthEndpoint, readOAuthBody } from "@/lib/mcp/oauth-http";
import { GRANT_TYPES } from "@/lib/mcp/protocol";

export const POST = oauthEndpoint(async (req) => {
  const client = await registerClient(await readOAuthBody(req));
  return Response.json(
    { ...client, token_endpoint_auth_method: "none", grant_types: GRANT_TYPES, response_types: ["code"] },
    { status: http.HTTP_STATUS_CREATED, headers: noCache },
  );
});
