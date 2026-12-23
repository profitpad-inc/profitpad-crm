-- Phone calls through Twilio (api/src/calling/*, Settings > Calling,
-- docs/calling.md): calls out of the CRM and into it, with ring groups, phone
-- menus (IVR), business hours, voicemail and optional recording. Uses the
-- Twilio account of auth.twilio_account (0207). US and Canada numbers only.
--
--   calls (pc_0030)       gain the outcome, both numbers, and the Twilio IDs
--   auth.call_settings    calling on or off, the main number and what happens
--                         to incoming calls (one row)
--   auth.call_users       how each user takes calls, and their own number
--   auth.call_sessions    calls going on now; cleared two days after they end
--
-- Every call is a calls record. Only the calling API writes the new properties.

-- One row. The API key secret signs the short-lived tokens browsers call
-- with; it is sealed (secret-box.ts) and never sent to the UI.
create table auth.call_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  -- E.164
  main_number text check (main_number ~ '^\+1[0-9]{10}$'),
  api_key_sid text check (api_key_sid ~ '^SK[0-9a-f]{32}$'),
  api_key_secret bytea,
  app_sid text check (app_sid ~ '^AP[0-9a-f]{32}$'),
  -- the Twilio account the key and the app belong to
  account_sid text,
  ring_seconds int not null default 20 check (ring_seconds between 5 and 60),
  recording boolean not null default false,
  recording_notice text not null default 'This call may be recorded.' check (char_length(recording_notice) between 1 and 300),
  voicemail_greeting text not null default 'Sorry, we cannot take your call right now. Please leave a message after the tone.' check (char_length(voicemail_greeting) between 1 and 600),
  -- [{id, name, user_ids}]
  groups jsonb not null default '[]' check (jsonb_typeof(groups) = 'array'),
  -- [{id, name, greeting, options: [{digit, action}], fallback}]
  menus jsonb not null default '[]' check (jsonb_typeof(menus) = 'array'),
  -- rung when a contact's owner does not answer or the caller is unknown
  main_group text,
  incoming jsonb not null default '{"type": "owner"}',
  -- {"1": ["09:00", "17:00"], ...}, Sunday is 0; null: always open
  hours jsonb,
  time_zone text not null default 'America/Toronto',
  after_hours jsonb not null default '{"type": "voicemail"}',
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into auth.call_settings (id) values (true);
grant select, insert, update on auth.call_settings to pc_api;

create table auth.call_users (
  user_id text primary key check (user_id ~ '^[0-9a-f]{10}$'),
  ring_browser boolean not null default true,
  ring_phone boolean not null default false,
  own_phone text check (own_phone ~ '^\+1[0-9]{10}$'),
  call_with text not null default 'browser' check (call_with in ('browser', 'phone')),
  -- a Twilio number of their own (set by an admin); otherwise the main one
  number text unique check (number ~ '^\+1[0-9]{10}$'),
  updated_at timestamptz not null default now(),
  check (own_phone is not null or (not ring_phone and call_with = 'browser'))
);
grant select, insert, update, delete on auth.call_users to pc_api;

create table auth.call_sessions (
  call_id text primary key check (call_id ~ '^[0-9a-f]{10}$'),
  twilio_sid text unique,
  direction text not null check (direction in ('inbound', 'outbound')),
  via text check (via in ('browser', 'phone')),
  -- outbound: who is calling. inbound: who answered
  user_id text,
  contact_id text,
  their_number text,
  our_number text,
  state text not null default 'starting' check (state in ('starting', 'ringing', 'live', 'ended')),
  -- inbound: where the call is being sent
  action jsonb,
  -- everyone it rang, who hear about it when nobody answers
  rung text[] not null default '{}',
  recorded boolean not null default false,
  -- the missed call or voicemail email went out (check.ts)
  noticed boolean not null default false,
  started_at timestamptz not null default now(),
  answered_at timestamptz,
  ended_at timestamptz
);
create index call_sessions_open_idx on auth.call_sessions (started_at) where state <> 'ended';
grant select, insert, update, delete on auth.call_sessions to pc_api;

-- ---- calls ------------------------------------------------------------------------

select meta.create_property(
  p_object => 'calls', p_api_name => 'call_outcome', p_label => 'Outcome', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[
    {"api_value": "in_progress", "label": "In progress"},
    {"api_value": "answered", "label": "Answered"},
    {"api_value": "missed", "label": "Missed"},
    {"api_value": "voicemail", "label": "Voicemail"},
    {"api_value": "no_answer", "label": "No answer"},
    {"api_value": "busy", "label": "Busy"},
    {"api_value": "failed", "label": "Failed"}]',
  p_description => 'What became of a phone call made or taken in the CRM. Empty for calls logged by hand and for meetings.', p_is_native => true);
select meta.create_property(
  p_object => 'calls', p_api_name => 'from_number', p_label => 'From', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'The phone number the call came from.', p_is_native => true);
select meta.create_property(
  p_object => 'calls', p_api_name => 'to_number', p_label => 'To', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'The phone number that was called.', p_is_native => true);
select meta.create_property(
  p_object => 'calls', p_api_name => 'twilio_sid', p_label => 'Twilio call ID', p_type => 'text',
  p_options => '{"single_line": true, "unique": true}', p_description => 'The ID Twilio gave the call.', p_is_native => true);
select meta.create_property(
  p_object => 'calls', p_api_name => 'recording_sid', p_label => 'Twilio recording ID', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'The recording or voicemail of the call, kept at Twilio.', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0030' and api_name in ('call_outcome', 'from_number', 'to_number', 'twilio_sid', 'recording_sid');
select meta._log_change('update_property', 'pc_0030', null,
  '{"read_only": ["call_outcome", "from_number", "to_number", "twilio_sid", "recording_sid"]}');
update meta.pc_0002 set options = options || '{"color_display": "pill"}' where object_type_id = 'pc_0030' and api_name = 'call_outcome';
select meta._log_change('update_property', 'pc_0030', null, '{"color_display": {"call_outcome": "pill"}}');
select meta.set_option_details('calls', 'call_outcome', 'in_progress', '{"color": "#2563eb"}');
select meta.set_option_details('calls', 'call_outcome', 'answered', '{"color": "#16a34a"}');
select meta.set_option_details('calls', 'call_outcome', 'missed', '{"color": "#dc2626"}');
select meta.set_option_details('calls', 'call_outcome', 'voicemail', '{"color": "#7c3aed"}');
select meta.set_option_details('calls', 'call_outcome', 'no_answer', '{"color": "#6b7280"}');
select meta.set_option_details('calls', 'call_outcome', 'busy', '{"color": "#6b7280"}');
select meta.set_option_details('calls', 'call_outcome', 'failed', '{"color": "#dc2626"}');

create index pc_0030_from_number_idx on crm.pc_0030 (from_number) where from_number is not null;
create index pc_0030_to_number_idx on crm.pc_0030 (to_number) where to_number is not null;

-- ---- notification emails: missed calls and voicemails ---------------------------------

alter table auth.notification_emails drop constraint notification_emails_kind_check;
alter table auth.notification_emails add constraint notification_emails_kind_check
  check (kind in ('mention', 'task_assigned', 'invite', 'api', 'test', 'sign_in_as', 'signing', 'call'));
