-- Text messages (0207): the object and its properties, unique Twilio ids,
-- associations only with contacts, the vendor list, and erasing a contact.
-- Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_ct text;
  v_other text;
  v_co text;
  v_call text;
  v_in text;
  v_out text;
  v_shared text;
  v_ok boolean;
  v_editable text[];
begin
  if not exists (select 1 from meta.pc_0001 where object_type_id = 'pc_0069' and api_name = 'sms_messages') then
    raise exception 'the text messages object is missing';
  end if;
  select array_agg(api_name order by api_name) into v_editable from meta.pc_0002
  where object_type_id = 'pc_0069' and not read_only
    and api_name in ('body', 'direction', 'status', 'from_number', 'to_number', 'sent_at', 'delivered_at', 'owner', 'twilio_sid', 'error', 'media');
  if v_editable is distinct from array['owner'] then raise exception 'only owner may be editable, got %', v_editable; end if;
  if (select read_only from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'sms_opt_out') is distinct from false
     or (select read_only from meta.pc_0002 where object_type_id = 'pc_0010' and api_name = 'sms_opt_out_at') is distinct from true then
    raise exception 'the contact opt-out properties are wrong';
  end if;
  if (select count(*) from auth.sms_settings where not enabled) <> 1 then raise exception 'the settings row is missing or on'; end if;
  -- roles reach texts as they reach emails
  if exists (
    select role_id, can_read, can_create, can_edit, can_delete, can_read_all, can_edit_all, can_delete_all from auth.role_object_permissions where object_type_id = 'pc_0031'
    except
    select role_id, can_read, can_create, can_edit, can_delete, can_read_all, can_edit_all, can_delete_all from auth.role_object_permissions where object_type_id = 'pc_0069') then
    raise exception 'role permissions differ from emails';
  end if;

  insert into crm.pc_0010 (first_name) values ('Texter') returning pc_0010_id into v_ct;
  insert into crm.pc_0010 (first_name) values ('Other') returning pc_0010_id into v_other;
  insert into crm.pc_0011 (name) values ('Text Co') returning pc_0011_id into v_co;
  insert into crm.pc_0030 (name) values ('A call') returning pc_0030_id into v_call;
  insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, twilio_sid)
    values ('Hi', 'Hi', '{inbound}', '{received}', '+14165550100', '+14165550199', now(), 'SMtest1') returning pc_0069_id into v_in;
  insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, twilio_sid)
    values ('Hello', 'Hello', '{outbound}', '{queued}', '+14165550199', '+14165550100', now(), 'SMtest2') returning pc_0069_id into v_out;
  insert into crm.pc_0069 (name, body, direction, status) values ('Both', 'Both', '{outbound}', '{failed}') returning pc_0069_id into v_shared;

  v_ok := false;
  begin
    insert into crm.pc_0069 (body, twilio_sid) values ('Again', 'SMtest1');
  exception when unique_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'a Twilio id was stored twice'; end if;

  perform meta.associate('contacts', v_ct, 'sms_messages', v_in);
  perform meta.associate('sms_messages', v_out, 'contacts', v_ct);
  perform meta.associate('contacts', v_ct, 'sms_messages', v_shared);
  perform meta.associate('contacts', v_other, 'sms_messages', v_shared);
  if (select count(*) from meta.pc_0001 o where meta.association_allowed('pc_0069', o.object_type_id) or meta.association_allowed(o.object_type_id, 'pc_0069')) <> 1
     or not meta.association_allowed('pc_0069', 'pc_0010') then
    raise exception 'text messages may be associated with something other than contacts';
  end if;
  v_ok := false;
  begin
    perform meta.associate('companies', v_co, 'sms_messages', v_in);
  exception when others then v_ok := true;
  end;
  if not v_ok then raise exception 'a text was associated with a company'; end if;
  -- the rules around it are unchanged
  if not meta.association_allowed('pc_0010', 'pc_0030') or not meta.association_allowed('pc_0067', 'pc_0010') or meta.association_allowed('pc_0068', 'pc_0010') then
    raise exception 'another association rule changed';
  end if;

  insert into auth.vendor_agreements (vendor, confirmed_by) values ('twilio', 'test');
  v_ok := false;
  begin
    insert into auth.vendor_agreements (vendor, confirmed_by) values ('acme', 'test');
  exception when check_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'an unknown vendor was accepted'; end if;

  perform meta.erase_contact(v_ct);
  set constraints all immediate;
  set constraints all deferred;
  if exists (select 1 from crm.pc_0069 where pc_0069_id in (v_in, v_out)
             and (record_status <> 'deleted' or body is not null or from_number is not null or to_number is not null)) then
    raise exception 'an erased contact''s texts are left';
  end if;
  if (select body from crm.pc_0069 where pc_0069_id = v_shared and record_status = 'active') is distinct from 'Both' then
    raise exception 'a text another contact is on is gone';
  end if;
end $t$;

rollback;
\echo text message tests passed
