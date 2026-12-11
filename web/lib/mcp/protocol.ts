import { getAppUrl } from "@/lib/auth/session";

export const MCP_PATH = "/api/mcp";
export const RESOURCE_METADATA = "/.well-known/oauth-protected-resource";
export const AUTH_METADATA = "/.well-known/oauth-authorization-server";
export const MCP_SCOPE = "mcp:tools";
export const GRANT_TYPES = ["authorization_code", "refresh_token"] as const;
export const AUTHORIZE_PATH = "/oauth/authorize";
export const REGISTER_PATH = "/api/oauth/register";
export const TOKEN_PATH = "/api/oauth/token";
export const REVOKE_PATH = "/api/oauth/revoke";
export const resourceUrl = () => new URL(getAppUrl() + MCP_PATH).href;
