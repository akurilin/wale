-- Allow review links to stay live (tracking the latest saved document) until
-- the first reviewer comment atomically locks a sanitized snapshot in place.
alter table share_links
  add column locked_at timestamptz;

-- Preserve all previously created share links as already locked at creation.
update share_links
set locked_at = created_at
where locked_at is null;

alter table share_links
  alter column snapshot_title drop not null,
  alter column snapshot_doc drop not null,
  alter column source_rev drop not null;

alter table share_links
  add constraint share_links_snapshot_lock_consistency
  check (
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
  );
