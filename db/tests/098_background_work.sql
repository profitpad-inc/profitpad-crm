-- Migration 0255: what the background jobs keep to pick up where they stopped,
-- and the indexes the automation queue reads.
begin;

do $t$
declare
  v_plan text;
  v record;
begin
  -- the API's role works with all of it
  if not has_table_privilege('pc_api', 'auth.automation_retries', 'select, insert, update, delete') then
    raise exception 'pc_api cannot use auth.automation_retries';
  end if;
  for v in select * from (values
    ('auth.automation_runs', 'database_lost'), ('auth.email_outbox', 'handed_at'), ('auth.mailbox_sync', 'gmail_place'), ('auth.mailbox_sync', 'ms_inbox_place'),
    ('auth.mailbox_sync', 'ms_sent_place'), ('auth.mailbox_sync', 'next_read_at'), ('auth.calendar_connections', 'every_event_at')) x (t, c)
  loop
    if not has_column_privilege('pc_api', v.t, v.c, 'select, update') then raise exception 'pc_api cannot use %.%', v.t, v.c; end if;
  end loop;

  insert into auth.automation_runs (automation_id, trigger, acts_as, status)
    select lpad((g % 20)::text, 10, '0'), 'record', 'automation', case when g % 500 = 0 then 'running' when g % 501 = 0 then 'queued' else 'succeeded' end
    from generate_series(1, 5000) g;
  analyze auth.automation_runs;
  for v in select * from (values
    ('automation_runs_running_idx', $q$select count(*) from auth.automation_runs where automation_id = '0000000001' and status = 'running'$q$),
    ('automation_runs_queue_idx', $q$select id from auth.automation_runs where automation_id = '0000000001' and status in ('queued', 'waiting') and run_at <= now() order by run_at limit 5$q$)
    ) x (idx, q)
  loop
    execute 'explain (format json, costs off) ' || v.q into v_plan;
    if v_plan !~ v.idx then raise exception E'% is not used:\n%', v.idx, v_plan; end if;
  end loop;
end $t$;

do $t$ begin
  -- a place longer than the providers' links is refused rather than cut off
  insert into auth.mailbox_sync (provider, mailbox, user_id, ms_inbox_place) values ('microsoft', 'a@example.com', '0000000001', repeat('x', 8000));
  begin
    update auth.mailbox_sync set ms_inbox_place = repeat('x', 8001) where mailbox = 'a@example.com';
    raise exception 'a place too long to keep was accepted';
  exception when check_violation then null;
  end;
  raise notice 'ok background work';
end $t$;

rollback;
