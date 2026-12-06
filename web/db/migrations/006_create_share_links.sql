-- Frozen, read-only document snapshots shared with external reviewers via
-- unguessable capability tokens. Each link locks a sanitized copy of the
-- document (stripped of owner/AI comment marks) so prose never shifts while
-- reviewers read and comment.
create table share_links (
  id             text primary key,
  document_id    text not null references documents(id) on delete cascade,
  token_salt     text not null,
  label          text not null default '',
  snapshot_title text not null,
  snapshot_doc   jsonb not null,
  source_rev     text not null,
  revoked_at     timestamptz,
  created_at     timestamptz not null default now(),
  unique (id, document_id)
);

create index share_links_document_idx
  on share_links (document_id, created_at desc);

-- Per-reviewer isolated feedback threads anchored to immutable UTF-16 segment
-- ranges in `share_links.snapshot_doc`. Reviewers only see threads matching
-- their own signed `author_id`, while the owner reviews all participants'
-- threads on `/feedback/[docId]`.
create table feedback_comments (
  id            text primary key,
  share_link_id text not null,
  document_id   text not null,
  status        text not null default 'open',
  author_id     text not null,
  author_name   text not null,
  anchor        jsonb not null,
  messages      jsonb not null default '[]'::jsonb,
  created_at    timestamptz not null default now(),
  updated_at    timestamptz not null default now(),
  foreign key (share_link_id, document_id)
    references share_links (id, document_id)
    on delete cascade
);

create index feedback_comments_link_author_status_idx
  on feedback_comments (share_link_id, author_id, status, created_at asc);

create index feedback_comments_doc_status_idx
  on feedback_comments (document_id, status, created_at asc);
