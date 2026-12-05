-- Workspace-level application settings (such as the configured Fast and Deep
-- assistant model tiers). Keyed by `is_temporary` so `?tmp=true` e2e tests
-- stay isolated from real workspace settings.
create table app_settings (
  is_temporary boolean primary key default false,
  settings     jsonb not null default '{}'::jsonb,
  updated_at   timestamptz not null default now()
);
