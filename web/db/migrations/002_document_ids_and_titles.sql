-- Replace filename-based primary keys with stable random document IDs and
-- freeform user-facing titles. Existing documents keep their content, metadata,
-- and chat messages; their title is initialized from the old filename without
-- the `.json` suffix.
alter table documents
  add column id text,
  add column title text;

update documents
set
  id = substr(md5(random()::text || clock_timestamp()::text || filename), 1, 12),
  title = regexp_replace(filename, '\.json$', '');

alter table documents
  alter column id set not null,
  alter column title set not null,
  alter column title set default 'Untitled';

alter table documents
  drop constraint documents_pkey,
  drop column filename;

alter table documents
  add primary key (id);

create index documents_namespace_created_idx
  on documents (is_temporary, created_at asc);
