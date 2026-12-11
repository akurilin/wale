import { getAppUrl } from "@/lib/auth/session";
import {
  AUTHORIZE_PATH,
  GRANT_TYPES,
  MCP_SCOPE,
  REGISTER_PATH,
  REVOKE_PATH,
  TOKEN_PATH,
} from "@/lib/mcp/protocol";

export function GET() {
  const issuer = getAppUrl();
  return Response.json(
    {
      issuer,
      authorization_endpoint: issuer + AUTHORIZE_PATH,
      token_endpoint: issuer + TOKEN_PATH,
      registration_endpoint: issuer + REGISTER_PATH,
      revocation_endpoint: issuer + REVOKE_PATH,
      response_types_supported: ["code"],
      grant_types_supported: GRANT_TYPES,
      token_endpoint_auth_methods_supported: ["none"],
      revocation_endpoint_auth_methods_supported: ["none"],
      code_challenge_methods_supported: ["S256"],
      scopes_supported: [MCP_SCOPE],
    },
    { headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } },
  );
}
