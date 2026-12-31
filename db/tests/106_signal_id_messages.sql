-- A Signal ID brings a contact their messages (0265). Rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';
do $t$
declare
  c_id constant text := '55555555-5555-4555-8555-555555555555';
  v_user text; v_ct text; v_other text; v_taken text; v_in text; v_out text; v_else text;
  v_of text[];
begin
  insert into crm.pc_0000 (name) values ('Owner') returning pc_0000_id into v_user;
  insert into crm.pc_0010 (first_name) values ('Other') returning pc_0010_id into v_other;
  insert into crm.pc_0069 (body, direction, status, channel, from_number, signal_message_id) values ('In', '{inbound}', '{received}', '{signal}', c_id, c_id || ':1') returning pc_0069_id into v_in;
  insert into crm.pc_0069 (body, direction, status, channel, to_number, signal_message_id) values ('Out', '{outbound}', '{sent}', '{signal}', c_id, c_id || ':2') returning pc_0069_id into v_out;
  insert into crm.pc_0069 (body, direction, status, channel, from_number, signal_message_id) values ('Taken', '{inbound}', '{received}', '{signal}', c_id, c_id || ':3') returning pc_0069_id into v_taken;
  perform meta.associate('contacts', v_other, 'sms_messages', v_taken);
  insert into crm.pc_0069 (body, direction, status, channel, from_number, signal_message_id) values ('Else', '{inbound}', '{received}', '{signal}', '66666666-6666-4666-8666-666666666666', '66666666-6666-4666-8666-666666666666:1') returning pc_0069_id into v_else;

  insert into crm.pc_0010 (first_name, owner) values ('Vera', array[v_user]) returning pc_0010_id into v_ct;
  update crm.pc_0010 set signal_id = 'not an id' where pc_0010_id = v_ct;
  update crm.pc_0010 set signal_id = ' ' || upper(c_id) || ' ' where pc_0010_id = v_ct;
  select array_agg(other_record_id order by other_record_id) into v_of from crm.associations_both
    where object_type_id = 'pc_0010' and record_id = v_ct and other_object_type_id = 'pc_0069';
  if v_of is distinct from (select array_agg(x order by x) from unnest(array[v_in, v_out]) x) then raise exception 'the wrong messages went to the contact: %', v_of; end if;
  if (select owner from crm.pc_0069 where pc_0069_id = v_in) is distinct from array[v_user] then raise exception 'the owner did not come along'; end if;
  if (select owner from crm.pc_0069 where pc_0069_id = v_out) is not null then raise exception 'one sent from the phone got an owner'; end if;

  -- a contact made with one
  insert into crm.pc_0010 (first_name, signal_id) values ('Else', '66666666-6666-4666-8666-666666666666') returning pc_0010_id into v_ct;
  if not exists (select 1 from crm.associations_both where object_type_id = 'pc_0069' and record_id = v_else and other_record_id = v_ct) then raise exception 'a new contact did not get their message'; end if;
end $t$;
rollback;
\echo signal id tests passed
