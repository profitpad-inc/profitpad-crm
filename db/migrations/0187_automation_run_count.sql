-- Automations get a "Number of runs" property, shown in the automations table
-- by default (api/src/routes/ui.ts DEFAULT_COLUMNS).
--
-- Kept by the engine (api/src/automations/engine.ts noteRun) like first_run_at
-- and last_run_at: real runs only (not tests, dry runs or draft runs), without
-- record history. A run is counted once, when it first starts: the new
-- auth.automation_runs.counted flag stops a run that waits, retries or is
-- picked up again after a restart from counting twice.
--
-- The backfill counts the real runs still in auth.automation_runs. Runs the
-- history settings already deleted are not in it, so older automations may
-- start a little low.

alter table auth.automation_runs add column counted boolean not null default false;

select meta.create_property(
  p_object => 'automations', p_api_name => 'run_count', p_label => 'Number of runs', p_type => 'number',
  p_options => '{"decimals": 0, "min": 0}',
  p_description => 'How many times it has run for real (not tests or dry runs).', p_is_native => true);

update meta.pc_0002 set read_only = true where object_type_id = 'pc_0065' and api_name = 'run_count';
select meta._log_change('update_property', 'pc_0065', null, '{"read_only": ["run_count"]}');

do $$
begin
  perform set_config('crm.skip_history', 'on', true);
  update auth.automation_runs set counted = true
  where not draft and not dry_run and trigger <> 'test' and started_at is not null;
  update crm.pc_0065 a set run_count = coalesce(
    (select count(*) from auth.automation_runs r where r.automation_id = a.pc_0065_id and r.counted), 0);
  perform set_config('crm.skip_history', '', true);
end $$;

-- The shared "All automations" view the CRM made gets the column after State,
-- only while its columns are still the ones it was made with.
update ui.views set columns = '[{"type": "property", "property": "name"}, {"type": "property", "property": "folder"}, {"type": "property", "property": "status"}, {"type": "property", "property": "state"}, {"type": "property", "property": "run_count"}, {"type": "property", "property": "last_run_at"}, {"type": "property", "property": "first_run_at"}]'
where object_type_id = 'pc_0065' and owner is null and created_by = 'system'
  and columns = '[{"type": "property", "property": "name"}, {"type": "property", "property": "folder"}, {"type": "property", "property": "status"}, {"type": "property", "property": "state"}, {"type": "property", "property": "last_run_at"}, {"type": "property", "property": "first_run_at"}]'::jsonb;
