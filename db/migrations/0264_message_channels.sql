-- WhatsApp and Signal next to SMS (api/src/sms/channels.ts, docs/sms.md). A
-- message on any of them is an sms_messages record with its channel, so the
-- conversation, attachments, roles and erasing a contact work as for texts.
--
--   sms_messages   channel, read_at, signal_message_id
--   contacts       message_channel (preferred), opt-outs for each channel, signal_id
--   auth.message_channels   settings of WhatsApp and Signal
--   auth.scheduled_texts    channel
--
-- Texts from before keep an empty channel, which means SMS.

select set_config('crm.actor', 'system:migration', true);

select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'channel', p_label => 'Channel', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "sms", "label": "SMS"}, {"api_value": "whatsapp", "label": "WhatsApp"}, {"api_value": "signal", "label": "Signal"}]',
  p_description => 'What the message went through. Empty on messages from before WhatsApp and Signal were added: those are SMS.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'read_at', p_label => 'Read at', p_type => 'datetime',
  p_description => 'When the contact read it, as WhatsApp or Signal reports it. SMS does not say.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'signal_message_id', p_label => 'Signal message ID', p_type => 'text',
  p_options => '{"single_line": true, "unique": true}',
  p_description => 'The Signal account and the time that together name a Signal message.', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0069' and api_name in ('channel', 'read_at', 'signal_message_id');
select meta._log_change('update_property', 'pc_0069', null, '{"read_only": ["channel", "read_at", "signal_message_id"]}');

select meta.create_property(
  p_object => 'contacts', p_api_name => 'message_channel', p_label => 'Preferred message channel', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "sms", "label": "SMS"}, {"api_value": "whatsapp", "label": "WhatsApp"}, {"api_value": "signal", "label": "Signal"}]',
  p_description => 'Where the message box starts for this contact. Empty: the channel they used last.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'whatsapp_opt_out', p_label => 'Opted out of WhatsApp messages', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]',
  p_description => 'Yes: the CRM does not message this contact on WhatsApp. Set when they reply STOP there, or by hand.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'whatsapp_opt_out_at', p_label => 'Opted out of WhatsApp at', p_type => 'datetime',
  p_description => 'When the contact replied STOP on WhatsApp.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'signal_opt_out', p_label => 'Opted out of Signal messages', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]',
  p_description => 'Yes: the CRM does not message this contact on Signal. Set when they reply STOP there, or by hand.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'signal_opt_out_at', p_label => 'Opted out of Signal at', p_type => 'datetime',
  p_description => 'When the contact replied STOP on Signal.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'signal_id', p_label => 'Signal ID', p_type => 'text',
  p_options => '{"single_line": true}',
  p_description => 'For someone who hides their phone number on Signal: the ID in the From field of their Signal message.', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0010' and api_name in ('whatsapp_opt_out_at', 'signal_opt_out_at');
select meta._log_change('update_property', 'pc_0010', null, '{"read_only": ["whatsapp_opt_out_at", "signal_opt_out_at"]}');

create index pc_0010_signal_id_idx on crm.pc_0010 (signal_id) where signal_id is not null;

-- a Signal message whose sender's number is hidden is matched to earlier ones
create index pc_0069_signal_account_idx on crm.pc_0069 (split_part(signal_message_id, ':', 1)) where signal_message_id is not null;

create table auth.message_channels (
  channel text primary key check (channel in ('whatsapp', 'signal')),
  enabled boolean not null default false,
  -- E.164: the WhatsApp sender, or the number of the linked Signal account
  number text check (number ~ '^\+[1-9][0-9]{6,14}$'),
  -- the linked Signal account's own ID
  account_id text check (account_id ~ '^[0-9a-f-]{36}$'),
  -- the last event read from signal-cli, to go on from there
  last_event_id text check (char_length(last_event_id) <= 100),
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into auth.message_channels (channel) values ('whatsapp'), ('signal');
grant select, update on auth.message_channels to pc_api;

-- Signal is never scheduled: only a person sends there, by hand
alter table auth.scheduled_texts add column channel text not null default 'sms' check (channel in ('sms', 'whatsapp'));
