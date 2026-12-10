-- Preserve the authored ISO date, including its offset and precision.
-- Only formatting, comments and custom fields need the flexible layout.
alter table documents
  add column hugo_slug text check (length(hugo_slug) <= 255 and hugo_slug ~ '^[a-z0-9]+(-[a-z0-9]+)*$'),
  add column hugo_date text check (
    hugo_date ~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}(T[0-9]{2}:[0-9]{2}(:[0-9]{2}([.][0-9]+)?)?(Z|[+-][0-9]{2}:[0-9]{2}))?$'
    and pg_input_is_valid(hugo_date, 'timestamptz')
  ),
  add column hugo_draft boolean,
  add column hugo_description text check (length(btrim(hugo_description)) between 1 and 500),
  add column hugo_subtitle text check (length(btrim(hugo_subtitle)) between 1 and 500),
  add column hugo_tagline text check (length(btrim(hugo_tagline)) between 1 and 40 and position(E'\n' in hugo_tagline) = 0),
  add column hugo_tags text[] check (array_position(hugo_tags, null) is null and '' <> all(hugo_tags)),
  add column hugo_categories text[] check (array_position(hugo_categories, null) is null and '' <> all(hugo_categories)),
  add column hugo_popular boolean,
  add column hugo_layout jsonb check (jsonb_typeof(hugo_layout) = 'object');

-- Render applies migrations while the preceding release still serves traffic.
-- Use the same backfill for its final writes until the new release takes over.
create function copy_legacy_hugo_fields() returns trigger language plpgsql as $$
declare
  fields jsonb := new.meta -> 'hugo';
  layout jsonb := new.meta -> 'hugoLayout';
  line jsonb;
  lines jsonb := '[]';
  entry text;
begin
  if tg_op = 'UPDATE' and old.hugo_draft is not null and
     old.meta -> 'hugo' is not distinct from fields and
     old.meta -> 'hugoLayout' is not distinct from layout then
    return new;
  end if;

  new.hugo_slug := nullif(fields ->> 'slug', '');
  new.hugo_date := nullif(fields ->> 'date', '');
  new.hugo_draft := coalesce((fields ->> 'draft')::boolean, true);
  new.hugo_description := nullif(fields ->> 'description', '');
  new.hugo_subtitle := nullif(fields ->> 'subtitle', '');
  new.hugo_tagline := nullif(fields ->> 'tagline', '');
  if jsonb_typeof(fields -> 'tags') = 'array' then
    new.hugo_tags := array(select jsonb_array_elements_text(fields -> 'tags'));
  else
    new.hugo_tags := null;
  end if;

  -- Existing imports kept categories and popular as literal header lines.
  -- Replace those values with field positions, retaining their original order.
  if layout is not null then
    for line in select jsonb_array_elements(layout -> 'lines') loop
      entry := line #>> '{}';
      if entry ~ '^categories(: | = )\[' then
        new.hugo_categories := array(select jsonb_array_elements_text(
          regexp_replace(entry, '^categories(: | = )', '')::jsonb));
        line := '{"field":"categories"}';
      elsif entry ~ '^popular(: | = )(true|false)$' then
        new.hugo_popular := split_part(entry, ' ', -1)::boolean;
        line := '{"field":"popular"}';
      end if;
      lines := lines || jsonb_build_array(line);
    end loop;
    new.hugo_layout := jsonb_set(layout, '{lines}', lines);
  end if;
  return new;
end;
$$;

create trigger bridge_hugo_fields before insert or update of meta on documents
  for each row when (new.meta ? 'hugo' or new.meta ? 'hugoLayout')
  execute function copy_legacy_hugo_fields();

-- Include archived articles. Keep revision and modification timestamps intact.
update documents set meta = meta where meta ? 'hugo' or meta ? 'hugoLayout';
update documents set hugo_draft = true where hugo_draft is null;
alter table documents alter column hugo_draft set default true,
  alter column hugo_draft set not null;
