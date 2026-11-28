-- Per-document inline comment threads.
-- Anchors live inside `documents.doc` as Plate inline marks (`comment_<id>: true`),
-- while each thread's status, snapshot of originally quoted text, and
-- conversation messages live here. Separating threads from `documents.doc`
-- avoids save races and lets Cmd+Z restore deleted text + comment bubbles
-- seamlessly because the thread row stays intact.
create table document_comments (
  id          text primary key,
  document_id text not null references documents(id) on delete cascade,
  status      text not null default 'open',
  quoted_text text not null default '',
  messages    jsonb not null default '[]'::jsonb,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now()
);

create index document_comments_doc_status_idx
  on document_comments (document_id, status, created_at asc);
