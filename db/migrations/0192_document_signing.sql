-- Document signing (docs/signing.md, api/src/signing.ts): any document made
-- from a document template can be sent for signature, optionally after the
-- customer fills in a form, with an optional review of the answers and any
-- number of signers in order (people outside through their own link, CRM
-- users inside the CRM). The signed PDF is frozen as a file, hashed, and
-- associated with the contact, company and deal the flow names.
--
--   crm.pc_0066 signing_flows       reusable recipes: form, template, review,
--                                   signer roles, prefill and mappings (config,
--                                   JSON written only by the signing API)
--   crm.pc_0067 signing_requests    one per send: answers, the template as it
--                                   was when the document was fixed, status,
--                                   the final file and its SHA-256
--   crm.pc_0068 signing_recipients  one per signer per request: their link
--                                   key, signature and evidence
--   document_templates.object       gains signing_requests
--   notification email kind         'signing' (review and countersign asks,
--                                   completed notices to the sender)
--
-- Everything the signing API keeps is read-only here, so the generic record
-- pages and the API cannot change it. Completed requests are frozen by a
-- trigger, and only a Super Admin can archive one.

-- ---- signing flows ------------------------------------------------------------

select meta._create_object_table('pc_0066', 'signing_flows', 'Signing flow', 'Signing flows', 'native',
  'Reusable recipes for sending a document for signature, with an optional form and review first (Settings > Signing flows)');
select meta.set_object_aliases('signing_flows', array['signature flows', 'e-signature flows', 'esign flows', 'signing templates']);
select meta.set_object_icon('signing_flows', 'signature');

select meta.create_property(
  p_object => 'signing_flows', p_api_name => 'description', p_label => 'Description', p_type => 'text',
  p_description => 'For the team only.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_flows', p_api_name => 'state', p_label => 'State', p_type => 'dropdown',
  p_options => '{"single_value": true, "default_value": "on"}',
  p_dropdown_options => '[{"api_value": "on", "label": "On"}, {"api_value": "off", "label": "Off"}]',
  p_description => 'Off: it cannot be used for new requests. Requests already sent carry on.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_flows', p_api_name => 'config', p_label => 'Settings', p_type => 'text',
  p_options => '{"display": "code"}',
  p_description => 'Form, document template, review, signer roles, prefill fields, mappings and where the signed PDF is saved (JSON). Change it in Settings > Signing flows.',
  p_is_native => true);

update meta.pc_0002 set read_only = true where object_type_id = 'pc_0066' and api_name in ('config');
select meta._log_change('update_property', 'pc_0066', null, '{"read_only": ["config"]}');
update meta.pc_0002 set options = options || '{"color_display": "pill"}' where object_type_id = 'pc_0066' and api_name = 'state';
select meta._log_change('update_property', 'pc_0066', null, '{"color_display": {"state": "pill"}}');
select meta.set_option_details('signing_flows', 'state', 'on', '{"color": "#16a34a"}');
select meta.set_option_details('signing_flows', 'state', 'off', '{"color": "#6b7280"}');

-- ---- signing requests -----------------------------------------------------------

select meta._create_object_table('pc_0067', 'signing_requests', 'Signing request', 'Signing requests', 'native',
  'A document sent for signature, with the form answers, every signer and the signed PDF');
select meta.set_object_aliases('signing_requests', array['signature requests', 'e-signatures', 'esignatures', 'envelopes', 'signed documents']);
select meta.set_object_icon('signing_requests', 'signature');

select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'owner', p_label => 'Owner', p_type => 'dropdown',
  p_options => '{"single_value": true, "auto_append_users": true}',
  p_description => 'Who sent it. They review the answers and get the notices.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'status', p_label => 'Status', p_type => 'dropdown',
  p_options => '{"single_value": true, "default_value": "awaiting_form"}',
  p_dropdown_options => '[
    {"api_value": "awaiting_form", "label": "Waiting for the form"},
    {"api_value": "awaiting_review", "label": "Waiting for review"},
    {"api_value": "changes_requested", "label": "Changes requested"},
    {"api_value": "awaiting_signatures", "label": "Waiting for signatures"},
    {"api_value": "completed", "label": "Completed"},
    {"api_value": "declined", "label": "Declined"},
    {"api_value": "voided", "label": "Voided"},
    {"api_value": "expired", "label": "Expired"}]',
  p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'flow_id', p_label => 'Signing flow ID', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'flow_config', p_label => 'Flow settings', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'The flow''s settings as they were when it was sent (JSON).', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'prefill', p_label => 'Filled in by staff', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'Answers filled in before sending, and which are locked (JSON).', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'answers', p_label => 'Answers', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'The form answers (JSON).', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'review_note', p_label => 'Review note', p_type => 'text',
  p_description => 'What the reviewer asked to change.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'template_id', p_label => 'Document template ID', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'template_source', p_label => 'Document as fixed', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'The template code copied when the document was fixed, so later template edits never change it.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'template_queries', p_label => 'Document queries as fixed', p_type => 'text',
  p_options => '{"display": "code"}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'template_page', p_label => 'Page settings as fixed', p_type => 'text',
  p_options => '{"display": "code"}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'sent_at', p_label => 'Sent at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'submitted_at', p_label => 'Form submitted at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'approved_at', p_label => 'Approved at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'approved_by', p_label => 'Approved by', p_type => 'dropdown',
  p_options => '{"single_value": true, "auto_append_users": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'fixed_at', p_label => 'Document fixed at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'completed_at', p_label => 'Completed at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'expires_at', p_label => 'Link expires at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'final_file_id', p_label => 'Signed PDF file ID', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'final_sha256', p_label => 'Signed PDF SHA-256', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'Fingerprint of the signed PDF, to show it has not been changed.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'decline_reason', p_label => 'Decline reason', p_type => 'text', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'ended_by', p_label => 'Declined or voided by', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'ended_at', p_label => 'Declined or voided at', p_type => 'datetime', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0067' and api_name in (
  'status', 'flow_id', 'flow_config', 'prefill', 'answers', 'review_note', 'template_id', 'template_source',
  'template_queries', 'template_page', 'sent_at', 'submitted_at', 'approved_at', 'approved_by', 'fixed_at',
  'completed_at', 'expires_at', 'final_file_id', 'final_sha256', 'decline_reason', 'ended_by', 'ended_at');
select meta._log_change('update_property', 'pc_0067', null,
  '{"read_only": ["status", "flow_id", "flow_config", "prefill", "answers", "review_note", "template_id", "template_source", "template_queries", "template_page", "sent_at", "submitted_at", "approved_at", "approved_by", "fixed_at", "completed_at", "expires_at", "final_file_id", "final_sha256", "decline_reason", "ended_by", "ended_at"]}');

update meta.pc_0002 set options = options || '{"color_display": "pill"}' where object_type_id = 'pc_0067' and api_name = 'status';
select meta._log_change('update_property', 'pc_0067', null, '{"color_display": {"status": "pill"}}');
select meta.set_option_details('signing_requests', 'status', 'awaiting_form', '{"color": "#2563eb"}');
select meta.set_option_details('signing_requests', 'status', 'awaiting_review', '{"color": "#d97706"}');
select meta.set_option_details('signing_requests', 'status', 'changes_requested', '{"color": "#d97706"}');
select meta.set_option_details('signing_requests', 'status', 'awaiting_signatures', '{"color": "#2563eb"}');
select meta.set_option_details('signing_requests', 'status', 'completed', '{"color": "#16a34a"}');
select meta.set_option_details('signing_requests', 'status', 'declined', '{"color": "#dc2626"}');
select meta.set_option_details('signing_requests', 'status', 'voided', '{"color": "#6b7280"}');
select meta.set_option_details('signing_requests', 'status', 'expired', '{"color": "#6b7280"}');

-- ---- signing recipients -----------------------------------------------------------

select meta._create_object_table('pc_0068', 'signing_recipients', 'Signer', 'Signers', 'native',
  'One signer of a signing request: who they are, their link, their signature and the evidence kept when they signed');
select meta.set_object_icon('signing_recipients', 'pen');

select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'request_id', p_label => 'Signing request ID', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'role', p_label => 'Role key', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'role_label', p_label => 'Role', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'kind', p_label => 'Kind', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "external", "label": "Outside signer (link)"}, {"api_value": "internal", "label": "CRM user"}]',
  p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signing_order', p_label => 'Order', p_type => 'number',
  p_options => '{"decimals": 0}', p_description => 'Signers with the same number sign at the same time; higher numbers wait.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'fills_form', p_label => 'Fills in the form', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "true", "label": "Yes"}, {"api_value": "false", "label": "No"}]', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'contact_id', p_label => 'Contact ID', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'user_id', p_label => 'User', p_type => 'dropdown',
  p_options => '{"single_value": true, "auto_append_users": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signer_email', p_label => 'Email', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'status', p_label => 'Status', p_type => 'dropdown',
  p_options => '{"single_value": true, "default_value": "waiting"}',
  p_dropdown_options => '[
    {"api_value": "waiting", "label": "Waiting for others"},
    {"api_value": "ready", "label": "Ready to sign"},
    {"api_value": "signed", "label": "Signed"},
    {"api_value": "declined", "label": "Declined"}]',
  p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'public_key', p_label => 'Link key', p_type => 'text',
  p_options => '{"single_line": true, "unique": true, "regex": "^[A-Za-z0-9_-]{22,64}$"}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signing_fields', p_label => 'Signing fields', p_type => 'text',
  p_options => '{"display": "code"}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signed_fields', p_label => 'Signing field answers', p_type => 'text',
  p_options => '{"display": "code"}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signature', p_label => 'Signature', p_type => 'text', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signed_name', p_label => 'Signed as', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'viewed_at', p_label => 'First viewed at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signed_at', p_label => 'Signed at', p_type => 'datetime', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'signer_ip', p_label => 'IP address', p_type => 'text',
  p_options => '{"single_line": true}', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'user_agent', p_label => 'Browser', p_type => 'text', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'consent_text', p_label => 'Consent accepted', p_type => 'text', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'document_sha256', p_label => 'Document seen (SHA-256)', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'Fingerprint of the document exactly as this signer saw it when signing.', p_is_native => true);
select meta.create_property(
  p_object => 'signing_recipients', p_api_name => 'decline_reason', p_label => 'Decline reason', p_type => 'text', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0068' and api_name in (
  'request_id', 'role', 'role_label', 'kind', 'signing_order', 'fills_form', 'contact_id', 'user_id', 'signer_email',
  'status', 'public_key', 'signing_fields', 'signed_fields', 'signature', 'signed_name', 'viewed_at', 'signed_at',
  'signer_ip', 'user_agent', 'consent_text', 'document_sha256', 'decline_reason');
select meta._log_change('update_property', 'pc_0068', null,
  '{"read_only": ["request_id", "role", "role_label", "kind", "signing_order", "fills_form", "contact_id", "user_id", "signer_email", "status", "public_key", "signing_fields", "signed_fields", "signature", "signed_name", "viewed_at", "signed_at", "signer_ip", "user_agent", "consent_text", "document_sha256", "decline_reason"]}');
update meta.pc_0002 set options = options || '{"color_display": "pill"}' where object_type_id = 'pc_0068' and api_name = 'status';
select meta._log_change('update_property', 'pc_0068', null, '{"color_display": {"status": "pill"}}');
select meta.set_option_details('signing_recipients', 'status', 'waiting', '{"color": "#6b7280"}');
select meta.set_option_details('signing_recipients', 'status', 'ready', '{"color": "#2563eb"}');
select meta.set_option_details('signing_recipients', 'status', 'signed', '{"color": "#16a34a"}');
select meta.set_option_details('signing_recipients', 'status', 'declined', '{"color": "#dc2626"}');

-- descriptions for the properties created above without one (test 034)
with d (code, api_name, description) as (values
  ('pc_0067', 'status', 'Where the request is: waiting for the form, for review, for signatures, or finished (completed, declined, voided, expired).'),
  ('pc_0067', 'flow_id', 'The signing flow it was sent with.'),
  ('pc_0067', 'template_id', 'The document template the document was made from.'),
  ('pc_0067', 'template_queries', 'The template''s data sources copied when the document was fixed (JSON).'),
  ('pc_0067', 'template_page', 'Page size, orientation and margins copied when the document was fixed (JSON).'),
  ('pc_0067', 'sent_at', 'When it was sent.'),
  ('pc_0067', 'submitted_at', 'When the form was last submitted.'),
  ('pc_0067', 'approved_at', 'When the answers were approved.'),
  ('pc_0067', 'approved_by', 'Who approved the answers.'),
  ('pc_0067', 'fixed_at', 'When the document was fixed for signing. It does not change after this.'),
  ('pc_0067', 'completed_at', 'When the last signer signed and the signed PDF was saved.'),
  ('pc_0067', 'expires_at', 'After this the links stop working and the request is marked expired.'),
  ('pc_0067', 'final_file_id', 'The signed PDF, saved as a file on the records the flow names.'),
  ('pc_0067', 'decline_reason', 'Why it was declined, in the words of whoever declined it.'),
  ('pc_0067', 'ended_by', 'The signer or user who declined or voided it.'),
  ('pc_0067', 'ended_at', 'When it was declined or voided.'),
  ('pc_0068', 'request_id', 'The signing request this signer belongs to.'),
  ('pc_0068', 'role', 'The signer role''s key in the flow, as used in the document template (signers.<key>).'),
  ('pc_0068', 'role_label', 'The signer role''s name, like Customer or Guarantor.'),
  ('pc_0068', 'kind', 'Outside signers sign through their own link; CRM users sign inside the CRM.'),
  ('pc_0068', 'fills_form', 'Yes: this signer fills in the form before anyone signs.'),
  ('pc_0068', 'contact_id', 'The contact signing, for outside signers.'),
  ('pc_0068', 'user_id', 'The CRM user signing, for CRM user signers.'),
  ('pc_0068', 'signer_email', 'The signer''s email address when the request was sent.'),
  ('pc_0068', 'status', 'Waiting for earlier signers, ready to sign, signed or declined.'),
  ('pc_0068', 'public_key', 'The secret part of this signer''s link. Making a new link replaces it.'),
  ('pc_0068', 'signing_fields', 'Fields this signer fills in when signing (JSON).'),
  ('pc_0068', 'signed_fields', 'What this signer filled in when signing (JSON).'),
  ('pc_0068', 'signature', 'The drawn signature (PNG).'),
  ('pc_0068', 'signed_name', 'The name the signer typed when signing.'),
  ('pc_0068', 'viewed_at', 'When the signer first opened their link.'),
  ('pc_0068', 'signed_at', 'When they signed.'),
  ('pc_0068', 'signer_ip', 'The IP address they signed from.'),
  ('pc_0068', 'user_agent', 'The browser they signed with.'),
  ('pc_0068', 'consent_text', 'The consent to sign electronically they accepted, word for word.'),
  ('pc_0068', 'decline_reason', 'Why they declined, in their words.'))
update meta.pc_0002 p set description = d.description
from d where p.object_type_id = d.code and p.api_name = d.api_name and coalesce(p.description, '') = '';
select meta._log_change('update_property', 'pc_0067', null, '{"description": "set for signing request properties"}');
select meta._log_change('update_property', 'pc_0068', null, '{"description": "set for signer properties"}');

create index on crm.pc_0068 (request_id);
create index on crm.pc_0067 (flow_id);

-- ---- document templates can draw signing requests ----------------------------------

select meta.add_option('document_templates', 'object', 'signing_requests', 'Signing requests');

-- ---- freezing completed requests -----------------------------------------------------

-- A completed request keeps its answers, document, file and fingerprint; a
-- signer who signed keeps their signature and evidence.
create or replace function meta.tg_signing_request_lock() returns trigger
language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp' as $$
begin
  if old.record_status in ('deleted', 'merged') or new.record_status = 'deleted' then
    return new;
  end if;
  if old.status[1] = 'completed' and (
       new.status is distinct from old.status or new.answers is distinct from old.answers
       or new.template_source is distinct from old.template_source or new.template_queries is distinct from old.template_queries
       or new.template_page is distinct from old.template_page or new.final_file_id is distinct from old.final_file_id
       or new.final_sha256 is distinct from old.final_sha256 or new.completed_at is distinct from old.completed_at) then
    perform meta._fail(format('signing request %s is completed and cannot be changed', old.pc_0067_id), '55006');
  end if;
  -- the document is fixed once: its code never changes after that
  if old.template_source is not null and (new.template_source is distinct from old.template_source
       or new.template_queries is distinct from old.template_queries or new.template_page is distinct from old.template_page) then
    perform meta._fail(format('signing request %s: the document was already fixed and cannot be changed', old.pc_0067_id), '55006');
  end if;
  if old.record_status = 'active' and new.record_status = 'archived' and old.status[1] = 'completed'
     and current_setting('crm.super_admin', true) is distinct from 'on' then
    perform meta._fail(format('signing request %s is completed: only a Super Admin can archive it', old.pc_0067_id), '42501');
  end if;
  return new;
end $$;
create trigger signing_request_lock before update on crm.pc_0067 for each row execute function meta.tg_signing_request_lock();

create or replace function meta.tg_signing_recipient_lock() returns trigger
language plpgsql security definer set search_path to 'pg_catalog', 'public', 'pg_temp' as $$
begin
  if old.record_status in ('deleted', 'merged') or new.record_status = 'deleted' then
    return new;
  end if;
  if old.status[1] = 'signed' and (
       new.status is distinct from old.status or new.signature is distinct from old.signature
       or new.signed_fields is distinct from old.signed_fields or new.signed_name is distinct from old.signed_name
       or new.signed_at is distinct from old.signed_at or new.signer_ip is distinct from old.signer_ip
       or new.user_agent is distinct from old.user_agent or new.consent_text is distinct from old.consent_text
       or new.document_sha256 is distinct from old.document_sha256) then
    perform meta._fail(format('signer %s has signed: their signature and evidence cannot be changed', old.pc_0068_id), '55006');
  end if;
  if old.record_status = 'active' and new.record_status = 'archived' and old.status[1] = 'signed'
     and current_setting('crm.super_admin', true) is distinct from 'on' then
    perform meta._fail(format('signer %s has signed: only a Super Admin can archive them', old.pc_0068_id), '42501');
  end if;
  return new;
end $$;
create trigger signing_recipient_lock before update on crm.pc_0068 for each row execute function meta.tg_signing_recipient_lock();

-- ---- roles --------------------------------------------------------------------------------

-- Roles get the same reach on signing requests as on quotes (both are
-- documents sent to customers), may read the signers of requests they can
-- read, and may read signing flows (to pick one when sending). Changing flows
-- stays with admins (Settings > Roles can widen any of this).
insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_create, can_edit, can_delete, can_read_all, can_edit_all, can_delete_all)
select role_id, 'pc_0067', can_read, can_create, can_edit, can_delete, can_read_all, can_edit_all, can_delete_all
from auth.role_object_permissions where object_type_id = 'pc_0022'
on conflict do nothing;
insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_read_all)
select role_id, 'pc_0068', can_read, can_read_all from auth.role_object_permissions where object_type_id = 'pc_0022'
on conflict do nothing;
insert into auth.role_object_permissions (role_id, object_type_id, can_read, can_read_all)
select role_id, 'pc_0066', can_read, can_read from auth.role_object_permissions where object_type_id = 'pc_0022'
on conflict do nothing;

-- ---- notification emails ----------------------------------------------------------------

alter table auth.notification_emails drop constraint notification_emails_kind_check;
alter table auth.notification_emails add constraint notification_emails_kind_check
  check (kind in ('mention', 'task_assigned', 'invite', 'api', 'test', 'sign_in_as', 'signing'));

-- ---- associations ---------------------------------------------------------------------

-- Same as 0179, plus: signing flows and signers link to nothing (requests and
-- flows are found by flow_id and request_id), and signing requests link only
-- to contacts, companies, deals and files (the signed PDF).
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
