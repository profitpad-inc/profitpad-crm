-- Text messages through Twilio (api/src/sms/*, Settings > Text messages,
-- docs/sms.md): one-to-one texts with a contact, and transactional texts sent
-- by automations. US and Canada numbers only; no marketing texts.
--
--   crm.pc_0069 sms_messages   one per text sent or received, associated with
--                              its contact (none when no contact has the number)
--   contacts                   gain sms_opt_out and sms_opt_out_at
--   auth.twilio_account        the Twilio account and its sealed token, on its
--                              own so calling can use the same account later
--   auth.sms_settings          texting on or off, and the number it uses
--   auth.vendor_agreements     gains twilio (Strict mode)
--
-- What was said and what Twilio reported is read-only here, so only the
-- texting API writes it.

-- ---- settings ------------------------------------------------------------------

-- One row. The auth token is sealed with secret-box.ts and never sent back to
-- the UI whole (only its last four characters). It also checks the signature
-- on Twilio's calls.
create table auth.twilio_account (
  id boolean primary key default true check (id),
  account_sid text check (account_sid ~ '^AC[0-9a-f]{32}$'),
  auth_token bytea,
  token_hint text check (char_length(token_hint) <= 8),
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into auth.twilio_account (id) values (true);
grant select, insert, update on auth.twilio_account to pc_api;

create table auth.sms_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default false,
  -- E.164
  from_number text check (from_number ~ '^\+1[0-9]{10}$'),
  -- when set, texts go out through this Messaging Service
  messaging_service_sid text check (messaging_service_sid ~ '^MG[0-9a-f]{32}$'),
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into auth.sms_settings (id) values (true);
grant select, insert, update on auth.sms_settings to pc_api;

alter table auth.vendor_agreements drop constraint vendor_agreements_vendor_check;
alter table auth.vendor_agreements add constraint vendor_agreements_vendor_check
  check (vendor in ('postmark', 'google_workspace', 'microsoft_365', 'zoom', 'anthropic', 'google_maps', 'stripe', 'twilio'));

-- ---- text messages ---------------------------------------------------------------

select meta._create_object_table('pc_0069', 'sms_messages', 'Text message', 'Text messages', 'native',
  'Text messages (SMS) sent to and received from contacts through Twilio');
select meta.set_object_aliases('sms_messages', array['sms', 'texts', 'text messages']);
select meta.set_object_icon('sms_messages', 'message-circle');

select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'body', p_label => 'Message', p_type => 'text',
  p_description => 'What the text says.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'direction', p_label => 'Direction', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "inbound", "label": "Inbound"}, {"api_value": "outbound", "label": "Outbound"}]',
  p_description => 'Inbound: the contact sent it. Outbound: the CRM sent it.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'status', p_label => 'Status', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[
    {"api_value": "queued", "label": "Queued"},
    {"api_value": "sent", "label": "Sent"},
    {"api_value": "delivered", "label": "Delivered"},
    {"api_value": "failed", "label": "Failed"},
    {"api_value": "received", "label": "Received"}]',
  p_description => 'Where the text is: queued, sent, delivered or failed, as Twilio reports it, or received.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'from_number', p_label => 'From', p_type => 'text',
  p_options => '{"single_line": true}',
  p_description => 'The phone number it came from.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'to_number', p_label => 'To', p_type => 'text',
  p_options => '{"single_line": true}',
  p_description => 'The phone number it went to.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'sent_at', p_label => 'Sent at', p_type => 'datetime',
  p_description => 'When it was sent, or received for an inbound text.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'delivered_at', p_label => 'Delivered at', p_type => 'datetime',
  p_description => 'When the carrier reported it delivered.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'owner', p_label => 'Owner', p_type => 'dropdown',
  p_options => '{"single_value": true, "auto_append_users": true}',
  p_description => 'Who sent it, or for an inbound text the owner of the contact. Empty when a contact has no owner, and for texts an automation sent for nobody in particular.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'twilio_sid', p_label => 'Twilio message ID', p_type => 'text',
  p_options => '{"single_line": true, "unique": true}',
  p_description => 'The ID Twilio gave the text.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'error', p_label => 'Error', p_type => 'text',
  p_description => 'Why it could not be sent or delivered.', p_is_native => true);
select meta.create_property(
  p_object => 'sms_messages', p_api_name => 'media', p_label => 'Attachments', p_type => 'text',
  p_options => '{"display": "code"}',
  p_description => 'Pictures and files that came with an inbound text: their addresses at Twilio and their types (JSON).', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0069' and api_name in ('body', 'direction', 'status', 'from_number', 'to_number', 'sent_at', 'delivered_at', 'twilio_sid', 'error', 'media');
select meta._log_change('update_property', 'pc_0069', null,
  '{"read_only": ["body", "direction", "status", "from_number", "to_number", "sent_at", "delivered_at", "twilio_sid", "error", "media"]}');
update meta.pc_0002 set options = options || '{"color_display": "pill"}' where object_type_id = 'pc_0069' and api_name = 'status';
select meta._log_change('update_property', 'pc_0069', null, '{"color_display": {"status": "pill"}}');
select meta.set_option_details('sms_messages', 'status', 'queued', '{"color": "#6b7280"}');
select meta.set_option_details('sms_messages', 'status', 'sent', '{"color": "#2563eb"}');
select meta.set_option_details('sms_messages', 'status', 'delivered', '{"color": "#16a34a"}');
select meta.set_option_details('sms_messages', 'status', 'failed', '{"color": "#dc2626"}');
select meta.set_option_details('sms_messages', 'status', 'received', '{"color": "#2563eb"}');

create index pc_0069_to_number_idx on crm.pc_0069 (to_number);
create index pc_0069_from_number_idx on crm.pc_0069 (from_number);

-- ---- contacts: permission to text --------------------------------------------------

select meta.create_property(
  p_object => 'contacts', p_api_name => 'sms_opt_out', p_label => 'Opted out of text messages', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]',
  p_description => 'Yes: the CRM does not text this contact. Set when they reply STOP, or by hand.', p_is_native => true);
select meta.create_property(
  p_object => 'contacts', p_api_name => 'sms_opt_out_at', p_label => 'Opted out of texts at', p_type => 'datetime',
  p_description => 'When the contact replied STOP.', p_is_native => true);

update meta.pc_0002 set read_only = true where object_type_id = 'pc_0010' and api_name = 'sms_opt_out_at';
select meta._log_change('update_property', 'pc_0010', null, '{"read_only": ["sms_opt_out_at"]}');

-- ---- roles -------------------------------------------------------------------------

-- Roles get the same reach on text messages as on emails.
insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_create, can_edit, can_delete, can_read_all, can_edit_all, can_delete_all)
select role_id, 'pc_0069', can_read, can_create, can_edit, can_delete, can_read_all, can_edit_all, can_delete_all
from auth.role_object_permissions where object_type_id = 'pc_0031'
on conflict do nothing;

-- ---- associations -------------------------------------------------------------------

-- Same as 0192, plus: text messages are associated only with contacts.
create or replace function meta.association_allowed(p_a text, p_b text) returns boolean
language sql immutable as $$
  select case
    when 'pc_0034' in (p_a, p_b) then least(p_a, p_b) <> greatest(p_a, p_b)
      and (case when p_a = 'pc_0034' then p_b else p_a end) in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0061', 'pc_0063')
    when least(p_a, p_b) = 'pc_0022' and greatest(p_a, p_b) = 'pc_0053' then false
    when 'pc_0000' in (p_a, p_b) then least(p_a, p_b) = 'pc_0000' and greatest(p_a, p_b) = 'pc_0006'
    when 'pc_0064' in (p_a, p_b) then least(p_a, p_b) = 'pc_0058' and greatest(p_a, p_b) = 'pc_0064'
    when 'pc_0066' in (p_a, p_b) then false
    when 'pc_0068' in (p_a, p_b) then false
    when 'pc_0069' in (p_a, p_b) then least(p_a, p_b) = 'pc_0010' and greatest(p_a, p_b) = 'pc_0069'
    when p_a = 'pc_0067' then p_b in ('pc_0010', 'pc_0011', 'pc_0012', 'pc_0050', 'pc_0030', 'pc_0031', 'pc_0032', 'pc_0033')
    when p_b = 'pc_0067' then p_a in ('pc_0010', 'pc_0011', 'pc_0012', 'pc_0050', 'pc_0030', 'pc_0031', 'pc_0032', 'pc_0033')
    when p_a = 'pc_0051' then p_b = 'pc_0058'
    when p_b = 'pc_0051' then p_a = 'pc_0058'
    when p_a = 'pc_0058' then p_b = 'pc_0031'
    when p_b = 'pc_0058' then p_a = 'pc_0031'
    when 'pc_0055' in (p_a, p_b) then false
    when 'pc_0059' in (p_a, p_b) then false
    when 'pc_0065' in (p_a, p_b) then false
    when p_a = 'pc_0056' then p_b in ('pc_0010', 'pc_0011', 'pc_0060', 'pc_0061')
    when p_b = 'pc_0056' then p_a in ('pc_0010', 'pc_0011', 'pc_0060', 'pc_0061')
    when p_a = 'pc_0057' then p_b = 'pc_0022'
    when p_b = 'pc_0057' then p_a = 'pc_0022'
    when p_a = 'pc_0020' then p_b = 'pc_0021' or meta.is_line_parent(p_b)
    when p_b = 'pc_0020' then p_a = 'pc_0021' or meta.is_line_parent(p_a)
    when p_a in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033') then p_b not in (
      'pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0020', 'pc_0052', 'pc_0060', 'pc_0061',
      'pc_0062', 'pc_0063', 'pc_0025', 'pc_0022', 'pc_0024', 'pc_0023')
    when p_b in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033') then p_a not in (
      'pc_0020', 'pc_0052', 'pc_0060', 'pc_0061', 'pc_0062', 'pc_0063', 'pc_0025', 'pc_0022', 'pc_0024', 'pc_0023')
    else true
  end
$$;

-- ---- erasing a contact ---------------------------------------------------------------

-- Same as 0182, plus: the contact's text messages are wiped with them.
create or replace function meta.erase_contact_plan(p_id text)
  returns table (object_type_id text, record_id text, action text)
  language plpgsql stable security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_status text;
  v_people text[];
  -- calls, emails, notes, tasks, form submissions, card scans, marketing
  -- event participations, object event occurrences, text messages
  v_personal text[] := array['pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0056', 'pc_0061', 'pc_0063', 'pc_0069'];
begin
  select c.record_status into v_status from crm.pc_0010 c where c.pc_0010_id = p_id;
  if v_status is null or v_status = 'deleted' then
    perform meta._fail(format('contact %s does not exist', p_id), 'P0002');
  end if;
  if v_status = 'merged' then
    perform meta._fail(format('contact %s was merged into another contact: erase that one', p_id));
  end if;
  v_people := array[p_id] || coalesce((select array_agg(c.pc_0010_id) from crm.pc_0010 c
    where c.merged_into_id = p_id and c.record_status = 'merged'), '{}');

  return query
  with direct as (
    select distinct a.other_object_type_id as ot, a.other_record_id as rid
    from crm.associations_both a
    where a.object_type_id = 'pc_0010' and a.record_id = any (v_people)
  ),
  personal as (
    select d.ot, d.rid, exists (
      select 1 from crm.associations_both b
      join crm.pc_0010 c on c.pc_0010_id = b.other_record_id
      where b.object_type_id = d.ot and b.record_id = d.rid and b.other_object_type_id = 'pc_0010'
        and not b.other_record_id = any (v_people) and c.record_status in ('active', 'archived')
    ) as shared
    from direct d where d.ot = any (v_personal)
  ),
  -- the people and their personal records nobody else is on
  core as (
    select 'pc_0010'::text as ot, unnest(v_people) as rid
    union
    select p.ot, p.rid from personal p where not p.shared
  ),
  comments as (
    select distinct b.other_record_id as rid
    from crm.associations_both b
    where (b.object_type_id, b.record_id) in (select ot, rid from core)
      and b.other_object_type_id = 'pc_0034'
  ),
  file_candidates as (
    select b.other_record_id as rid
    from crm.associations_both b
    where (b.object_type_id, b.record_id) in (select ot, rid from core) and b.other_object_type_id = 'pc_0050'
    union
    select unnest(c.business_card) from crm.pc_0010 c where c.pc_0010_id = any (v_people) and c.business_card is not null
    union
    select unnest(s.card_image) from crm.pc_0056 s
    where s.pc_0056_id in (select rid from core where ot = 'pc_0056') and s.card_image is not null
  ),
  files as (
    select f.rid, (
      exists (
        select 1 from crm.associations_both b
        where b.object_type_id = 'pc_0050' and b.record_id = f.rid
          and (b.other_object_type_id, b.other_record_id) not in (select ot, rid from core)
          and not (b.other_object_type_id = 'pc_0034' and b.other_record_id in (select rid from comments))
      )
      or exists (
        select 1 from auth.mailbox_sends m
        where f.rid = any (m.file_ids) and not m.email_id in (select rid from core where ot = 'pc_0031')
      )
    ) as shared
    from (select distinct rid from file_candidates) f
    join crm.pc_0050 x on x.pc_0050_id = f.rid and x.record_status <> 'deleted'
  ),
  plan as (
    select ot, rid, 'erase'::text as act from core
    union all select 'pc_0034', rid, 'erase' from comments
    union all select 'pc_0050', rid, case when shared then 'keep_shared' else 'erase' end from files
    union all select p.ot, p.rid, 'keep_shared' from personal p where p.shared
    union all
    select d.ot, d.rid, 'unassociate' from direct d
    where not d.ot = any (v_personal) and d.ot <> 'pc_0034'
      and not (d.ot = 'pc_0050' and d.rid in (select rid from files))
  )
  select distinct on (plan.ot, plan.rid) plan.ot, plan.rid, plan.act
  from plan
  order by plan.ot, plan.rid, case plan.act when 'erase' then 0 when 'keep_shared' then 1 else 2 end;
end $$;
