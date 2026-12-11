import { constants as http } from "node:http2";
import { getAppUrl } from "@/lib/auth/session";
import { authorizeBearer } from "@/lib/mcp/oauth";
import { RESOURCE_METADATA } from "@/lib/mcp/protocol";
import { mcpHandler } from "@/lib/mcp/server";

async function dispatch(req: Request) {
  if (!(await authorizeBearer(req))) {
    return Response.json(
      { error: "invalid_token" },
      {
        status: http.HTTP_STATUS_UNAUTHORIZED,
        headers: {
          "WWW-Authenticate": `Bearer resource_metadata="${getAppUrl()}${RESOURCE_METADATA}"`,
          "Cache-Control": "private, no-store",
        },
      },
    );
  }
  const res = await mcpHandler.fetch(req);
  res.headers.set("Cache-Control", "private, no-store");
  return res;
}

export { dispatch as GET, dispatch as POST, dispatch as DELETE };
