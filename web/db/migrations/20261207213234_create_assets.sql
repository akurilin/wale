-- Content-addressed binary storage for uploaded image assets. Kept in a
-- separate table so document queries and polling never touch `bytea` payloads,
-- and so moving to external object storage (e.g. R2) only swaps the storage
-- adapter behind `AssetStorage`.
create table asset_blobs (
  sha256     text primary key,
  data       bytea not null,
  byte_size  integer not null check (byte_size > 0),
  created_at timestamptz not null default now()
);

-- Workspace-wide immutable image asset metadata. Documents reference assets by
-- logical `assetId` (`id`) rather than storage URLs, keeping revisions, frozen
-- share snapshots, cross-document copy/paste, and Hugo exports decoupled from
-- storage details.
create table assets (
  id         text primary key,
  filename   text not null,
  mime_type  text not null,
  byte_size  integer not null check (byte_size > 0),
  width      integer not null check (width > 0),
  height     integer not null check (height > 0),
  sha256     text not null references asset_blobs(sha256) on delete restrict,
  created_at timestamptz not null default now()
);

create index assets_sha256_idx on assets (sha256);
create index assets_created_at_idx on assets (created_at desc);
