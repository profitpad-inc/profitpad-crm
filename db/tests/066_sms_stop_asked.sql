-- Replies that ask for no more texts (0225): a property people can change and
-- filter on, empty to begin with. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
begin
  if (select read_only from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'sms_stop_asked') is distinct from false then
    raise exception 'sms_stop_asked is missing or read only';
  end if;
  insert into crm.pc_0010 (first_name) values ('Asked');
  if exists (select 1 from crm.pc_0010 where first_name = 'Asked' and sms_stop_asked is not null) then raise exception 'a new contact is marked'; end if;
  set local role pc_api;
  update crm.pc_0010 set sms_stop_asked = '{true}' where first_name = 'Asked';
  if not exists (select 1 from crm.pc_0010 where first_name = 'Asked' and sms_stop_asked = '{true}') then raise exception 'the mark was not saved'; end if;
  reset role;
  raise notice 'ok: sms stop asked tests passed';
end $t$;
rollback;
