-- When a contact gets a Signal ID, the Signal messages with that account that
-- are on no contact yet go to them (docs/sms.md, "Signal"). Done here, so it
-- counts however the ID is saved: by hand, an import, the API or an automation.

select set_config('crm.actor', 'system:migration', true);

create function meta.adopt_signal_messages(p_contact text) returns integer
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_id text;
  v_owner text[];
  v_message record;
  v_count integer := 0;
begin
  select lower(btrim(c.signal_id)), c.owner into v_id, v_owner
  from crm.pc_0010 c where c.pc_0010_id = p_contact and c.record_status = 'active';
  if v_id is null or v_id !~ '^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$' then return 0; end if;
  for v_message in
    select t.pc_0069_id as id, t.direction[1] = 'inbound' and t.owner is null as takes_owner
    from crm.pc_0069 t
    where split_part(t.signal_message_id, ':', 1) = v_id and t.signal_message_id is not null and t.record_status = 'active'
      and not exists (select 1 from crm.associations_both a
        where a.object_type_id = 'pc_0069' and a.record_id = t.pc_0069_id and a.other_object_type_id = 'pc_0010')
  loop
    perform meta.associate('pc_0069', v_message.id, 'pc_0010', p_contact);
    -- as for one that comes in now: the contact's owner has it
    if v_message.takes_owner and v_owner is not null then
      update crm.pc_0069 set owner = v_owner where pc_0069_id = v_message.id;
    end if;
    v_count := v_count + 1;
  end loop;
  return v_count;
end $$;
revoke all on function meta.adopt_signal_messages(text) from public;

create function meta.tg_contact_signal_id() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  perform meta.adopt_signal_messages(new.pc_0010_id);
  return null;
end $$;
revoke all on function meta.tg_contact_signal_id() from public;

create trigger contact_signal_id_added after insert on crm.pc_0010
  for each row when (new.signal_id is not null) execute function meta.tg_contact_signal_id();
create trigger contact_signal_id_changed after update of signal_id on crm.pc_0010
  for each row when (new.signal_id is not null and new.signal_id is distinct from old.signal_id) execute function meta.tg_contact_signal_id();

-- contacts that have one already
do $m$
declare v_contact text;
begin
  for v_contact in select pc_0010_id from crm.pc_0010 where signal_id is not null and record_status = 'active' loop
    perform meta.adopt_signal_messages(v_contact);
  end loop;
end $m$;
