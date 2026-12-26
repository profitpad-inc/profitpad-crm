-- What the two read-only roles (pc_reader, the reporting login; and
-- pc_view_reader, custom view queries) could still reach.

-- ---- functions that write or read past the reader's scope ----------------------
--
-- These run as the schema owner and kept Postgres' default: anyone may call
-- them. pc_reader has usage on meta, so the reporting login could change a
-- name calculation, dropdown details and search properties, queue a
-- notification email and look up associations. The API keeps them.

revoke all on function
  meta.set_name_calculation(text, text),
  meta.set_option_details(text, text, text, jsonb),
  meta.set_search_properties(text, text[]),
  meta.rebuild_search_text(text),
  meta.queue_notification_email(text, text, text, text, text, text),
  meta.record_change_targets(jsonb),
  meta.note_mentions(text)
from public;
grant execute on function
  meta.set_name_calculation(text, text),
  meta.set_option_details(text, text, text, jsonb),
  meta.set_search_properties(text, text[]),
  meta.rebuild_search_text(text),
  meta.queue_notification_email(text, text, text, text, text, text),
  meta.record_change_targets(jsonb),
  meta.note_mentions(text)
to pc_api;

-- ---- reporting.<object>: values of rows the reader may not see -----------------
--
-- Postgres may run a reader's own condition before the view's row filter, and
-- a failing cast names the value it failed on (where name::int = 1). Now every
-- column but the record's id is null until the row filter passes. Not
-- security_barrier: it stops Postgres from looking up one record by id in a
-- join, and calculations read these views for every record (migration 0241 was
-- measured on 20,000 companies: 0.03 ms a record without it, 7 to 13 ms with).

create or replace function meta._reporting_select(p_code text) returns text
language plpgsql stable
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_obj meta.pc_0001;
  v_col record;
  v_prop text;
  v_cols text[] := '{}';
  v_owner meta.pc_0002;
  v_base text;
  v_rows text;
begin
  select * into v_obj from meta.pc_0001 where object_type_id = p_code;
  for v_col in
    select a.attname from pg_attribute a
    where a.attrelid = format('crm.%I', v_obj.api_name)::regclass and a.attnum > 0 and not a.attisdropped
    order by a.attnum
  loop
    v_prop := regexp_replace(v_col.attname, '__(label|all)$', '');
    if exists (select 1 from meta.pc_0002 where object_type_id = p_code and api_name = v_prop and not is_base) then
      v_cols := v_cols || format('case when v.ok and (select rls.reporting_shows(%L, %L)) then t.%I end as %I', p_code, v_prop, v_col.attname, v_col.attname);
    elsif v_col.attname in ('object_type_id', 'record_status', p_code || '_id') then
      -- as they are, so records are found by id through the index
      v_cols := v_cols || format('t.%I', v_col.attname);
    else
      v_cols := v_cols || format('case when v.ok then t.%I end as %I', v_col.attname, v_col.attname);
    end if;
  end loop;

  if p_code = 'pc_0000' then
    v_rows := '(select rls.rep_access()) in (''all'', ''restricted'')';
  else
    select * into v_owner from meta.pc_0002
    where object_type_id = p_code and api_name = 'owner' and type = 'dropdown' and record_status = 'active';
    if v_owner.pc_0002_id is null then
      v_base := 't.created_by = any ((select rls.rep_creator_ids())::text[])';
    elsif coalesce((v_owner.options ->> 'single_value')::boolean, false) then
      v_base := 't.owner = any ((select rls.rep_owner_ids())::text[])';
    else
      v_base := 't.owner && (select rls.rep_owner_ids())';
    end if;
    v_rows := format(
      '(select rls.rep_access()) = ''all'' or ((select rls.rep_access()) = ''restricted'' and %1$L = any ((select rls.rep_readable())::text[]) and (%1$L = any ((select rls.rep_all_objects())::text[]) or %2$s or t.%3$I = any ((select rls.rep_shared_ids(%1$L))::text[])))',
      p_code, v_base, p_code || '_id');
    if p_code = 'pc_0050' and exists (select 1 from meta.pc_0002 where object_type_id = 'pc_0050' and api_name = 'contains_phi' and record_status = 'active') then
      v_rows := format('(%s) and (coalesce(t.contains_phi::text, '''') <> ''true'' or (select rls.rep_phi_any()))', v_rows);
    end if;
  end if;

  return format('select %s from crm.%I t cross join lateral (select not (select rls.reporting_restricted()) or (%s) as ok) v where t.record_status = ''active'' and v.ok',
    array_to_string(v_cols, ', '), v_obj.api_name, v_rows);
end $$;

do $m$
declare
  v_code text;
begin
  for v_code in
    select o.object_type_id from meta.pc_0001 o
    where o.record_status = 'active' and to_regclass(format('crm.%I', o.object_type_id)) is not null
      and to_regclass(format('reporting.%I', o.api_name)) is not null
      -- only the views meta._refresh_views makes (not associations)
      and pg_get_viewdef(format('reporting.%I', o.api_name)::regclass) ~ ('FROM \(*crm\.' || o.api_name || '\M')
    order by o.object_type_id
  loop
    perform meta._refresh_views(v_code);
  end loop;
end $m$;

-- These two are not joined record by record in calculations, so the barrier
-- costs them nothing that matters.
alter view reporting.associations set (security_barrier = true);
alter view reporting.page_views set (security_barrier = true);

-- ---- view_data.associations: the full read rule for both ends --------------------
--
-- Owning a record, or having it shared, was enough even when the viewer's
-- roles cannot read its object, and viewers who read every file saw the ids of
-- PHI files. The API already passes the objects a viewer cannot read, as
-- "pc_0012:*" in pcrm.hidden_properties (migration 0089).

create or replace function rls.can_see(p_code text, p_id text) returns boolean
language plpgsql stable
set search_path to 'pg_catalog', 'public', 'pg_temp'
cost 200
as $$
declare
  v_found boolean;
begin
  if current_user <> 'pc_view_reader' then return true; end if;
  if rls.access() not in ('all', 'restricted') then return false; end if;
  if (p_code || ':*') = any (rls.hidden_properties()) then return false; end if;
  -- files are always looked up: PHI files never reach custom views (0176)
  if p_code <> 'pc_0050' and (rls.access() = 'all' or p_code = any (rls.all_objects())) then return true; end if;
  if p_code !~ '^pc_[0-9]{4}$' then return false; end if;
  execute format('select exists (select 1 from crm.%I where %I = $1)', p_code, p_code || '_id') into v_found using p_id;
  return coalesce(v_found, false);
exception when undefined_table then
  return false;
end $$;

-- ---- view queries that read whole rows ------------------------------------------
--
-- to_jsonb(c) reads every column of contacts c, but Postgres records no column
-- for it, so the check for hidden properties passed. Now a whole row counts as
-- all its columns. A whole row of a named join, (contacts c join ...) j, does
-- not say which tables it holds: all tables of the query count.

do $m$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta.analyze_view_query(text)'::regprocedure);
  v_new := replace(v_def, $s$    where rw.ev_class = v_view
  loop
    select object_type_id into v_code from meta.pc_0001 where api_name = v_rec.relname and schema_name = 'crm' and object_type_id <> 'pc_0005';
    if v_code is not null then$s$, $s$    where rw.ev_class = v_view
    union
    select c.relname, a.attname
    from pg_rewrite rw
    cross join lateral (
      select t.typrelid as relid
      from regexp_matches(rw.ev_action::text, ':varattno 0 :vartype (\d+)', 'g') m
      join pg_type t on t.oid = m[1]::oid
      union
      select m[1]::oid
      from regexp_matches(rw.ev_action::text, ':relid (\d+)', 'g') m
      where rw.ev_action::text ~ ':varattno 0 :vartype 2249\M'
        and exists (
          select 1 from regexp_split_to_table(rw.ev_action::text, '\{(?:RTE|RANGETBLENTRY) ') e
          where e ~ '^:alias \{' and substring(e from ':rtekind (\d+)') = '2')
    ) w
    join pg_class c on c.oid = w.relid and c.relnamespace = 'view_data'::regnamespace
    join pg_attribute a on a.attrelid = c.oid and a.attnum > 0 and not a.attisdropped
    where rw.ev_class = v_view
  loop
    select object_type_id into v_code from meta.pc_0001 where api_name = v_rec.relname and schema_name = 'crm' and object_type_id <> 'pc_0005';
    if v_code is not null then$s$);
  if v_new = v_def then raise exception 'analyze_view_query patch did not apply'; end if;
  execute v_new;
end $m$;
