-- The preceding release uses only the singleton key. Reuse its unique
-- index so settings upserts keep working across the deployment.
alter table app_settings
  drop constraint app_settings_pkey,
  drop column is_temporary;
alter table app_settings add primary key using index app_settings_singleton_key;

-- Dropping the flag also removes the old namespace/creation index.
alter table documents drop column is_temporary;
create index documents_created_idx on documents (created_at, id)
  where deleted_at is null;
