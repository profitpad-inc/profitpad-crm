-- Migration 0262: emails opened lately are found by an index. Rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare
  v_plan text;
begin
  insert into crm.pc_0031 (name, direction, first_opened_at)
    select 'Mail ' || i, '{outbound}', case when i % 3 = 0 then now() - i * interval '1 hour' end from generate_series(1, 6000) i;
  analyze crm.pc_0031;
  perform set_config('pcrm.access', 'all', true), set_config('pcrm.hidden_properties', '', true);
  set local role pc_view_reader;
  execute $q$explain (format json) select pc_0031_id from view_data.emails where direction = 'outbound' and first_opened_at > now() - interval '5 days'$q$ into v_plan;
  reset role;
  if v_plan !~ 'pci_native_emails_first_opened_at' then raise exception E'opened emails are not found by the index:\n%', v_plan; end if;
  raise notice 'ok email opens index';
end $t$;
rollback;
