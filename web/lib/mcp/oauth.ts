import { createHash, createHmac, randomBytes, randomUUID } from "node:crypto";
import { BlockList, isIP } from "node:net";
import type { TransactionSql } from "postgres";
import { requireAuthSecret, timingSafeStringEqual } from "@/lib/auth/session";
import { getSql } from "@/lib/db/client";
import { MCP_SCOPE, resourceUrl } from "./protocol";
import { OAuthError } from "./oauth-http";

const ACCESS_PREFIX = "wale_mcp_at_";
const REFRESH_PREFIX = "wale_mcp_rt_";
const CODE_PREFIX = "wale_mcp_code_";
const ACCESS_TTL_SECONDS = 60 * 60;
const REFRESH_GRACE_SECONDS = 60;
const MAX_STATE_LENGTH = 1024;
const RETENTION = "24 hours";
const MAX_REDIRECT_URI_LENGTH = 2048;
const MAX_REDIRECTS = 8;
const MAX_CLIENT_NAME = 100;
const S256_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;
const ACCEPTED_SCOPES = new Set([MCP_SCOPE, "offline_access"]);
const LOOPBACK = new Set(["127.0.0.1", "localhost", "[::1]"]);
const NATIVE_SCHEMES = new Set(["cursor:", "vscode:", "vscode-insiders:", "antigravity:", "windsurf:"]);
const REVERSE_DNS_SCHEME = /^[a-z][a-z0-9-]*(?:\.[a-z0-9][a-z0-9-]*)+:$/;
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
  if (typeof raw !== "string" || raw.length > MAX_REDIRECT_URI_LENGTH || /[\s\\#\p{Cc}\p{Cf}]/u.test(raw))
    return false;
  if (!URL.canParse(raw)) return false;
  const url = new URL(raw);
  const afterScheme = raw.slice(raw.indexOf(":") + 1);
  const authority = afterScheme.startsWith("//") ? afterScheme.slice(2).split(/[/?]/, 1)[0] : "";
  if (authority.includes("@") || url.username || url.password) return false;
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    // RFC 8252 apps use scheme:/path. Editors such as Cursor use scheme://host/path.
    return (
      (NATIVE_SCHEMES.has(url.protocol) || REVERSE_DNS_SCHEME.test(url.protocol)) &&
      (authority.length > 0 || /^\/[^/]/.test(afterScheme))
    );
  }
  if (!authority) return false;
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

async function cleanExpiredCredentials() {
  const sql = getSql();
  // Registration drives collection even if a public client never completes consent.
  await sql.begin(async (tx) => {
    await tx`delete from mcp_oauth_codes where expires_at < now() - ${RETENTION}::interval`;
    await tx`delete from mcp_oauth_tokens t using mcp_oauth_grants g where t.grant_id = g.id
      and least(t.expires_at, t.revoked_at, g.revoked_at) < now() - ${RETENTION}::interval`;
    await tx`delete from mcp_oauth_clients c where c.created_at < now() - ${RETENTION}::interval
      and not exists (select 1 from mcp_oauth_grants where client_id = c.client_id)
      and not exists (select 1 from mcp_oauth_codes where client_id = c.client_id and expires_at > now())`;
  });
}

export async function registerClient(body: Record<string, unknown>) {
  const redirects = body.redirect_uris;
  if (
    !Array.isArray(redirects) ||
    !redirects.length ||
    redirects.length > MAX_REDIRECTS ||
    !redirects.every(validRedirect)
  ) {
    throw new OAuthError("invalid_redirect_uri", "Register a public HTTPS, loopback HTTP, or native app callback.");
  }
  const name =
    typeof body.client_name === "string"
      ? body.client_name
          .replace(/[\p{Cc}\p{Cf}]/gu, "")
          .trim()
          .slice(0, MAX_CLIENT_NAME)
      : "";
  const callback = new URL(redirects[0]);
  const clientName = name || (callback.host || callback.protocol).slice(0, MAX_CLIENT_NAME);
  const clientId = randomUUID();
  const sql = getSql();
  await cleanExpiredCredentials();
  await sql`insert into mcp_oauth_clients (client_id, client_name, redirect_uris)
    values (${clientId}, ${clientName}, ${redirects})`;
  return { client_id: clientId, client_name: clientName, redirect_uris: redirects };
}

function normalizedResource(raw: unknown) {
  const resource = resourceUrl();
  if (raw === undefined) return resource;
  const href = typeof raw === "string" && URL.canParse(raw) ? new URL(raw).href : null;
  if (href !== resource && href !== resource + "/") {
    throw new OAuthError("invalid_target", "The resource must be this workspace's MCP endpoint.");
  }
  return resource;
}

function validateScope(scope: unknown) {
  if (scope === undefined || (typeof scope === "string" && !scope.trim())) return;
  if (typeof scope !== "string" || !scope.trim().split(/\s+/).every((name) => ACCEPTED_SCOPES.has(name)))
    throw new OAuthError("invalid_scope", "Unsupported permissions.");
}

export function validState(state: unknown): state is string {
  return typeof state === "string" && state.length <= MAX_STATE_LENGTH;
}

export async function verifyConsentClient({ client_id, redirect_uri }: Record<string, unknown>) {
  if (typeof client_id !== "string" || typeof redirect_uri !== "string")
    throw new OAuthError("invalid_request", "Missing client or redirect URI.");
  const [client] = await getSql()`select client_name from mcp_oauth_clients
    where client_id = ${client_id} and ${redirect_uri} = any(redirect_uris)`;
  if (!client) throw new OAuthError("invalid_request", "Unknown client or unregistered redirect URI.");
  return { clientId: client_id, clientName: String(client.client_name), redirectUri: redirect_uri };
}

export function validateConsent(
  params: Record<string, unknown>,
  client: Awaited<ReturnType<typeof verifyConsentClient>>,
) {
  const { response_type, code_challenge, code_challenge_method, scope, state } = params;
  if (typeof response_type !== "string")
    throw new OAuthError("invalid_request", "Missing or invalid response type.");
  if (response_type !== "code")
    throw new OAuthError("unsupported_response_type", "This client must request an authorization code.");
  if (
    code_challenge_method !== "S256" ||
    typeof code_challenge !== "string" ||
    !S256_CHALLENGE.test(code_challenge)
  ) {
    throw new OAuthError(
      "invalid_request",
      "This client must request an authorization code with S256 PKCE.",
    );
  }
  validateScope(scope);
  if (state !== undefined && !validState(state))
    throw new OAuthError("invalid_request", "Invalid state.");
  return {
    ...client,
    state,
    challenge: code_challenge,
    resource: normalizedResource(params.resource),
    scope: MCP_SCOPE,
  };
}

const digest = (raw: string) => createHmac("sha256", requireAuthSecret()).update(raw).digest("hex");
const opaque = (prefix: string) => prefix + randomBytes(32).toString("base64url");

export async function issueCode(consent: ReturnType<typeof validateConsent>) {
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
  validateScope(body.scope);
  const result = await getSql().begin(async (tx) => {
    const hash = digest(refresh_token);
    const [row] =
      await tx`select t.used_at, t.used_at + ${REFRESH_GRACE_SECONDS} * interval '1 second' < now() as replay,
      t.expires_at <= now() as expired, g.id from mcp_oauth_tokens t join mcp_oauth_grants g on g.id = t.grant_id
      where token_hash = ${hash} and token_type = 'refresh' and g.client_id = ${client_id} and g.resource = ${resource}
      and t.revoked_at is null and g.revoked_at is null for update`;
    if (!row) throw invalidGrant();
    if (row.replay) {
      // Commit replay revocation before returning an OAuth error to the caller.
      await tx`update mcp_oauth_grants set revoked_at = now() where id = ${row.id}`;
      return null;
    }
    if (row.expired) throw invalidGrant();
    // Concurrent processes each get a usable pair. Only first use starts the grace period.
    if (!row.used_at) await tx`update mcp_oauth_tokens set used_at = now() where token_hash = ${hash}`;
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
    from mcp_oauth_grants g where revoked_at is null and exists (
      select 1 from mcp_oauth_tokens t where t.grant_id = g.id and t.revoked_at is null and t.expires_at > now()
    ) order by created_at desc`;
}

export async function revokeGrant(id: string) {
  await getSql()`update mcp_oauth_grants set revoked_at = now() where id = ${id} and revoked_at is null`;
}
