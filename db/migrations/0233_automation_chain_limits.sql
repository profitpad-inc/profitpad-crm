-- Limits on the runs one run leads to. Before, a run could schedule or start
-- others without end (scheduleRun kept its chain depth).
--
-- Every run knows the first run of its chain (chain_root_id, null for that
-- first run). For each chain, runs started by runAutomation and scheduleRun
-- are counted, at most 2,000 in 24 hours. Runs started by record changes are
-- not counted: one job may update thousands of records, and those runs have
-- the depth limit and the limit per record and minute (engine.ts). A
-- scheduled run keeps the depth of the run that scheduled it, so an
-- automation can go on scheduling itself.
create table auth.automation_chains (
  root_run_id bigint primary key,
  runs integer not null,
  since timestamptz not null default now()
);
grant select, insert, update, delete on auth.automation_chains to pc_api;

alter table auth.automation_runs add column chain_root_id bigint;
create index automation_runs_chain_root_idx on auth.automation_runs (chain_root_id) where chain_root_id is not null;

create function auth.admit_child_run() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  v_depth integer;
  v_limit integer;
begin
  -- the parent stays until this run is in, so the cleanup of old runs cannot
  -- take the chain's counter in between
  select coalesce(chain_root_id, id), chain_depth into new.chain_root_id, v_depth
  from auth.automation_runs where id = new.parent_run_id for key share;
  if not found then
    -- a record change handled after the run that made it was cleaned up
    new.chain_root_id := null;
    v_depth := 0;
  end if;
  new.chain_depth := v_depth + case when new.trigger = 'scheduled_run' then 0 else 1 end;

  v_limit := coalesce((select max_chain_depth from auth.automation_settings), 5);
  if new.trigger <> 'scheduled_run' and new.chain_depth > v_limit then
    raise exception using errcode = 'PCA01',
      message = format('automations calling automations stopped at depth %s (Settings > Automations)', v_limit);
  end if;

  if new.chain_root_id is not null and new.trigger in ('automation', 'scheduled_run') then
    insert into auth.automation_chains as c (root_run_id, runs) values (new.chain_root_id, 1)
    on conflict (root_run_id) do update set
      runs = case when c.since <= now() - interval '1 day' then 1 else c.runs + 1 end,
      since = case when c.since <= now() - interval '1 day' then now() else c.since end
    where c.runs < 2000 or c.since <= now() - interval '1 day';
    if not found then
      raise exception using errcode = 'PCA01',
        message = 'one run can lead to at most 2000 others in 24 hours through runAutomation and scheduleRun';
    end if;
  end if;
  return new;
end $$;

create trigger admit_child_run before insert on auth.automation_runs
for each row when (new.parent_run_id is not null) execute function auth.admit_child_run();
