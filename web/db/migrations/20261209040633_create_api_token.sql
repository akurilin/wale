-- The single personal API token that lets an agent (e.g. one working in the
-- Hugo site repo) list articles and download Hugo bundles with
-- `Authorization: Bearer <token>`. Only a random salt is stored: the token is
-- re-derived from it with AUTH_SECRET, so the owner can copy it again any time
-- and a Postgres leak alone never yields a usable token. Rotating replaces
-- the salt, which instantly invalidates the previous token.
create table api_token (
  singleton    boolean primary key default true check (singleton),
  token_salt   text not null,
  created_at   timestamptz not null default now(),
  last_used_at timestamptz
);
