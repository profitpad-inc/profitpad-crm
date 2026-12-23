-- What a new CRM comes with (the user's request):
--   * the Contacts and companies view is gone. The baseline still creates it,
--     since a file that has run is never edited, so it is removed here with
--     its history before anyone signs in.
--   * Prospecting (the view from 0215) is in the default sidebar, right above
--     Reporting.
--
-- Only on a new CRM: when the database already has a user (an existing CRM
-- taking this migration), nothing is changed. There an admin archives the view
-- from the Views page and edits the menu in Settings > Navigation.
-- Checked by db/tests/061_stock_views_and_menu.sql.

do $$
declare
  v_id text;
begin
  if exists (select 1 from crm.pc_0000) then return; end if;

  delete from crm.pc_0055
  where slug = 'contacts-companies' and created_by = 'system:migration'
  returning pc_0055_id into v_id;
  if v_id is not null then
    delete from meta.record_history where object_type_id = 'pc_0055' and record_id = v_id;
  end if;

  update ui.nav_menus m
  set items = (
    select jsonb_agg(x.item order by e.n, x.k)
    from jsonb_array_elements(m.items) with ordinality e(i, n)
    cross join lateral (
      select 0 as k, '{"type": "custom_view", "slug": "prospecting-lead-stages", "label": "Prospecting"}'::jsonb as item
      where e.i ->> 'type' = 'custom_view' and e.i ->> 'slug' = 'reporting'
      union all
      select 1, e.i
    ) x)
  where m.scope = 'default'
    and m.items @> '[{"type": "custom_view", "slug": "reporting"}]'
    and not m.items @> '[{"type": "custom_view", "slug": "prospecting-lead-stages"}]'
    and exists (select 1 from crm.pc_0055 where slug = 'prospecting-lead-stages' and record_status = 'active');
end $$;
