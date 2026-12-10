import { getSql } from "@/lib/db/client";
import {
  buildApiToken,
  generateApiTokenSalt,
  readBearerApiToken,
  timingSafeStringEqual,
} from "./session";

/** What Settings shows about the personal API token. */
export type ApiTokenInfo = {
  allowImport: boolean;
  token: string;
  createdAt: string;
  lastUsedAt: string | null;
};

type ApiTokenRow = {
  allow_import: boolean;
  token_salt: string;
  created_at: Date;
  last_used_at: Date | null;
};

function toInfo(row: ApiTokenRow): ApiTokenInfo {
  return {
    allowImport: row.allow_import,
    token: buildApiToken(row.token_salt),
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
  };
}

/** Returns the current token, or `null` when none has been generated yet. */
export async function readApiToken(): Promise<ApiTokenInfo | null> {
  const sql = getSql();
  const [row] = await sql<ApiTokenRow[]>`
    select token_salt, allow_import, created_at, last_used_at from api_token
  `;
  return row ? toInfo(row) : null;
}

/**
 * Generates the first token, or returns the existing one untouched, so a
 * stale Settings tab clicking "Generate" never silently rotates a token an
 * agent is already using.
 */
export async function createApiToken(): Promise<ApiTokenInfo> {
  const sql = getSql();
  await sql`
    insert into api_token (token_salt)
    values (${generateApiTokenSalt()})
    on conflict (singleton) do nothing
  `;
  const current = await readApiToken();
  if (!current) throw new Error("API token missing right after insert.");
  return current;
}

/**
 * Replaces the token. A fresh salt means a fresh token, so whatever agent
 * held the old one is locked out at once.
 */
export async function rotateApiToken(): Promise<ApiTokenInfo> {
  const sql = getSql();
  const [row] = await sql<ApiTokenRow[]>`
    insert into api_token (token_salt)
    values (${generateApiTokenSalt()})
    on conflict (singleton) do update
    set token_salt = excluded.token_salt,
        created_at = now(),
        allow_import = false,
        last_used_at = null
    returning token_salt, allow_import, created_at, last_used_at
  `;
  return toInfo(row);
}

/**
 * Checks the request's bearer token against the stored one and stamps
 * `last_used_at`, so Settings can show that the agent's pulls are working.
 */
export async function verifyApiTokenRequest(
  req: Request,
): Promise<{ allowImport: boolean } | null> {
  const presented = readBearerApiToken(req);
  if (!presented) return null;

  const sql = getSql();
  const [row] = await sql<Pick<ApiTokenRow, "token_salt" | "allow_import">[]>`
    select token_salt, allow_import from api_token
  `;
  if (
    !row ||
    !timingSafeStringEqual(presented, buildApiToken(row.token_salt))
  ) {
    return null;
  }

  // Match the salt, so a request racing a rotation can't mark the new,
  // unused token as used.
  await sql`
    update api_token set last_used_at = now()
    where token_salt = ${row.token_salt}
  `;
  return { allowImport: row.allow_import };
}

export async function setImportAccess(allowed: boolean) {
  const sql = getSql();
  const [row] = await sql<ApiTokenRow[]>`
    update api_token set allow_import = ${allowed}
    returning token_salt, allow_import, created_at, last_used_at
  `;
  return row ? toInfo(row) : null;
}
