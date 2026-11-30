-- view_data.associations showed every association to custom view queries,
-- so a view could list the ids of associated records its viewer cannot read
-- (the known gap in docs/architecture.md, row-level security section). Now a
-- row shows only when the viewer may read the records on both ends.
--
-- rls.can_see runs as the caller: for pc_view_reader the record tables'
-- view_reader_read policies decide (meta.refresh_rls, migration 0123); for
-- every other role the everyone_else policy lets all rows through, so the
-- API and reporting see what they saw before. Viewers who read every record
-- of an object skip the lookup.

create or replace function rls.can_see(p_code text, p_id text) returns boolean
language plpgsql stable
set search_path to 'pg_catalog', 'public', 'pg_temp'
cost 200
as $$
declare
  v_found boolean;
begin
  if current_user <> 'pc_view_reader' then return true; end if;
  if rls.access() = 'all' then return true; end if;
  if rls.access() <> 'restricted' then return false; end if;
  if p_code = any (rls.all_objects()) then return true; end if;
  if p_code !~ '^pc_[0-9]{4}$' then return false; end if;
  execute format('select exists (select 1 from crm.%I where %I = $1)', p_code, p_code || '_id') into v_found using p_id;
  return coalesce(v_found, false);
exception when undefined_table then
  return false;
end $$;
revoke all on function rls.can_see(text, text) from public;
grant execute on function rls.can_see(text, text) to pc_view_reader, pc_api;

create or replace view view_data.associations as
 select a.association_id,
    a.label_id,
    a.label,
    a.object_type_id,
    a.record_id,
    a.other_object_type_id,
    a.other_record_id,
    a.side,
    a.created_at,
    o.api_name as object,
    oo.api_name as other_object
   from crm.associations_both a
     join meta.pc_0001 o on o.object_type_id = a.object_type_id
     join meta.pc_0001 oo on oo.object_type_id = a.other_object_type_id
  where rls.can_see(a.object_type_id, a.record_id) and rls.can_see(a.other_object_type_id, a.other_record_id);
