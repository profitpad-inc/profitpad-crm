-- Keep the lifetime count separate from history: deleting or finishing a run
-- must not give its surviving descendants more room to enqueue.
create table auth.automation_lineages (
  root_run_id bigint primary key,
  descendants integer not null
);
grant select, insert, update, delete on auth.automation_lineages to pc_api;

alter table auth.automation_runs add column lineage_root_id bigint;
create index automation_runs_lineage_root_idx on auth.automation_runs (lineage_root_id) where lineage_root_id is not null;

create function auth.admit_automation_descendant() returns trigger
language plpgsql set search_path = pg_catalog as $$
declare
  parent_depth integer;
  depth_limit integer;
begin
  -- Hold the parent through insertion so retention cannot remove the last
  -- run in this lineage while admission is in flight.
  select coalesce(lineage_root_id, id), chain_depth into new.lineage_root_id, parent_depth
    from auth.automation_runs where id = new.parent_run_id for key share;
  if not found then
    raise exception using errcode = 'PCA01', message = 'the parent automation run is no longer available';
  end if;

  depth_limit := coalesce((select max_chain_depth from auth.automation_settings), 5);
  new.chain_depth := parent_depth + 1;
  if new.chain_depth > depth_limit then
    raise exception using errcode = 'PCA01', message = format('automation chain stopped at depth %s (Settings > Automations)', depth_limit);
  end if;

  -- A run already present at upgrade without a lineage starts a budget on
  -- its first new child. New descendants always inherit the same root.
  insert into auth.automation_lineages as l (root_run_id, descendants)
  values (new.lineage_root_id, 1)
  on conflict (root_run_id) do update set descendants = l.descendants + 1
    where l.descendants < 2000;
  if not found then
    raise exception using errcode = 'PCA01', message = 'an automation chain can start at most 2000 descendant runs';
  end if;
  return new;
end;
$$;

create trigger admit_automation_descendant before insert on auth.automation_runs
for each row when (new.parent_run_id is not null) execute function auth.admit_automation_descendant();
