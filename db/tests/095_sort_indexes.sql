-- Migration 0252: the sort indexes exist, serve the API's sorts both ways and
-- custom views' owner filter, and survive a change to the property. Rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v record;
  v_line text;
  v_plan text;
  v_n int;
begin
  select count(*) into v_n from pg_indexes where schemaname = 'crm' and indexname like '%\_sort\_idx';
  if v_n <> 9 then raise exception '% sort indexes, not 9', v_n; end if;

  -- rows for the planner to weigh the indexes by: a tenth without a value
  insert into crm.pc_0010 (first_name, last_name, phone)
    select 'S', case when i % 10 > 0 then 'Sort ' || i % 90 end, case when i % 10 > 0 then jsonb_build_array(jsonb_build_object('value', '+1613555' || lpad(i::text, 4, '0'))) end
    from generate_series(1, 1000) i;
  insert into crm.pc_0012 (name, amount, close_date)
    select 'Sort ' || i, case when i % 10 > 0 then i end, case when i % 10 > 0 then date '2026-01-01' + i end from generate_series(1, 1000) i;
  foreach v_line in array array['pc_0030', 'pc_0031', 'pc_0033'] loop
    execute format('insert into crm.%I (name) select ''Sort '' || i from generate_series(1, 1000) i', v_line);
    execute format('analyze crm.%I', v_line);
  end loop;
  analyze crm.pc_0010;
  analyze crm.pc_0012;

  perform set_config('enable_seqscan', 'off', true), set_config('enable_bitmapscan', 'off', true);
  -- as api/src/search.ts writes them: ascending, and descending without the empty values
  for v in
    select code, idx, expr from (values
      ('pc_0010', 'pc_0010_last_name_sort_idx', 't."last_name"'),
      ('pc_0010', 'pc_0010_owner_sort_idx', 't."owner"[1]'),
      ('pc_0010', 'pc_0010_primary_phone_sort_idx', $x$(t."phone" -> 0 ->> 'value')$x$),
      ('pc_0012', 'pc_0012_owner_sort_idx', 't."owner"[1]'),
      ('pc_0012', 'pc_0012_amount_sort_idx', 't."amount"'),
      ('pc_0012', 'pc_0012_close_date_sort_idx', 't."close_date"')
    ) x (code, idx, expr)
  loop
    foreach v_line in array array[
      format('select 1 from crm.%I t where t.record_status = %L order by %s asc nulls last, t.%I asc limit 50', v.code, 'active', v.expr, v.code || '_id'),
      format('select 1 from crm.%I t where t.record_status = %L and %s is not null order by %3$s desc, t.%4$I desc limit 50', v.code, 'active', v.expr, v.code || '_id')
    ] loop
      execute 'explain (format json, costs off) ' || v_line into v_plan;
      if v_plan !~ v.idx or v_plan ~ '"(Incremental )?Sort"' then
        raise exception E'% does not serve %:\n%', v.idx, v_line, v_plan;
      end if;
    end loop;
  end loop;

  -- what custom views read for "mine"
  for v in select * from (values ('contacts', 'pc_0010'), ('deals', 'pc_0012'), ('calls', 'pc_0030'), ('emails', 'pc_0031'), ('tasks', 'pc_0033')) x (view, code) loop
    execute format('explain (format json, costs off) select count(*) from view_data.%I x where x.owner = %L', v.view, '0000000001') into v_plan;
    if v_plan !~ (v.code || '_owner_sort_idx') then raise exception E'% by owner does not use its index:\n%', v.view, v_plan; end if;
  end loop;

  -- changing the property's settings keeps the index, deleting it drops the index
  perform meta.update_property('contacts', 'last_name', p_options => '{"single_line": true, "regex": "."}');
  if to_regclass('crm.pc_0010_last_name_sort_idx') is null then raise exception 'editing last name dropped its sort index'; end if;
end $t$;

-- a new index on an expression has statistics at once
drop index crm.pc_0010_primary_phone_sort_idx;
\ir ../migrations/0252_sort_indexes.sql
do $t$ begin
  if not exists (select 1 from pg_stats where schemaname = 'crm' and tablename = 'pc_0010_primary_phone_sort_idx') then
    raise exception 'the new index has no statistics';
  end if;
end $t$;

-- running it again, and on a CRM without some of the columns, changes nothing
\ir ../migrations/0252_sort_indexes.sql
drop index crm.pc_0012_amount_sort_idx;
update meta.pc_0002 set type = 'text' where object_type_id = 'pc_0012' and api_name = 'amount';
\ir ../migrations/0252_sort_indexes.sql
do $t$ begin
  if to_regclass('crm.pc_0012_amount_sort_idx') is not null then raise exception 'an amount of another type was indexed'; end if;
  raise notice 'ok sort indexes';
end $t$;

rollback;
