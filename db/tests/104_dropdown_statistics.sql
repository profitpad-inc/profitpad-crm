-- Migration 0263: Postgres knows how common each dropdown value is. Rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_obj text;
  v_id text;
  v_missing text;
  v_plan json;
begin
  v_obj := meta.create_object('stats_test', 'Stats test', 'Stats tests', null);
  v_id := meta.create_property('stats_test', 'colour', 'Colour', 'dropdown', p_dropdown_options => '[{"label": "Red", "api_value": "red"}, {"label": "Blue", "api_value": "blue"}]');

  -- every dropdown has them, old and new
  select string_agg(p.object_type_id || '.' || p.api_name, ', ') into v_missing
  from meta.pc_0002 p
  join pg_class c on c.relname = p.object_type_id and c.relnamespace = 'crm'::regnamespace and c.relkind = 'r'
  join pg_attribute a on a.attrelid = c.oid and a.attname = p.api_name and not a.attisdropped and a.atttypid = 'text[]'::regtype
  where p.type = 'dropdown' and not exists (select 1 from pg_statistic_ext s where s.stxname = 'pcs_' || p.pc_0002_id and s.stxrelid = c.oid);
  if v_missing is not null then raise exception 'no statistics on %', v_missing; end if;

  -- so a view that asks for a common value expects many records, not 1 in 200
  insert into crm.pc_0010 (name, lifecycle_stage) select 'Stat ' || i, case when i % 2 = 0 then '{lead}'::text[] else '{customer}' end from generate_series(1, 6000) i;
  analyze crm.pc_0010;
  perform set_config('pcrm.access', 'all', true), set_config('pcrm.hidden_properties', '', true), set_config('max_parallel_workers_per_gather', '0', true);
  set local role pc_view_reader;
  execute $q$explain (format json) select pc_0010_id from view_data.contacts where lifecycle_stage = 'lead'$q$ into v_plan;
  reset role;
  if (v_plan -> 0 -> 'Plan' ->> 'Plan Rows')::numeric < 1000 then raise exception E'expects too few leads:\n%', v_plan; end if;

  -- and they go with their property
  perform meta.archive_property('stats_test', 'colour');
  perform meta.delete_property('stats_test', 'colour', 'colour');
  if exists (select 1 from pg_statistic_ext where stxname = 'pcs_' || v_id) then raise exception 'statistics left behind'; end if;
  raise notice 'ok dropdown statistics';
end $t$;

rollback;
