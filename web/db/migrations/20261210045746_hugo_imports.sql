-- Existing tokens remain download-only until the owner opts into imports.
alter table api_token add column allow_import boolean not null default false;

-- Identify retries by source file even after the writer edits or renames it.
alter table documents
  add column source_path text,
  add column source_hash text;
create unique index active_document_source on documents (source_path)
  where deleted_at is null;
