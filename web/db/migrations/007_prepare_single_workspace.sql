-- Render migrates before switching traffic. Refuse to expose scratch rows
-- or delete any related comments, revisions, review links or feedback.
do $$
declare
  scratch_docs bigint := (select count(*) from documents where is_temporary);
  scratch_settings bigint := (select count(*) from app_settings where is_temporary);
begin
  if scratch_docs > 0 or scratch_settings > 0 then
    raise exception 'Preserve scratch data before continuing: % documents, % settings rows',
      scratch_docs, scratch_settings;
  end if;
end $$;

-- Keep the previous release's columns and upsert key usable during rollout.
alter table documents add constraint documents_workspace_only check (not is_temporary);
alter table app_settings
  add constraint settings_workspace_only check (not is_temporary),
  add column singleton boolean not null default true check (singleton);
create unique index app_settings_singleton_key on app_settings (singleton);
