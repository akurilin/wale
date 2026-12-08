-- Checklists no longer have a free-form notes field: everything lives in task
-- titles. Keep any notes a writer already typed by turning them into one open
-- task at the end of the list, then drop the `notes` key everywhere.
-- Runs inside a transaction via web/db/migrate.mjs.

update documents
set meta = jsonb_set(
  meta,
  '{checklist,tasks}',
  coalesce(meta #> '{checklist,tasks}', '[]'::jsonb) || jsonb_build_array(
    jsonb_build_object(
      'id', gen_random_uuid()::text,
      'text', btrim(meta #>> '{checklist,notes}'),
      'done', false
    )
  )
)
where btrim(coalesce(meta #>> '{checklist,notes}', '')) <> '';

update documents
set meta = meta #- '{checklist,notes}'
where meta #> '{checklist}' ? 'notes';
