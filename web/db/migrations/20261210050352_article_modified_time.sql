-- Existing rows have only the general timestamp. From here on, chat and
-- usage updates shouldn't reorder the writer's article list.
alter table documents add column content_modified_at timestamptz;
update documents set content_modified_at = updated_at;
alter table documents
  alter column content_modified_at set default now(),
  alter column content_modified_at set not null;
