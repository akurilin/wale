-- Soft-delete documents so accidental deletes keep content and comments intact.
alter table documents
  add column deleted_at timestamptz;

-- Append-only snapshots of previous document states, captured automatically
-- before assistant edits, restores, sharp shrinks, and periodic autosaves.
create table document_revisions (
  id          bigserial primary key,
  document_id text not null references documents(id) on delete cascade,
  title       text not null,
  doc         jsonb not null,
  reason      text not null default 'autosave',
  char_count  int not null default 0,
  created_at  timestamptz not null default now()
);

create index document_revisions_doc_created_idx
  on document_revisions (document_id, created_at desc, id desc);
