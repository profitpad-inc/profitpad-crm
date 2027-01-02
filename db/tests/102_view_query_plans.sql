-- Migration 0261: reports over many records can use more than one processor.
-- Rolled back. (Who sees which associations: 093_view_associations_access.sql.)
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_obj text;
  v_missing text;
  v_plan text;
begin
  v_obj := meta.create_object('plans_test', 'Plans test', 'Plans tests', null);
  perform meta.create_property('plans_test', 'seen_at', 'Seen at', 'datetime');
  perform meta.create_property('plans_test', 'day', 'Day', 'date');
  perform meta.create_property('plans_test', 'later_at', 'Later at', 'calculation', p_calc_sql => 'seen_at', p_calc_output_type => 'datetime');

  -- every date and time column expects records to share one, old and new
  select string_agg(c.relname || '.' || a.attname, ', ') into v_missing
  from pg_attribute a join pg_class c on c.oid = a.attrelid
  where c.relnamespace = 'crm'::regnamespace and c.relkind = 'r' and c.relname ~ '^pc_[0-9]{4}$'
    and a.atttypid = 'timestamptz'::regtype and a.attnum > 0 and not a.attisdropped and a.attname !~ '^row_'
    and not coalesce('n_distinct=-0.05' = any (a.attoptions), false);
  if v_missing is not null then raise exception 'no n_distinct on %', v_missing; end if;
  if (select array_to_string(attoptions, ',') from pg_attribute where attrelid = format('crm.%I', v_obj)::regclass and attname = 'day') ~ 'n_distinct' then
    raise exception 'a date has few enough days to count them';
  end if;

  -- so contacts per month are grouped by several processes
  insert into crm.pc_0010 (name, created_at) select 'Plan ' || i, now() - i * interval '1 minute' from generate_series(1, 30000) i;
  analyze crm.pc_0010;
  perform set_config('min_parallel_table_scan_size', '0', true), set_config('parallel_setup_cost', '0', true);
  perform set_config('pcrm.access', 'all', true), set_config('pcrm.hidden_properties', '', true);
  set local role pc_view_reader;
  execute $q$explain (format json) select date_trunc('month', created_at) as month, count(*) from view_data.contacts group by 1$q$ into v_plan;
  if v_plan !~ '"Partial Mode": "Partial"' then raise exception E'contacts per month are grouped in one process:\n%', v_plan; end if;
  -- and associations do not turn parallel work off for the whole query
  execute $q$explain (format json) select date_trunc('month', created_at) as month, count(*) from view_data.contacts
    where exists (select 1 from view_data.associations where record_id = 'none') group by 1$q$ into v_plan;
  if v_plan !~ '"Partial Mode": "Partial"' then raise exception E'associations keep a query in one process:\n%', v_plan; end if;
  reset role;
  raise notice 'ok view query plans';
end $t$;

rollback;
