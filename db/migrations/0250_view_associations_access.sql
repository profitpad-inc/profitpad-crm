-- Custom views that read associations were slow because of the access check:
-- rls.can_see ran for both records of every association, also for viewers who
-- may read every record. A report over 300,000 deals spent 2 of its 3 seconds
-- there; for someone who sees only their own records it looked up each record
-- by itself and passed the 10 second limit. Same rows as before, for everyone:
--   * Which objects the viewer reads every record of is now worked out once per
--     query (rls.sees_all). Only the other objects are checked by record.
--   * view_own.associations, for viewers who do not see every record: Postgres
--     can read which records of an object they see once, instead of looking up
--     each one. It knows one check per object, which takes longer to plan (some
--     milliseconds), so it is a view of its own. The API puts view_own before
--     view_data in those viewers' search_path (api/src/views.ts). Queries are
--     still checked against view_data, and may name nothing else.
-- Checked by db/tests/093_view_associations_access.sql.
-- pcrm:online

-- ---- objects the viewer reads every record of ------------------------------------
--
-- True only where rls.can_see (migration 0241) says yes for every record without
-- looking: never for files (PHI files stay out), nor for an object the viewer's
-- roles cannot read. Any doubt is false, and can_see decides.

create function rls.sees_all(p_code text) returns boolean
language sql stable parallel safe
as $$
  select current_user = 'pc_view_reader' and p_code <> 'pc_0050'
    and not ((p_code || ':*') = any (rls.hidden_properties()))
    and (rls.access() = 'all' or (rls.access() = 'restricted' and p_code = any (rls.all_objects())))
$$;
revoke all on function rls.sees_all(text) from public;
grant execute on function rls.sees_all(text) to pc_view_reader, pc_api;

create or replace view view_data.associations as
 select a.association_id,
    a.label_id,
    case when a.side = 'from' then l.label else coalesce(l.inverse_label, l.label) end as label,
    a.object_type_id,
    a.record_id,
    a.other_object_type_id,
    a.other_record_id,
    a.side,
    a.created_at,
    o.api_name as object,
    oo.api_name as other_object
   from (
     select pc_0005_id as association_id, label_id,
        from_object_type as object_type_id, from_id as record_id,
        to_object_type as other_object_type_id, to_id as other_record_id,
        'from'::text as side, created_at
       from crm.pc_0005
     union all
     select pc_0005_id, label_id, to_object_type, to_id, from_object_type, from_id, 'to'::text, created_at
       from crm.pc_0005
   ) a
     left join meta.pc_0004 l on l.pc_0004_id = a.label_id
     join meta.pc_0001 o on o.object_type_id = a.object_type_id
     join meta.pc_0001 oo on oo.object_type_id = a.other_object_type_id
  where (a.object_type_id = any ((select array(select x.object_type_id from meta.pc_0001 x where rls.sees_all(x.object_type_id)))::text[])
         or rls.can_see(a.object_type_id, a.record_id))
    and (a.other_object_type_id = any ((select array(select x.object_type_id from meta.pc_0001 x where rls.sees_all(x.object_type_id)))::text[])
         or rls.can_see(a.other_object_type_id, a.other_record_id));

-- ---- the same view for viewers who do not see every record -----------------------

-- It comes first in those viewers' search_path, so pc_view_reader may make
-- nothing in it: a view of its own there would take the place of a real one.
create schema view_own;
revoke all on schema view_own from public;
grant usage on schema view_own to pc_view_reader;

-- Rebuilt when an object is created. An object it does not know, or one of the
-- few that hold settings and not a team's records (left out to plan faster), is
-- checked by rls.can_see, with the same answer.
create function meta._refresh_own_associations_view() returns void
language plpgsql
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_code text;
  v_whens text := '';
  v_check text;
begin
  execute 'drop view if exists view_own.associations';
  -- a new owner needs create on the schema: only while the views are handed over
  execute 'grant create on schema view_own to pc_view_reader';
  for v_code in
    select o.object_type_id from meta.pc_0001 o
    where o.schema_name = 'crm' and o.object_type_id ~ '^pc_[0-9]{4}$' and o.object_type_id <> 'pc_0005'
      and o.object_type_id <> all (array['pc_0006', 'pc_0051', 'pc_0052', 'pc_0054', 'pc_0055', 'pc_0056', 'pc_0057', 'pc_0058', 'pc_0059', 'pc_0064', 'pc_0065', 'pc_0066'])
      and exists (select 1 from pg_attribute a where a.attrelid = to_regclass(format('crm.%I', o.object_type_id))
        and a.attname = o.object_type_id || '_id' and not a.attisdropped)
    order by o.object_type_id
  loop
    -- owned by pc_view_reader, so the record table's row-level security decides,
    -- but read only through the view below
    execute format('create or replace view view_own.%I as select %I as id from crm.%I', v_code || '_ids', v_code || '_id', v_code);
    execute format('alter view view_own.%I owner to pc_view_reader', v_code || '_ids');
    execute format('revoke all on view_own.%I from pc_view_reader', v_code || '_ids');
    execute format('grant select on view_own.%I to pc_migrator', v_code || '_ids');
    v_whens := v_whens || format(' when %L then exists (select 1 from view_own.%I r where r.id = %%2$s)', v_code, v_code || '_ids');
  end loop;
  execute 'revoke create on schema view_own from pc_view_reader';

  -- %1$s the object, %2$s the record
  v_check := '(%1$s = any ((select array(select x.object_type_id from meta.pc_0001 x where rls.sees_all(x.object_type_id)))::text[])'
    || case when v_whens = '' then ' or rls.can_see(%1$s, %2$s))'
       else ' or (not ((%1$s || '':*'') = any ((select rls.hidden_properties())::text[])) and case %1$s' || v_whens || ' else rls.can_see(%1$s, %2$s) end))' end;

  execute 'create view view_own.associations as
    select a.association_id, a.label_id,
      case when a.side = ''from'' then l.label else coalesce(l.inverse_label, l.label) end as label,
      a.object_type_id, a.record_id, a.other_object_type_id, a.other_record_id, a.side, a.created_at,
      o.api_name as object, oo.api_name as other_object
    from (
      select pc_0005_id as association_id, label_id, from_object_type as object_type_id, from_id as record_id,
        to_object_type as other_object_type_id, to_id as other_record_id, ''from''::text as side, created_at
      from crm.pc_0005
      union all
      select pc_0005_id, label_id, to_object_type, to_id, from_object_type, from_id, ''to''::text, created_at
      from crm.pc_0005
    ) a
    left join meta.pc_0004 l on l.pc_0004_id = a.label_id
    join meta.pc_0001 o on o.object_type_id = a.object_type_id
    join meta.pc_0001 oo on oo.object_type_id = a.other_object_type_id
    where ' || format(v_check, 'a.object_type_id', 'a.record_id')
    || ' and ' || format(v_check, 'a.other_object_type_id', 'a.other_record_id');
  execute 'grant select on view_own.associations to pc_view_reader';
end $$;
revoke all on function meta._refresh_own_associations_view() from public;

create function meta._tg_own_associations_on_object() returns trigger
language plpgsql security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  perform meta._refresh_own_associations_view();
  return null;
end $$;
revoke all on function meta._tg_own_associations_on_object() from public;

create trigger own_associations_on_object
  after insert on meta.schema_changes
  for each row when (new.action = 'create_object')
  execute function meta._tg_own_associations_on_object();

select meta._refresh_own_associations_view();
