-- One row per document. The `doc` column holds the TipTap JSON tree, `meta`
-- holds per-document settings such as token usage and the selected model, and
-- `messages` holds the assistant chat history for that document.
--
-- `is_temporary` splits documents into two namespaces: the real workspace and
-- a scratch space that tests and `?tmp=true` URLs use, so they never touch the
-- real documents.
create table documents (
  is_temporary boolean not null default false,
  filename     text not null,
  doc          jsonb not null,
  meta         jsonb not null default '{"usage": {}}'::jsonb,
  messages     jsonb not null default '[]'::jsonb,
  created_at   timestamptz not null default now(),
  updated_at   timestamptz not null default now(),
  primary key (is_temporary, filename)
);
