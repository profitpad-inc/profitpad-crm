-- Agreeing to text messages (0212): the contact properties.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
begin
  if (select read_only from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'sms_opt_in') is distinct from false
     or (select read_only from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'sms_opt_in_at') is distinct from true then
    raise exception 'the contact opt-in properties are wrong';
  end if;
  set local role pc_api;
  insert into crm.pc_0010 (first_name) values ('Agreed');
  update crm.pc_0010 set sms_opt_in = '{true}', sms_opt_in_at = now() where first_name = 'Agreed';
  if not exists (select 1 from crm.pc_0010 where first_name = 'Agreed' and sms_opt_in = '{true}') then raise exception 'the opt-in was not saved'; end if;
  reset role;
end $t$;
rollback;
