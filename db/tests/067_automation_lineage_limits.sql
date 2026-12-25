\set ON_ERROR_STOP 1
begin;
set local role pc_api;

do $$
declare
  root bigint;
  scheduled bigint;
  called bigint;
  other_root bigint;
begin
  update auth.automation_settings set max_chain_depth = 2;
  insert into auth.automation_runs (automation_id, trigger, acts_as)
    values ('test-lineage', 'manual', 'automation') returning id into root;
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-lineage', 'scheduled_run', 'automation', root) returning id into scheduled;
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-lineage-next', 'automation', 'automation', scheduled) returning id into called;

  if (select chain_depth from auth.automation_runs where id = scheduled) <> 1
    or (select chain_depth from auth.automation_runs where id = called) <> 2 then
    raise exception 'descendants must increase the chain depth';
  end if;
  begin
    insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
      values ('test-lineage-next', 'scheduled_run', 'automation', called);
    raise exception 'a self-scheduled run exceeded the depth limit';
  exception when sqlstate 'PCA01' then null;
  end;

  -- A successful reservation and the run must roll back together.
  begin
    insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
      values ('test-lineage', 'invalid_trigger', 'automation', root);
    raise exception 'invalid trigger was accepted';
  exception when check_violation then null;
  end;
  if (select descendants from auth.automation_lineages where root_run_id = root) is distinct from 2 then
    raise exception 'mixed descendants did not share a counter or a rejected insert spent budget';
  end if;

  -- Fast forward to the budget boundary and purge the old root and sibling.
  update auth.automation_lineages set descendants = 1999 where root_run_id = root;
  delete from auth.automation_runs where id in (root, called);
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-lineage', 'record', 'automation', scheduled);
  begin
    insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
      values ('test-lineage', 'scheduled_run', 'automation', scheduled);
    raise exception 'a self-scheduled run exceeded the shared budget';
  exception when sqlstate 'PCA01' then null;
  end;
  if (select descendants from auth.automation_lineages where root_run_id = root) is distinct from 2000 then
    raise exception 'deleting history changed the remaining budget';
  end if;

  insert into auth.automation_runs (automation_id, trigger, acts_as)
    values ('test-lineage', 'schedule', 'automation') returning id into other_root;
  insert into auth.automation_runs (automation_id, trigger, acts_as, parent_run_id)
    values ('test-lineage', 'scheduled_run', 'automation', other_root);
end;
$$;
rollback;
