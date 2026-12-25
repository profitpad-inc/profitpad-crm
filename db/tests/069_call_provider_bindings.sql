-- Bookings keep their own calendar event and Zoom meeting (0229), and people
-- cannot change the call's copies. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare
  v_n int;
  v_call text;
  v_host text;
  v_other text;
  v auth.call_provider_bindings;
begin
  perform set_config('crm.actor', 'test', true);
  select count(*) into v_n from meta.pc_0002 where object_type_id = 'pc_0030' and read_only
    and api_name in ('manage_key','calendar_connection_id','calendar_provider','calendar_id',
                     'calendar_event_id','meeting_platform','external_meeting_id');
  if v_n <> 7 then raise exception 'provider properties must be read only'; end if;
  if has_table_privilege('pc_api', 'auth.call_provider_bindings', 'UPDATE') or has_table_privilege('pc_api', 'auth.call_provider_bindings', 'DELETE') then
    raise exception 'bindings must not change once made';
  end if;
  set local role pc_api;
  insert into auth.call_provider_bindings (call_id, manage_key, host, connection_id, provider, event_id)
    values ('00000000aa', repeat('a', 32), '0000000001', 1, 'google', 'evt');
  begin
    insert into auth.call_provider_bindings (call_id, manage_key, host, connection_id, provider, event_id)
      values ('00000000ab', repeat('a', 32), '0000000001', 1, 'google', 'evt2');
    raise exception 'two bookings share a key';
  exception when unique_violation then null;
  end;
  begin
    insert into auth.call_provider_bindings (call_id, manage_key, host, connection_id, provider, event_id, zoom_account_id)
      values ('00000000ab', repeat('b', 32), '0000000001', 1, 'google', 'evt2', 'account');
    raise exception 'a Zoom account without a meeting was accepted';
  exception when check_violation then null;
  end;
  reset role;

  -- a booking from before: bound from what the booking page wrote, not from
  -- what someone changed since
  insert into crm.pc_0000 (name) values ('Host') returning pc_0000_id into v_host;
  insert into crm.pc_0000 (name) values ('Other') returning pc_0000_id into v_other;
  perform set_config('crm.actor', 'public', true);
  perform set_config('crm.source', 'booking_page', true);
  insert into crm.pc_0030 (name, owner, calendar_connection_id, calendar_provider, calendar_event_id, manage_key, meeting_platform, external_meeting_id)
    values ('Booked', array[v_host], '7', 'google', 'evt9', repeat('c', 32), '{zoom}', '123456789') returning pc_0030_id into v_call;
  perform set_config('crm.actor', 'user:0000000002', true);
  perform set_config('crm.source', 'api', true);
  update crm.pc_0030 set owner = array[v_other], calendar_event_id = 'other', external_meeting_id = '987654321' where pc_0030_id = v_call;
  set local role pc_api;
  perform auth.bind_bookings(v_call);
  reset role;
  select * into v from auth.call_provider_bindings where call_id = v_call;
  if v.manage_key is distinct from repeat('c', 32) or v.host is distinct from v_host or v.event_id is distinct from 'evt9' or v.zoom_id is distinct from '123456789' then
    raise exception 'wrong binding: %', v;
  end if;
  -- a call added by hand has none
  insert into crm.pc_0030 (name, owner, calendar_connection_id, calendar_provider, calendar_event_id, manage_key)
    values ('By hand', array[v_host], '7', 'google', 'evt10', repeat('d', 32)) returning pc_0030_id into v_call;
  perform auth.bind_bookings();
  if exists (select 1 from auth.call_provider_bindings where call_id = v_call) then raise exception 'a call added by hand is bound'; end if;
  raise notice 'ok 069 call provider bindings';
end $t$;
rollback;
