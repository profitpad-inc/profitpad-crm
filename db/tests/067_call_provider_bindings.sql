-- Provider actions require a trusted call, resource and active connection.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_n int;
  v_conn bigint;
  v_call text;
  v_host text;
begin
  perform set_config('crm.actor', 'test', true);

  select count(*) into v_n from meta.pc_0002 where object_type_id = 'pc_0030' and read_only
    and api_name in ('manage_key','calendar_connection_id','calendar_provider','calendar_id',
                     'calendar_event_id','meeting_platform','external_meeting_id');
  if v_n <> 7 then raise exception 'provider properties must be read-only'; end if;
  if has_table_privilege('pc_api','auth.call_provider_bindings','UPDATE,DELETE') then
    raise exception 'provider bindings must be immutable';
  end if;
  insert into crm.pc_0000 (name) values ('Calendar host') returning pc_0000_id into v_host;
  insert into auth.calendar_connections (user_id,provider,provider_subject)
    values (v_host,'google','test') returning id into v_conn;
  insert into crm.pc_0030 (name,owner,calendar_connection_id,calendar_provider,calendar_event_id,
                           manage_key,meeting_platform,external_meeting_id)
    values ('Booked',array[v_host],v_conn::text,'google','evt',repeat('a',32),'{zoom}','123456789')
    returning pc_0030_id into v_call;
  if exists (select from auth.bound_call_providers where call_id = v_call) then raise exception 'unbound call trusted'; end if;
  insert into auth.call_provider_bindings (call_id,host,connection_id,provider,event_id,manage_key,zoom_id,zoom_account_id)
    values (v_call,v_host,v_conn,'google','evt',repeat('a',32),'123456789','account');
  if not exists (select from auth.bound_call_providers where call_id = v_call) then raise exception 'booking missing'; end if;
  update crm.pc_0030 set external_meeting_id = '987654321' where pc_0030_id = v_call;
  if exists (select from auth.bound_call_providers where call_id = v_call) then raise exception 'changed meeting trusted'; end if;
  update crm.pc_0030 set external_meeting_id = '123456789', owner = null where pc_0030_id = v_call;
  if exists (select from auth.bound_call_providers where call_id = v_call) then raise exception 'changed owner trusted'; end if;
  update crm.pc_0030 set owner = array[v_host] where pc_0030_id = v_call;
  update auth.calendar_connections set status = 'disconnected' where id = v_conn;
  if exists (select from auth.bound_call_providers where call_id = v_call) then raise exception 'inactive connection trusted'; end if;

  raise notice 'ok 067 call provider bindings';
end $t$;
rollback;
