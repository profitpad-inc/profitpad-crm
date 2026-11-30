-- Old saved shapes are converted once here, so the code reads only the
-- current ones:
--   ui.nav_menus     the hotbar is the whole list in bottom_items, menu or
--                    home first. Rows from before 0103 kept that first
--                    button in bottom_left; it moves into bottom_items and
--                    the bottom_left column goes.
--   forms (pc_0052)  a field's type is never email or phone (text with that
--                    format instead), and choices are {value, label}, never
--                    plain strings.
--   lists (pc_0064)  member_columns entries are Column objects, never a
--                    plain property name.
-- Rows already in the current shape are left alone.

-- hotbars: the first button into the list, menu first where none leads
update ui.nav_menus
set bottom_items = jsonb_build_array(jsonb_build_object('type', bottom_left)) || bottom_items
where bottom_left in ('menu', 'home');

update ui.nav_menus m
set bottom_items = (
  select coalesce(jsonb_agg(e order by i), '[]'::jsonb)
  from jsonb_array_elements('[{"type": "menu"}]'::jsonb || m.bottom_items) with ordinality t(e, i)
  where i <= 4
)
where coalesce(m.bottom_items -> 0 ->> 'type', '') not in ('menu', 'home');

alter table ui.nav_menus drop column bottom_left;
alter table ui.nav_menus alter column bottom_items set default
  '[{"type": "menu"}, {"type": "object", "object": "contacts"}, {"type": "object", "object": "deals"}, {"type": "object", "object": "tasks"}]'::jsonb;

-- form definitions
create function meta._legacy_form_field(f jsonb) returns jsonb language sql immutable as $$
  select case when f ->> 'type' in ('email', 'phone')
              then jsonb_set(f, '{type}', '"text"') || jsonb_build_object('format', coalesce(f ->> 'format', f ->> 'type'))
              else f end
    || case when jsonb_typeof(f -> 'options') = 'array'
            then jsonb_build_object('options', (
              select coalesce(jsonb_agg(case when jsonb_typeof(o) = 'string' then jsonb_build_object('value', o #>> '{}', 'label', o #>> '{}') else o end order by i), '[]'::jsonb)
              from jsonb_array_elements(f -> 'options') with ordinality t(o, i)))
            else '{}'::jsonb end
$$;

update crm.pc_0052 x
set definition = jsonb_set(d, '{fields}', (
      select coalesce(jsonb_agg(meta._legacy_form_field(f) order by i), '[]'::jsonb)
      from jsonb_array_elements(d -> 'fields') with ordinality t(f, i)))::text,
    updated_by = 'system:migration'
from (select pc_0052_id as id, definition::jsonb as d from crm.pc_0052
      where definition is not null and definition ~ '^\s*\{' and jsonb_typeof(definition::jsonb -> 'fields') = 'array') s
where x.pc_0052_id = s.id
  and exists (select 1 from jsonb_array_elements(s.d -> 'fields') f
              where f ->> 'type' in ('email', 'phone')
                 or (jsonb_typeof(f -> 'options') = 'array'
                     and exists (select 1 from jsonb_array_elements(f -> 'options') o where jsonb_typeof(o) = 'string')));

drop function meta._legacy_form_field(jsonb);

-- list columns
update crm.pc_0064 x
set member_columns = (
      select jsonb_agg(case when jsonb_typeof(c) = 'string' then jsonb_build_object('type', 'property', 'property', c #>> '{}') else c end order by i)
      from jsonb_array_elements(s.cols) with ordinality t(c, i))::text,
    updated_by = 'system:migration'
from (select pc_0064_id as id, member_columns::jsonb as cols from crm.pc_0064
      where member_columns is not null and member_columns ~ '^\s*\[') s
where x.pc_0064_id = s.id
  and exists (select 1 from jsonb_array_elements(s.cols) c where jsonb_typeof(c) = 'string');
