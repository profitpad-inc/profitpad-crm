-- The order of a dropdown's choices in one call. The property editor saved it
-- choice by choice, so moving one to the top of a list of 1,000 sent 1,000
-- requests. p_values is the wanted order; choices left out keep their order
-- after the ones named. Dropdowns on a shared list follow as before
-- (meta.tg_shared_options). Checked by db/tests/100_merge_index_option_order.sql.
-- pcrm:online

create or replace function meta.set_option_order(p_object text, p_api_name text, p_values text[]) returns void
language plpgsql security definer set search_path = pg_catalog, public, pg_temp as $$
declare
  v_obj meta.pc_0001 := meta._resolve_record_object(p_object);
  v_prop meta.pc_0002 := meta._resolve_property(v_obj.object_type_id, p_api_name);
  v_bad text;
begin
  if v_prop.type <> 'dropdown' then
    perform meta._fail(format('"%s" is not a dropdown', p_api_name));
  end if;
  if coalesce(cardinality(p_values), 0) = 0 then
    perform meta._fail('the order needs at least one choice');
  end if;
  select x into v_bad from unnest(p_values) x group by x having count(*) > 1 limit 1;
  if found then
    perform meta._fail(format('choice "%s" is in the order twice', v_bad));
  end if;
  select x into v_bad from unnest(p_values) x
  where not exists (select 1 from meta.pc_0003 o where o.property_id = v_prop.pc_0002_id and o.api_value = x) limit 1;
  if found then
    perform meta._fail(format('unknown option "%s"', v_bad), 'P0002');
  end if;

  update meta.pc_0003 o set display_order = n.pos
  from (
    select pc_0003_id, row_number() over (order by array_position(p_values, api_value) nulls last, display_order, api_value) - 1 as pos
    from meta.pc_0003 where property_id = v_prop.pc_0002_id
  ) n
  where o.pc_0003_id = n.pc_0003_id and o.display_order is distinct from n.pos;
  if found then
    perform meta._log_change('set_option_order', v_obj.object_type_id, v_prop.pc_0002_id,
      jsonb_build_object('api_name', v_prop.api_name, 'values', p_values));
  end if;
end $$;
alter function meta.set_option_order(text, text, text[]) owner to pc_migrator;
revoke all on function meta.set_option_order(text, text, text[]) from public;
grant execute on function meta.set_option_order(text, text, text[]) to pc_api;
