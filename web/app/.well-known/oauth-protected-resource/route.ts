import { getAppUrl } from "@/lib/auth/session";
import { MCP_SCOPE, resourceUrl } from "@/lib/mcp/protocol";

export function GET() {
  return Response.json(
    {
      resource: resourceUrl(),
      authorization_servers: [getAppUrl()],
      bearer_methods_supported: ["header"],
      scopes_supported: [MCP_SCOPE],
    },
    { headers: { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" } },
  );
}
