-- Message channels (0264): the properties, the settings rows, and what may be
-- scheduled. Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_ct text;
  v_msg text;
  v_ok boolean;
begin
  if (select count(*) from meta.pc_0002 where object_type_id = 'pc_0069' and api_name in ('channel', 'read_at', 'signal_message_id') and read_only) <> 3 then
    raise exception 'the message properties are missing or editable';
  end if;
  if (select array_agg(api_name order by api_name) from meta.pc_0002 where object_type_id = 'pc_0010' and not read_only
      and api_name in ('message_channel', 'whatsapp_opt_out', 'whatsapp_opt_out_at', 'signal_opt_out', 'signal_opt_out_at', 'signal_id'))
     is distinct from array['message_channel', 'signal_id', 'signal_opt_out', 'whatsapp_opt_out'] then
    raise exception 'the contact properties are wrong';
  end if;
  if (select count(*) from auth.message_channels where not enabled) <> 2 then raise exception 'the settings rows are missing or on'; end if;

  insert into crm.pc_0010 (first_name, signal_id) values ('Ana', '11111111-1111-4111-8111-111111111111') returning pc_0010_id into v_ct;
  insert into crm.pc_0069 (name, body, direction, status, channel, from_number, signal_message_id)
    values ('Hi', 'Hi', '{inbound}', '{received}', '{signal}', '11111111-1111-4111-8111-111111111111', 'a:1') returning pc_0069_id into v_msg;
  perform meta.associate('contacts', v_ct, 'sms_messages', v_msg);
  v_ok := false;
  begin
    insert into crm.pc_0069 (body, signal_message_id) values ('Again', 'a:1');
  exception when unique_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'a Signal message was stored twice'; end if;

  insert into auth.scheduled_texts (contact_id, user_id, to_number, body, send_at) values (v_ct, '00000000ff', '+14165550100', 'Hi', now());
  if (select channel from auth.scheduled_texts where contact_id = v_ct) <> 'sms' then raise exception 'a scheduled text is not SMS by default'; end if;
  v_ok := false;
  begin
    insert into auth.scheduled_texts (contact_id, user_id, to_number, body, send_at, channel) values (v_ct, '00000000ff', '+14165550100', 'Hi', now(), 'signal');
  exception when check_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'a Signal message was scheduled'; end if;

  perform meta.erase_contact(v_ct);
  if exists (select 1 from crm.pc_0010 where pc_0010_id = v_ct and signal_id is not null)
     or exists (select 1 from crm.pc_0069 where pc_0069_id = v_msg and (body is not null or from_number is not null or signal_message_id is not null)) then
    raise exception 'an erased contact''s Signal details are left';
  end if;
end $t$;

rollback;
\echo message channel tests passed
