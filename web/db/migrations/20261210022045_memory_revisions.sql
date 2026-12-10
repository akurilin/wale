-- memory_revisions
-- Runs inside a transaction via web/db/migrate.mjs.

-- One private, workspace-wide Markdown document with a bounded undo history.
create table memory_revisions (
  id bigint generated always as identity primary key,
  content text not null check (octet_length(content) <= 4096),
  created_at timestamptz not null default now()
);
