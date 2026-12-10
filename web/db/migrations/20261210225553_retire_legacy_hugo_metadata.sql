-- All readers and writers now use the article columns. Retire the temporary
-- backfill trigger before removing the former copies from the usage envelope.
drop trigger bridge_hugo_fields on documents;
drop function copy_legacy_hugo_fields();

update documents
set meta = meta - 'hugo' - 'hugoLayout'
where meta ? 'hugo' or meta ? 'hugoLayout';
