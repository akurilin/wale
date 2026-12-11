import { createHash, randomBytes, randomUUID } from "node:crypto";
import { BlockList, isIP } from "node:net";
import type { TransactionSql } from "postgres";
import { timingSafeStringEqual } from "@/lib/auth/session";
import { getSql } from "@/lib/db/client";
import { MCP_SCOPE, resourceUrl } from "./protocol";
import { OAuthError } from "./oauth-http";

const ACCESS_PREFIX = "wale_mcp_at_";
const REFRESH_PREFIX = "wale_mcp_rt_";
const CODE_PREFIX = "wale_mcp_code_";
const ACCESS_TTL_SECONDS = 60 * 60;
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_REDIRECTS = 8;
const MAX_CLIENT_NAME = 100;
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const privateV4 = new BlockList();
for (const [ip, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.0.2.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["198.51.100.0", 24],
  ["203.0.113.0", 24],
  ["224.0.0.0", 3],
] as const)
  privateV4.addSubnet(ip, bits);

function validRedirect(raw: unknown): raw is string {
  if (typeof raw !== "string" || raw.length > MAX_REDIRECT_URI_LENGTH || /[\s\\#]/.test(raw) || !/^https?:\/\//.test(raw))
    return false;
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  const authority = raw.slice(raw.indexOf("//") + 2).split(/[/?]/, 1)[0];
  if (!authority || authority.includes("@") || url.username || url.password) return false;
  if (url.protocol === "http:") return LOOPBACK.has(authority.toLowerCase().replace(/:\d+$/, ""));
  const host = url.hostname.replace(/\.$/, "");
  if (isIP(host) === 4) return !privateV4.check(host);
  if (host.startsWith("[")) return /^\[[23][0-9a-f]{3}:/.test(host) && !host.startsWith("[2001:db8:");
  return (
    host.includes(".") &&
    host.split(".").every((label) => /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?$/.test(label)) &&
    !/\.(localhost|local|internal|lan|home|test|invalid)$|\.home\.arpa$/.test(host)
  );
}

export async function registerClient(body: Record<string, unknown>) {
  const redirects = body.redirect_uris;
  if (
    !Array.isArray(redirects) ||
    !redirects.length ||
    redirects.length > MAX_REDIRECTS ||
    !redirects.every(validRedirect)
  ) {
    throw new OAuthError("invalid_redirect_uri", "Register public HTTPS or loopback HTTP callback URLs.");
  }
  const name =
    typeof body.client_name === "string"
      ? body.client_name
          .replace(/[\p{Cc}\p{Cf}]/gu, "")
          .trim()
          .slice(0, MAX_CLIENT_NAME)
      : "";
  const clientName = name || new URL(redirects[0]).host.slice(0, MAX_CLIENT_NAME);
  const clientId = randomUUID();
  const sql = getSql();
  await sql`insert into mcp_oauth_clients (client_id, client_name, redirect_uris)
    values (${clientId}, ${clientName}, ${redirects})`;
  return { client_id: clientId, client_name: clientName, redirect_uris: redirects };
}

function normalizedResource(raw: unknown) {
  if (raw === undefined) return resourceUrl();
  if (typeof raw !== "string" || !URL.canParse(raw) || new URL(raw).href !== resourceUrl()) {
    throw new OAuthError("invalid_target", "The resource must be this workspace's MCP endpoint.");
  }
  return resourceUrl();
}

export async function validateConsent(params: Record<string, unknown>) {
  const { client_id, redirect_uri, response_type, code_challenge, code_challenge_method, scope, state } =
    params;
  if (typeof client_id !== "string" || typeof redirect_uri !== "string")
    throw new OAuthError("invalid_request", "Missing client or redirect URI.");
  const [client] = await getSql()`select client_name from mcp_oauth_clients
    where client_id = ${client_id} and ${redirect_uri} = any(redirect_uris)`;
  if (!client) throw new OAuthError("invalid_request", "Unknown client or unregistered redirect URI.");
  if (
    response_type !== "code" ||
    code_challenge_method !== "S256" ||
    typeof code_challenge !== "string" ||
    !S256_CHALLENGE.test(code_challenge)
  ) {
    throw new OAuthError(
      "invalid_request",
      "This client must request an authorization code with S256 PKCE.",
    );
  }
  if (scope !== undefined && scope !== MCP_SCOPE)
    throw new OAuthError("invalid_scope", "Unsupported permissions.");
  if (state !== undefined && typeof state !== "string")
    throw new OAuthError("invalid_request", "Invalid state.");
  return {
    clientId: client_id,
    clientName: String(client.client_name),
    redirectUri: redirect_uri,
    state,
    challenge: code_challenge,
    resource: normalizedResource(params.resource),
    scope: MCP_SCOPE,
  };
}

const digest = (raw: string) => createHash("sha256").update(raw).digest("hex");
const opaque = (prefix: string) => prefix + randomBytes(32).toString("base64url");

export async function issueCode(consent: Awaited<ReturnType<typeof validateConsent>>) {
  const code = opaque(CODE_PREFIX);
  await getSql()`insert into mcp_oauth_codes (code_hash, client_id, redirect_uri, code_challenge, resource, scope, expires_at)
    values (${digest(code)}, ${consent.clientId}, ${consent.redirectUri}, ${consent.challenge}, ${consent.resource}, ${consent.scope}, now() + interval '5 minutes')`;
  return code;
}

async function issueTokens(tx: TransactionSql, grant: string) {
  const access = opaque(ACCESS_PREFIX);
  const refresh = opaque(REFRESH_PREFIX);
  await tx`insert into mcp_oauth_tokens (token_hash, token_type, grant_id, expires_at) values
    (${digest(access)}, 'access', ${grant}, now() + ${ACCESS_TTL_SECONDS} * interval '1 second'),
    (${digest(refresh)}, 'refresh', ${grant}, now() + interval '30 days')`;
  return {
    access_token: access,
    refresh_token: refresh,
    token_type: "Bearer",
    expires_in: ACCESS_TTL_SECONDS,
    scope: MCP_SCOPE,
  };
}

const invalidGrant = () =>
  new OAuthError("invalid_grant", "The authorization grant is invalid or has expired.");

export async function exchangeToken(body: Record<string, unknown>) {
  const { client_id, code, redirect_uri, code_verifier, refresh_token } = body;
  if (typeof client_id !== "string") throw new OAuthError("invalid_request", "Missing client_id.");
  const resource = normalizedResource(body.resource);
  if (body.grant_type === "authorization_code") {
    if (
      typeof code !== "string" ||
      typeof redirect_uri !== "string" ||
      typeof code_verifier !== "string" ||
      !PKCE_VERIFIER.test(code_verifier)
    )
      throw invalidGrant();
    return getSql().begin(async (tx) => {
      const [row] = await tx`update mcp_oauth_codes set used_at = now()
        where code_hash = ${digest(code)} and used_at is null and expires_at > now()
        and client_id = ${client_id} and redirect_uri = ${redirect_uri} and resource = ${resource}
        returning code_challenge, scope`;
      const challenge = createHash("sha256").update(code_verifier).digest("base64url");
      if (!row || !timingSafeStringEqual(row.code_challenge, challenge)) throw invalidGrant();
      const id = randomUUID();
      await tx`insert into mcp_oauth_grants (id, client_id, client_name, resource, scope)
        select ${id}, client_id, client_name, ${resource}, ${row.scope} from mcp_oauth_clients where client_id = ${client_id}`;
      return issueTokens(tx, id);
    });
  }
  if (body.grant_type !== "refresh_token")
    throw new OAuthError("unsupported_grant_type", "Unsupported grant type.");
  if (typeof refresh_token !== "string") throw invalidGrant();
  if (body.scope !== undefined && body.scope !== MCP_SCOPE)
    throw new OAuthError("invalid_scope", "Unsupported permissions.");
  const result = await getSql().begin(async (tx) => {
    const hash = digest(refresh_token);
    const [row] =
      await tx`select t.used_at, t.expires_at <= now() as expired, g.id from mcp_oauth_tokens t join mcp_oauth_grants g on g.id = t.grant_id
      where token_hash = ${hash} and token_type = 'refresh' and g.client_id = ${client_id} and g.resource = ${resource}
      and t.revoked_at is null and g.revoked_at is null for update`;
    if (!row) throw invalidGrant();
    if (row.used_at) {
      // Commit replay revocation before returning an OAuth error to the caller.
      await tx`update mcp_oauth_grants set revoked_at = now() where id = ${row.id}`;
      return null;
    }
    if (row.expired) throw invalidGrant();
    await tx`update mcp_oauth_tokens set used_at = now() where token_hash = ${hash}`;
    await tx`update mcp_oauth_grants set last_used_at = now() where id = ${row.id}`;
    return issueTokens(tx, row.id);
  });
  if (!result) throw invalidGrant();
  return result;
}

export async function revokeToken(body: Record<string, unknown>) {
  const { token, client_id } = body;
  if (typeof token !== "string" || (client_id !== undefined && typeof client_id !== "string"))
    throw new OAuthError("invalid_request", "Invalid token or client.");
  // Match the client before marking the token. Revoking its grant also invalidates sibling tokens.
  await getSql()`
    with revoked as (
      update mcp_oauth_tokens t set revoked_at = coalesce(t.revoked_at, now())
      from mcp_oauth_grants g
      where t.token_hash = ${digest(token)} and t.grant_id = g.id
        and g.client_id = coalesce(${client_id ?? null}, g.client_id)
      returning t.grant_id
    )
    update mcp_oauth_grants set revoked_at = now()
    where id in (select grant_id from revoked) and revoked_at is null
  `;
}

export async function authorizeBearer(req: Request) {
  const match = /^Bearer (wale_mcp_at_[a-z0-9_-]{43})$/i.exec(req.headers.get("authorization") ?? "");
  if (!match) return false;
  const rows = await getSql()`update mcp_oauth_grants g set last_used_at = now()
    from mcp_oauth_tokens t where t.token_hash = ${digest(match[1])} and t.token_type = 'access'
    and t.expires_at > now() and t.revoked_at is null and t.grant_id = g.id and g.revoked_at is null
    and g.resource = ${resourceUrl()} and g.scope = ${MCP_SCOPE} returning g.id`;
  return rows.length === 1;
}

export async function listGrants() {
  return getSql()`select id, client_name as "clientName", created_at as "connectedAt", last_used_at as "lastUsedAt"
    from mcp_oauth_grants where revoked_at is null order by created_at desc`;
}

export async function revokeGrant(id: string) {
  await getSql()`update mcp_oauth_grants set revoked_at = now() where id = ${id} and revoked_at is null`;
}
