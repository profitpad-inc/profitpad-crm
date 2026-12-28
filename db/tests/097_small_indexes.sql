-- Migration 0254: the duplicate contact indexes are gone and only then, and
-- open tasks and texts are found by their own indexes. Rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v record;
  v_plan text;
begin
  if to_regclass('crm.pc_0010_phone_idx') is not null or to_regclass('crm.pc_0010_email_unsubscribed_topics_gin') is not null then
    raise exception 'a duplicate contact index is still there';
  end if;

  insert into crm.pc_0033 (name, status, due_at)
    select 'Open ' || i, case when i % 10 = 0 then '{not_started}' when i % 10 = 1 then null else '{completed}' end::text[], now() + i * interval '1 hour' from generate_series(1, 2000) i;
  insert into crm.pc_0069 (name, direction, status, sent_at)
    select 'Text ' || i, '{outbound}', '{delivered}', now() - i * interval '1 minute' from generate_series(1, 2000) i;
  analyze crm.pc_0033;
  analyze crm.pc_0069;
  perform set_config('enable_seqscan', 'off', true);

  for v in
    select * from (values
      -- as api/src/search.ts writes the home page's search
      ('pc_0033_open_owner_idx', $q$select count(*) from crm.pc_0033 t where t.record_status = 'active' and t."owner" && '{0000000001}'::text[] and not coalesce(t."status" && '{completed}'::text[], false)$q$),
      ('pc_0033_open_due_idx', $q$select 1 from crm.pc_0033 t where t.record_status = 'active' and not coalesce(t."status" && '{completed}'::text[], false) order by t."due_at" asc nulls last, t."pc_0033_id" asc limit 5$q$),
      ('pc_0069_on_its_way_idx', $q$select 1 from crm.pc_0069 where direction[1] = 'outbound' and record_status in ('active', 'archived') and sent_at < now() - interval '1 minute'
        and ((status[1] = 'queued' and sent_at > now() - interval '6 hours') or (status[1] = 'sent' and sent_at > now() - interval '30 minutes')) order by sent_at desc limit 50$q$),
      ('pc_0069_media_idx', $q$select 1 from crm.pc_0069 t where t.direction[1] = 'inbound' and t.media like '[{%' and t.record_status in ('active', 'archived') order by t.sent_at desc nulls last limit 50$q$)
    ) x (idx, q)
  loop
    -- the soonest due: read in order, not gathered and sorted
    perform set_config(x, case when v.idx = 'pc_0033_open_due_idx' then 'off' else 'on' end, true) from unnest(array['enable_sort', 'enable_incremental_sort']) x;
    execute 'explain (format json, costs off) ' || v.q into v_plan;
    if v_plan !~ v.idx then raise exception E'% is not used:\n%', v.idx, v_plan; end if;
  end loop;
end $t$;

-- a duplicate stays when the property's own index is missing or not the same
drop index crm.pc_0033_open_owner_idx, crm.pc_0033_open_due_idx, crm.pc_0069_media_idx;
create index pc_0010_phone_idx on crm.pc_0010 using gin (phone jsonb_path_ops) where record_status = 'active';
create index pc_0010_email_unsubscribed_topics_gin on crm.pc_0010 using gin (email_unsubscribed_topics);
do $t$
declare v text;
begin
  select indexrelid::regclass::text into v from pg_index i join pg_attribute a on a.attrelid = i.indrelid and a.attnum = i.indkey[0]
    where i.indrelid = 'crm.pc_0010'::regclass and a.attname = 'phone' and i.indpred is null and i.indexrelid::regclass::text like 'crm.pci\_%\_gin';
  execute 'drop index ' || v;
end $t$;
-- a renamed completed choice is still found; without one there is no index
update meta.pc_0003 set api_value = 'finished', label = 'Complete (done)' where api_value = 'completed'
  and property_id = (select pc_0002_id from meta.pc_0002 where object_type_id = 'pc_0033' and api_name = 'status');
alter table crm.pc_0069 rename column media to media_old;
\ir ../migrations/0254_small_indexes.sql
do $t$ begin
  if to_regclass('crm.pc_0010_phone_idx') is null then raise exception 'the only phone index was dropped'; end if;
  if to_regclass('crm.pc_0010_email_unsubscribed_topics_gin') is not null then raise exception 'the duplicate topics index was kept'; end if;
  if pg_get_indexdef('crm.pc_0033_open_due_idx'::regclass) !~ '\{finished\}' then raise exception 'the renamed choice is not in the index'; end if;
  if to_regclass('crm.pc_0069_media_idx') is not null then raise exception 'an index on a missing column'; end if;
end $t$;
drop index crm.pc_0033_open_owner_idx, crm.pc_0033_open_due_idx;
update meta.pc_0003 set api_value = 'over', label = 'Over' where api_value = 'finished';
\ir ../migrations/0254_small_indexes.sql
do $t$ begin
  if to_regclass('crm.pc_0033_open_due_idx') is not null then raise exception 'an open tasks index without a completed choice'; end if;
  raise notice 'ok small indexes';
end $t$;

rollback;
