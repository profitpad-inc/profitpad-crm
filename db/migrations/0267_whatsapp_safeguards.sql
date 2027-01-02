-- What keeps the WhatsApp number in good standing with Meta (docs/sms.md,
-- "Keeping the number in good standing"): who agreed to WhatsApp messages, a
-- pause when Meta limits the number, people who hide their phone number behind
-- a username, and booking reminders for visitors who picked WhatsApp.

select set_config('crm.actor', 'system:migration', true);

select meta.create_property(
  p_object => 'contacts', p_api_name => 'whatsapp_opt_in', p_label => 'Agreed to WhatsApp messages', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]',
  p_description => 'Yes: the contact sent a form that says they may be messaged on WhatsApp, or told someone so. Not needed for a contact who wrote on WhatsApp first.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'whatsapp_opt_in_at', p_label => 'Agreed to WhatsApp at', p_type => 'datetime',
  p_description => 'When the contact last agreed to WhatsApp messages.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'whatsapp_opt_in_source', p_label => 'How they agreed to WhatsApp', p_type => 'text',
  p_options => '{"single_line": true}',
  p_description => 'The form and the words on it, or who in the CRM said the contact agreed.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'whatsapp_id', p_label => 'WhatsApp ID', p_type => 'text',
  p_options => '{"single_line": true}',
  p_description => 'For someone who hides their phone number on WhatsApp: the ID in the From field of their WhatsApp message.', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0010' and api_name in ('whatsapp_opt_in_at', 'whatsapp_opt_in_source');
select meta._log_change('update_property', 'pc_0010', null, '{"read_only": ["whatsapp_opt_in_at", "whatsapp_opt_in_source"]}');

create index pc_0010_whatsapp_id_idx on crm.pc_0010 (btrim(whatsapp_id)) where whatsapp_id is not null;

-- As 0265 does for Signal: a contact who gets a WhatsApp ID gets the messages
-- with it that are on no contact yet.
create function meta.tg_contact_whatsapp_id() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_id text := btrim(new.whatsapp_id);
  v_message record;
begin
  if new.record_status <> 'active' or v_id !~ '^[A-Z]{2}\.[A-Za-z0-9]{1,128}$' then return null; end if;
  for v_message in
    select t.pc_0069_id as id, t.owner is null as takes_owner from crm.pc_0069 t
    where t.from_number = v_id and t.direction[1] = 'inbound' and t.channel[1] = 'whatsapp' and t.record_status = 'active'
      and not exists (select 1 from crm.associations_both a
        where a.object_type_id = 'pc_0069' and a.record_id = t.pc_0069_id and a.other_object_type_id = 'pc_0010')
  loop
    perform meta.associate('pc_0069', v_message.id, 'pc_0010', new.pc_0010_id);
    if v_message.takes_owner and new.owner is not null then
      update crm.pc_0069 set owner = new.owner where pc_0069_id = v_message.id;
    end if;
  end loop;
  return null;
end $$;
revoke all on function meta.tg_contact_whatsapp_id() from public;
create trigger contact_whatsapp_id_added after insert on crm.pc_0010
  for each row when (new.whatsapp_id is not null) execute function meta.tg_contact_whatsapp_id();
create trigger contact_whatsapp_id_changed after update of whatsapp_id on crm.pc_0010
  for each row when (new.whatsapp_id is not null and new.whatsapp_id is distinct from old.whatsapp_id) execute function meta.tg_contact_whatsapp_id();

-- How Meta and Twilio see the number (api/src/sms/whatsapp-health.ts)
alter table auth.message_channels
  add column sender_status text check (char_length(sender_status) <= 50),
  add column quality text check (char_length(quality) <= 50),
  add column checked_at timestamptz,
  -- offline and quality end by themselves, locked when an admin says so
  add column paused text check (paused in ('offline', 'quality', 'locked')),
  add column paused_reason text check (char_length(paused_reason) <= 500),
  add column paused_at timestamptz,
  -- when admins were last told that nothing was sent or received for weeks
  add column idle_told_at timestamptz;

-- A reminder goes by SMS, or on WhatsApp when the visitor picked that. body is
-- the SMS either way, sent when WhatsApp cannot take it.
alter table auth.booking_texts
  add column channel text not null default 'sms' check (channel in ('sms', 'whatsapp')),
  add column template jsonb;

alter table auth.notification_emails drop constraint notification_emails_kind_check;
alter table auth.notification_emails add constraint notification_emails_kind_check
  check (kind in ('mention', 'task_assigned', 'invite', 'api', 'test', 'sign_in_as', 'signing', 'call', 'whatsapp'));
