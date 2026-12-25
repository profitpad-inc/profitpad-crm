-- Chain depth and the limit on the runs one run leads to (migration 0233).
\set ON_ERROR_STOP 1
begin;
set local role pc_api;

do $$
declare
  root bigint;
  prev bigint;
  child bigint;
  n integer;
begin
  update auth.automation_settings set max_chain_depth = 2;
  insert into auth.automation_runs (automation_id, trigger, acts_as)
    values ('test-chain', 'manual', 'automation') returning id into root;

  -- an automation that schedules itself goes on past the depth limit
  prev := root;
  for i in 1..8 loop
    insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
      values ('test-chain', 'scheduled_run', 'automation', prev) returning id into prev;
  end loop;
  if (select chain_depth from auth.automation_runs where id = prev) <> 0
    or (select chain_root_id from auth.automation_runs where id = prev) <> root then
    raise exception 'a scheduled run must keep the depth and the chain of the run that scheduled it';
  end if;

  -- calls go one deeper, up to the limit, also from a scheduled run
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-chain-2', 'automation', 'automation', prev) returning id into child;
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-chain-3', 'record', 'automation', child) returning id into child;
  if (select chain_depth from auth.automation_runs where id = child) <> 2 then raise exception 'calls and record changes go one deeper'; end if;
  begin
    insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
      values ('test-chain-4', 'automation', 'automation', child);
    raise exception 'a call went past the depth limit';
  exception when sqlstate 'PCA01' then null;
  end;

  -- 8 scheduled and 1 called; the record change and the refused call do not count
  select runs into n from auth.automation_chains where root_run_id = root;
  if n is distinct from 9 then raise exception 'expected 9 counted runs, got %', n; end if;

  -- a failed insert gives its place back
  begin
    insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id, status)
      values ('test-chain', 'scheduled_run', 'automation', root, 'bogus');
    raise exception 'an invalid status was accepted';
  exception when check_violation then null;
  end;
  select runs into n from auth.automation_chains where root_run_id = root;
  if n is distinct from 9 then raise exception 'a failed insert was counted'; end if;

  -- at the limit, also when the first run is already cleaned up
  update auth.automation_chains set runs = 1999 where root_run_id = root;
  delete from auth.automation_runs where id = root;
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-chain', 'scheduled_run', 'automation', prev);
  begin
    insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
      values ('test-chain', 'scheduled_run', 'automation', prev);
    raise exception 'a chain went past its limit';
  exception when sqlstate 'PCA01' then null;
  end;
  -- record changes still start runs
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-chain', 'record', 'automation', prev);

  -- a day later it counts from one again
  update auth.automation_chains set since = now() - interval '25 hours' where root_run_id = root;
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-chain', 'scheduled_run', 'automation', prev);
  select runs into n from auth.automation_chains where root_run_id = root;
  if n is distinct from 1 then raise exception 'the count did not start over after a day'; end if;

  -- a record change whose run is gone still starts a run
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-chain', 'record', 'automation', root) returning id into child;
  if (select chain_depth from auth.automation_runs where id = child) <> 1 then raise exception 'depth without a parent'; end if;
end $$;

reset role;
rollback;
