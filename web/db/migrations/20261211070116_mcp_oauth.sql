-- Dynamic public clients and single-use PKCE codes for browser-approved MCP access.
create table mcp_oauth_clients (
  client_id text primary key,
  client_name text not null,
  redirect_uris text[] not null,
  created_at timestamptz not null default now()
);

create table mcp_oauth_codes (
  code_hash text primary key,
  client_id text not null references mcp_oauth_clients(client_id) on delete cascade,
  redirect_uri text not null,
  code_challenge text not null,
  resource text not null,
  scope text not null,
  expires_at timestamptz not null,
  used_at timestamptz,
  created_at timestamptz not null default now()
);

-- One consent creates one grant. Revoking it disables every rotated token immediately.
create table mcp_oauth_grants (
  id text primary key,
  client_id text not null references mcp_oauth_clients(client_id) on delete cascade,
  client_name text not null,
  resource text not null,
  scope text not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz,
  revoked_at timestamptz
);

create table mcp_oauth_tokens (
  token_hash text primary key,
  token_type text not null check (token_type in ('access', 'refresh')),
  grant_id text not null references mcp_oauth_grants(id) on delete cascade,
  expires_at timestamptz not null,
  used_at timestamptz,
  revoked_at timestamptz,
  created_at timestamptz not null default now()
);
