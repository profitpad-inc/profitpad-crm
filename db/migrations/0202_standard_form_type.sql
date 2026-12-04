-- Forms: the "Custom form" type is now "Standard form", label and value
-- (custom -> standard; the user's request, 2026-12-04). CSAT and NPS stay.
-- Existing forms move to the new value, which also becomes the default.
--
-- Form type is also a default column of the forms table
-- (api/src/routes/ui.ts DEFAULT_COLUMNS): the shared view the CRM made gets
-- it after Name when it does not show it yet.

select set_config('crm.actor', 'system:migration', true);

select meta.add_option('forms', 'form_type', 'standard', 'Standard form', 0);
select meta.update_property(p_object => 'forms', p_api_name => 'form_type',
  p_options => '{"single_value": true, "default_value": "standard"}');

do $$
begin
  perform set_config('crm.skip_history', 'on', true);
  update crm.pc_0052 set form_type = '{standard}' where form_type = '{custom}';
  perform set_config('crm.skip_history', '', true);
end $$;

select meta.delete_option('forms', 'form_type', 'custom');

update ui.views v set columns = (
  select jsonb_agg(c order by i) from (
    select c, (n * 2)::int as i from jsonb_array_elements(v.columns) with ordinality as e(c, n)
    union all
    select '{"type": "property", "property": "form_type"}'::jsonb,
      coalesce((select (n * 2 + 1)::int from jsonb_array_elements(v.columns) with ordinality as e(c, n) where c->>'property' = 'name' limit 1), 1)
  ) s
)
where object_type_id = 'pc_0052' and owner is null and created_by = 'system'
  and not v.columns @> '[{"property": "form_type"}]'::jsonb;
