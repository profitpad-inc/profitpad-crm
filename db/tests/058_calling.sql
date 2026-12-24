-- Calling (0214): the call properties, the settings row and its rules, and
-- erasing a contact. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_ct text;
  v_call text;
  v_ok boolean;
begin
  if (select count(*) from meta.pc_0002 where object_type_id = 'pc_0030' and read_only
      and api_name in ('from_number', 'to_number', 'twilio_sid', 'recording_sid')) <> 4 then
    raise exception 'the call properties are missing or editable';
  end if;
  -- people correct it (0226)
  if not exists (select 1 from meta.pc_0002 where object_type_id = 'pc_0030' and api_name = 'call_outcome' and not read_only) then
    raise exception 'the outcome cannot be changed';
  end if;
  if (select count(*) from auth.call_settings where not enabled and not recording and incoming ->> 'type' = 'owner') <> 1 then
    raise exception 'calling or recording starts on, or the settings row is missing';
  end if;

  if not exists (select 1 from meta.pc_0003 o join meta.pc_0002 p on p.pc_0002_id = o.property_id
      where p.object_type_id = 'pc_0030' and p.api_name = 'logged_via' and o.api_value = 'calling') then
    raise exception 'Logged via has no choice for phone calls';
  end if;

  v_ok := false;
  begin
    insert into auth.call_users (user_id, ring_phone) values ('00000000aa', true);
  exception when check_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'a phone rings without a number'; end if;
  insert into auth.call_users (user_id, number) values ('00000000aa', '+14165550100');
  v_ok := false;
  begin
    insert into auth.call_users (user_id, number) values ('00000000ab', '+14165550100');
  exception when unique_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'two users share one number'; end if;

  insert into crm.pc_0010 (first_name) values ('Caller') returning pc_0010_id into v_ct;
  insert into crm.pc_0030 (name, call_type, direction, call_outcome, from_number, to_number, twilio_sid, recording_sid)
    values ('Call', '{call}', '{inbound}', '{voicemail}', '+14165550101', '+14165550100', 'CAtest1', 'REtest1') returning pc_0030_id into v_call;
  v_ok := false;
  begin
    insert into crm.pc_0030 (name, twilio_sid) values ('Again', 'CAtest1');
  exception when unique_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'a Twilio call was stored twice'; end if;
  perform meta.associate('contacts', v_ct, 'calls', v_call);
  perform meta.erase_contact(v_ct);
  set constraints all immediate;
  if exists (select 1 from crm.pc_0030 where pc_0030_id = v_call and (from_number is not null or recording_sid is not null)) then
    raise exception 'an erased contact''s call numbers are left';
  end if;
end $t$;

rollback;
\echo calling tests passed
