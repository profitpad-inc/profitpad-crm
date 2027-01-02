-- WhatsApp safeguards (0267). Rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare v_user text; v_ct text; v_msg text; v_ok boolean := false;
begin
  if (select array_agg(api_name order by api_name) from meta.pc_0002 where object_type_id = 'pc_0010' and read_only
      and api_name in ('whatsapp_opt_in', 'whatsapp_opt_in_at', 'whatsapp_opt_in_source', 'whatsapp_id'))
     is distinct from array['whatsapp_opt_in_at', 'whatsapp_opt_in_source'] then raise exception 'the contact properties are wrong'; end if;
  insert into crm.pc_0000 (name) values ('Owner') returning pc_0000_id into v_user;
  insert into crm.pc_0069 (body, direction, status, channel, from_number) values ('In', '{inbound}', '{received}', '{whatsapp}', 'CA.Abc123') returning pc_0069_id into v_msg;
  insert into crm.pc_0010 (first_name, owner) values ('Vera', array[v_user]) returning pc_0010_id into v_ct;
  update crm.pc_0010 set whatsapp_id = 'CA.abc123' where pc_0010_id = v_ct;
  if exists (select 1 from crm.associations_both where object_type_id = 'pc_0069' and record_id = v_msg) then raise exception 'another ID brought the message'; end if;
  update crm.pc_0010 set whatsapp_id = ' CA.Abc123 ' where pc_0010_id = v_ct;
  if not exists (select 1 from crm.associations_both where object_type_id = 'pc_0069' and record_id = v_msg and other_record_id = v_ct) then raise exception 'the message did not go to the contact'; end if;
  if (select owner from crm.pc_0069 where pc_0069_id = v_msg) is distinct from array[v_user] then raise exception 'the owner did not come along'; end if;
  begin
    update auth.message_channels set paused = 'maybe' where channel = 'whatsapp';
  exception when check_violation then v_ok := true;
  end;
  if not v_ok then raise exception 'any pause is allowed'; end if;
end $t$;
rollback;
\echo whatsapp safeguard tests passed
