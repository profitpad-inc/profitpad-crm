-- Migration 0247: Prospecting counts leads once, and the access rules let
-- Postgres use more cores without showing anyone more. Rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare
  v record;
  v_one text;
  v_many text;
  v_own text;
  c_sql constant text := 'select md5(coalesce(string_agg(pc_0010_id, '','' order by pc_0010_id), '''')) from view_data.contacts';
begin
  select * into v from crm.pc_0055 where slug = 'prospecting-lead-stages' and created_by = 'system:migration';
  if v.queries::jsonb ? 'my_count' or v.source ~ 'my_count|lp-count' then raise exception 'the old counts are still there'; end if;
  if v.queries::jsonb -> 'counts' ->> 'sql' !~ 'group by ct\.owner, ct\.lifecycle_stage' then raise exception 'leads are not counted once'; end if;
  if (v.queries::jsonb -> 'metrics' ->> 'cache_minutes') is distinct from '5' then raise exception 'the boxes are not reused'; end if;
  if v.source <> v.draft_source or v.queries::jsonb <> v.draft_queries::jsonb then raise exception 'the draft differs from what is published'; end if;

  -- a parallel worker may not catch errors; can_see did until migration 0261
  if exists (select 1 from pg_proc where pronamespace = 'rls'::regnamespace and proparallel <> 'u' and prosrc ~* 'exception\s+when') then
    raise exception 'an access function that catches errors must stay on one core';
  end if;
  if (select proparallel from pg_proc where oid = 'rls.access()'::regprocedure) <> 's' then raise exception 'access is not parallel safe'; end if;

  -- the same records with one core and with several, for a viewer of their own
  -- records, and none for a viewer without any
  perform set_config('pcrm.access', 'restricted', true), set_config('pcrm.rule_ids', '{}', true), set_config('pcrm.all_objects', '{}', true),
    set_config('pcrm.owner_ids', array(select distinct owner[1] from crm.pc_0010 where owner[1] is not null limit 1)::text, true);
  perform set_config('parallel_setup_cost', '0', true), set_config('parallel_tuple_cost', '0', true), set_config('min_parallel_table_scan_size', '0', true);
  set local role pc_view_reader;
  perform set_config('max_parallel_workers_per_gather', '0', true);
  execute c_sql into v_one;
  perform set_config('max_parallel_workers_per_gather', '4', true), set_config(case when current_setting('server_version_num')::int >= 160000 then 'debug_parallel_query' else 'force_parallel_mode' end, 'on', true);
  execute c_sql into v_many;
  if v_one is distinct from v_many then raise exception 'several cores show other records than one'; end if;
  perform set_config('pcrm.owner_ids', '{}', true);
  execute c_sql into v_own;
  if v_own <> md5('') then raise exception 'a viewer without records sees some'; end if;
  reset role;
  raise notice 'ok prospecting speed';
end $t$;

-- a view someone changed keeps what they changed
update crm.pc_0055 set source = source || '// mine', draft_source = source || '// mine', queries = '{"rows": {"sql": "select 1", "params": {}}}', draft_queries = '{"rows": {"sql": "select 1", "params": {}}}'
where slug = 'prospecting-lead-stages';
\ir ../migrations/0247_prospecting_speed.sql
do $t$ begin
  if (select queries::jsonb from crm.pc_0055 where slug = 'prospecting-lead-stages') <> '{"rows": {"sql": "select 1", "params": {}}}' then raise exception 'a changed view was touched'; end if;
end $t$;
rollback;
