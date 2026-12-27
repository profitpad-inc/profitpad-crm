-- Migration 0244: indexes for Prospecting and lists, and which queries of the
-- stock views may reuse a result. Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_line text;
  v_plan text := '';
  v_s text;
begin
  select string_agg(v.slug || '.' || q.key, ' ' order by v.slug, q.key) into v_s
  from crm.pc_0055 v, jsonb_each(v.queries::jsonb) q
  where v.created_by = 'system:migration' and jsonb_typeof(q.value) = 'object' and q.value ? 'cache_minutes';
  if v_s is distinct from 'prospecting-lead-stages.metrics reporting.counts reporting.money_by_currency reporting.open_deals_by_stage reporting.won_by_month' then
    raise exception 'queries that reuse a result: %', v_s;
  end if;
  if exists (select 1 from crm.pc_0055 where created_by = 'system:migration' and queries::jsonb <> draft_queries::jsonb) then
    raise exception 'a stock view has a draft that differs from what is published';
  end if;

  perform set_config('enable_seqscan', 'off', true), set_config('enable_bitmapscan', 'off', true);
  for v_line in explain (costs off)
    select h.record_id, min(h.changed_at) from view_data.property_history h
    where h.object = 'contacts' and h.property = 'lifecycle_stage' and h.new_text in ('sql', 'customer') group by 1
  loop
    v_plan := v_plan || v_line || E'\n';
  end loop;
  if v_plan !~ 'record_history_stage_idx' then raise exception E'stage history does not use its index:\n%', v_plan; end if;

  v_plan := '';
  for v_line in explain (costs off)
    select lm.record_id from meta.list_members lm where lm.list_id = '0000000001' order by lm.added_at desc, lm.record_id limit 50
  loop
    v_plan := v_plan || v_line || E'\n';
  end loop;
  if v_plan !~ 'list_members_newest_idx' or v_plan ~ 'Sort' then raise exception E'the newest members are sorted, not read from the index:\n%', v_plan; end if;
end $t$;

-- a query an admin changed keeps running every time, the rest still change
update crm.pc_0055 set queries = '{"counts": {"sql": "select 1 as contacts"}, "note": "select 2 as n"}', draft_queries = null
where slug = 'reporting' and created_by = 'system:migration';
\ir ../migrations/0244_report_speed.sql
do $t$ begin
  if (select queries from crm.pc_0055 where slug = 'reporting') <> '{"counts": {"sql": "select 1 as contacts"}, "note": "select 2 as n"}' then
    raise exception 'a changed query was touched';
  end if;
  raise notice 'ok report speed';
end $t$;

rollback;
