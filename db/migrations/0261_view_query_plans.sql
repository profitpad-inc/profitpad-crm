-- Reports in custom views over hundreds of thousands of records: two things
-- kept Postgres from working on them with more than one processor.
--   * rls.can_see, which view_data.associations asks about records the viewer
--     may not all see, was marked unsafe for parallel work, and one such
--     function in a query turns parallel work off for all of it. Its answers
--     are the same as before. The exception block had to go (a parallel worker
--     may not start one): an object without a table is now looked up first.
--     For viewers with sharing rules the API turns parallel work off
--     (api/src/views.ts), because working out what a rule shares has an
--     exception block of its own; without that the query would fail, never
--     show more.
--   * Records per week or month: Postgres takes every date and time to be a
--     group of its own, so it expected a million groups instead of a hundred
--     and grouped them all in one process. It cannot learn better, because
--     date_trunc depends on the time zone. n_distinct = -0.05 has it expect 20
--     records per date and time, in every date and time column, new ones too.
--     Only estimates change: 0.62 to 0.25 s for contacts per month and source
--     at a million contacts, and sorted tables are as fast as before.
-- Checked by db/tests/102_view_query_plans.sql and 093_view_associations_access.sql.
-- pcrm:online

create or replace function rls.can_see(p_code text, p_id text) returns boolean
language plpgsql stable parallel safe cost 200
set search_path = pg_catalog, public, pg_temp
as $$
declare
  v_found boolean;
begin
  if current_user <> 'pc_view_reader' then return true; end if;
  if rls.access() not in ('all', 'restricted') then return false; end if;
  if (p_code || ':*') = any (rls.hidden_properties()) then return false; end if;
  -- files are always looked up: PHI files never reach custom views (0176)
  if p_code <> 'pc_0050' and (rls.access() = 'all' or p_code = any (rls.all_objects())) then return true; end if;
  if p_code !~ '^pc_[0-9]{4}$' or to_regclass('crm.' || p_code) is null then return false; end if;
  execute format('select exists (select 1 from crm.%I where %I = $1)', p_code, p_code || '_id') into v_found using p_id;
  return coalesce(v_found, false);
end $$;

-- new objects and new date and time properties
do $do$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta._create_object_table(text,text,text,text,text,text)'::regprocedure);
  v_new := replace(v_def, $s$    format('grant select on crm.%I to pc_api', p_code),$s$,
    $s$    format('alter table crm.%I alter column created_at set (n_distinct = -0.05), alter column updated_at set (n_distinct = -0.05)', p_code),
    format('grant select on crm.%I to pc_api', p_code),$s$);
  if v_new = v_def then raise exception '_create_object_table n_distinct patch did not apply'; end if;
  execute v_new;

  v_def := pg_get_functiondef('meta.create_property(text,text,text,text,jsonb,text,jsonb,text,text,boolean)'::regprocedure);
  v_new := replace(v_def, $s$  execute v_stmts[1];
$s$, $s$  execute v_stmts[1];
  -- many records per week or month, for reports (0261)
  if meta._column_type(p_type, p_calc_output_type) = 'timestamptz' then
    v_stmts := v_stmts || format('alter table crm.%I alter column %I set (n_distinct = -0.05)', v_code, p_api_name);
    execute v_stmts[cardinality(v_stmts)];
  end if;
$s$);
  if v_new = v_def then raise exception 'create_property n_distinct patch did not apply'; end if;
  execute v_new;
end $do$;

-- the ones there are
do $do$
declare
  v record;
begin
  for v in
    select c.relname, string_agg(format('alter column %I set (n_distinct = -0.05)', a.attname), ', ' order by a.attnum) as cols
    from pg_attribute a join pg_class c on c.oid = a.attrelid
    where c.relnamespace = 'crm'::regnamespace and c.relkind = 'r' and c.relname ~ '^pc_[0-9]{4}$'
      and a.atttypid = 'timestamptz'::regtype and a.attnum > 0 and not a.attisdropped and a.attname !~ '^row_'
    group by c.relname order by c.relname
  loop
    execute format('alter table crm.%I %s', v.relname, v.cols);
    -- estimates are made when a table is analyzed; it reads a sample
    execute format('analyze crm.%I', v.relname);
  end loop;
end $do$;
