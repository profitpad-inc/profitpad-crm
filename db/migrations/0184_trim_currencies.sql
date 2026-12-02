-- Currencies: undo the "every currency" part of 0155. The list (Settings >
-- Currencies) and the currency dropdowns of money records hold only the
-- currencies a CRM uses again; any other ISO currency can still be added
-- (Add currency) or picked as the base, which adds it (PUT
-- /v1/currency-settings, api/src/currency.ts prepareBase).
--
-- A currency is removed, with its choice in every currency dropdown and its
-- rate history, when all of these hold:
--   - a migration added it (created_by system:migration), not a person
--   - it is not the base and its rate is not pinned by hand
--   - no record of any status has it in a currency dropdown
--   - no property names it as its currency (options.currency_code)

do $m$
declare
  v_prop record;
  v_used text[] := '{}';
  v_part text[];
  v_gone text[];
  v_removed integer;
begin
  -- codes on records (any status) in a currency dropdown
  for v_prop in
    select distinct d.pc_0002_id, d.object_type_id, d.api_name
    from meta.pc_0002 p
    join meta.pc_0002 d on d.object_type_id = p.object_type_id and d.api_name = p.options->>'currency_property'
      and d.type = 'dropdown'
    where p.options ? 'currency_property'
    order by d.pc_0002_id
  loop
    if exists (select 1 from information_schema.columns
               where table_schema = 'crm' and table_name = v_prop.object_type_id and column_name = v_prop.api_name) then
      execute format('select coalesce(array_agg(distinct x), ''{}'') from crm.%I t, unnest(t.%I) x', v_prop.object_type_id, v_prop.api_name)
        into v_part;
      v_used := v_used || v_part;
    end if;
  end loop;

  -- codes properties name as their currency
  v_used := v_used || coalesce((select array_agg(distinct options->>'currency_code') from meta.pc_0002
    where options->>'currency_code' is not null), '{}');

  select coalesce(array_agg(code), '{}') into v_gone from meta.pc_0007
  where created_by = 'system:migration' and not is_base and not rate_manual and not (code = any (v_used));
  if cardinality(v_gone) = 0 then
    return;
  end if;

  -- their choices in every currency dropdown
  for v_prop in
    select distinct d.pc_0002_id, d.object_type_id, d.api_name
    from meta.pc_0002 p
    join meta.pc_0002 d on d.object_type_id = p.object_type_id and d.api_name = p.options->>'currency_property'
      and d.type = 'dropdown'
    where p.options ? 'currency_property'
    order by d.pc_0002_id
  loop
    delete from meta.pc_0003 o where o.property_id = v_prop.pc_0002_id and o.api_value = any (v_gone);
    get diagnostics v_removed = row_count;
    if v_removed > 0 then
      perform meta._apply_property_rules(v_prop.pc_0002_id, false);
      perform meta._log_change('delete_option', v_prop.object_type_id, v_prop.pc_0002_id,
        jsonb_build_object('api_name', v_prop.api_name, 'removed', v_removed, 'reason', 'unused currencies added by migration 0155'));
    end if;
  end loop;

  delete from meta.currency_rates where from_code = any (v_gone) or to_code = any (v_gone);
  delete from meta.pc_0007 where code = any (v_gone);
end $m$;
