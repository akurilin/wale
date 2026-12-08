-- Move snapshot locking from per-link (`share_links`) to per-reviewer
-- (`reviewer_copies`), enforce one active share link per document, and enforce
-- case-insensitive unique reviewer display names per share link.
--
-- Legacy nullable columns on `share_links` (`label`, `snapshot_title`,
-- `snapshot_doc`, `source_rev`, `locked_at`) are intentionally retained in this
-- migration so an already-running release continues serving cleanly during
-- pre-deploy cutover or rollback.

-- Prevent concurrent comment inserts during backfill and avoid lock-order
-- cycles with older transactions that read `feedback_comments` before updating
-- `share_links`.
lock table share_links, feedback_comments in share row exclusive mode;

create table reviewer_copies (
  id             text primary key,
  document_id    text not null references documents(id) on delete cascade,
  share_link_id  text not null,
  reviewer_id    text not null,
  reviewer_name  text not null,
  snapshot_title text,
  snapshot_doc   jsonb,
  source_rev     text,
  locked_at      timestamptz,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now(),
  unique (id, document_id),
  unique (share_link_id, reviewer_id),
  foreign key (share_link_id, document_id)
    references share_links (id, document_id)
    on delete cascade,
  constraint reviewer_copies_snapshot_lock_consistency check (
    (
      locked_at is null
      and snapshot_title is null
      and snapshot_doc is null
      and source_rev is null
    )
    or (
      locked_at is not null
      and snapshot_title is not null
      and snapshot_doc is not null
      and source_rev is not null
    )
  )
);

create index reviewer_copies_document_idx
  on reviewer_copies (document_id, created_at desc);

create unique index reviewer_copies_link_name_unique_idx
  on reviewer_copies (share_link_id, lower(reviewer_name));

-- Backfill one reviewer copy per existing (share_link_id, author_id) pair,
-- auto-disambiguating duplicate names per share link (e.g. "Phil", "Phil 2").
do $$
declare
  rec record;
  base_name text;
  candidate text;
  suffix text;
  n integer;
  copy_id text;
begin
  for rec in
    select
      fc.document_id,
      fc.share_link_id,
      fc.author_id,
      (
        array_agg(fc.author_name order by fc.updated_at desc, fc.id desc)
      )[1] as latest_name,
      min(fc.created_at) as first_at,
      max(fc.updated_at) as last_at,
      sl.snapshot_title,
      sl.snapshot_doc,
      sl.source_rev,
      sl.locked_at
    from feedback_comments fc
    join share_links sl
      on sl.id = fc.share_link_id
     and sl.document_id = fc.document_id
    group by
      fc.document_id,
      fc.share_link_id,
      fc.author_id,
      sl.snapshot_title,
      sl.snapshot_doc,
      sl.source_rev,
      sl.locked_at
    order by min(fc.created_at) asc, fc.share_link_id asc, fc.author_id asc
  loop
    base_name := btrim(regexp_replace(coalesce(rec.latest_name, ''), '\s+', ' ', 'g'));
    if base_name = '' then
      base_name := 'Reviewer';
    end if;
    base_name := left(base_name, 60);

    candidate := base_name;
    n := 2;
    while exists (
      select 1
      from reviewer_copies rc
      where rc.share_link_id = rec.share_link_id
        and lower(rc.reviewer_name) = lower(candidate)
    ) loop
      suffix := ' ' || n::text;
      candidate := rtrim(left(base_name, 60 - length(suffix))) || suffix;
      n := n + 1;
    end loop;

    copy_id := 'cp_' || substr(md5(rec.share_link_id || ':' || rec.author_id), 1, 16);

    insert into reviewer_copies (
      id,
      document_id,
      share_link_id,
      reviewer_id,
      reviewer_name,
      snapshot_title,
      snapshot_doc,
      source_rev,
      locked_at,
      created_at,
      updated_at
    )
    values (
      copy_id,
      rec.document_id,
      rec.share_link_id,
      rec.author_id,
      candidate,
      rec.snapshot_title,
      rec.snapshot_doc,
      rec.source_rev,
      rec.locked_at,
      rec.first_at,
      rec.last_at
    );
  end loop;
end $$;

alter table feedback_comments
  add column reviewer_copy_id text;

update feedback_comments fc
set
  reviewer_copy_id = rc.id,
  author_name = rc.reviewer_name
from reviewer_copies rc
where rc.share_link_id = fc.share_link_id
  and rc.document_id = fc.document_id
  and rc.reviewer_id = fc.author_id;

alter table feedback_comments
  alter column reviewer_copy_id set not null;

alter table feedback_comments
  add constraint feedback_comments_reviewer_copy_fk
  foreign key (reviewer_copy_id, document_id)
  references reviewer_copies (id, document_id)
  on delete cascade;

create index feedback_comments_copy_status_idx
  on feedback_comments (reviewer_copy_id, status, created_at asc);

-- Revoke any pre-existing locked share links so a legacy frozen URL can never
-- begin serving newer live draft edits to visitors without a matching cookie.
-- All collected comments and their frozen snapshots remain preserved on
-- `reviewer_copies`.
update share_links
set revoked_at = now()
where locked_at is not null
  and revoked_at is null;

-- Collapse any remaining multiple active unlocked links on the same document so
-- at most one active link exists per document.
with ranked as (
  select
    id,
    row_number() over (
      partition by document_id
      order by created_at desc, id desc
    ) as rn
  from share_links
  where revoked_at is null
)
update share_links sl
set revoked_at = now()
from ranked r
where sl.id = r.id
  and r.rn > 1;

create unique index share_links_one_active_per_doc_idx
  on share_links (document_id)
  where revoked_at is null;
