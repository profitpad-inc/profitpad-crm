-- Reminders for documents waiting to be signed (api/src/signing-reminders.ts,
-- docs/signing.md). A signing flow's settings gain "reminders": when they go
-- out, by email, by text or both, and their wording.

select set_config('crm.actor', 'system:migration', true);

select meta.create_property(
  p_object => 'signing_requests', p_api_name => 'changes_requested_at', p_label => 'Changes requested at', p_type => 'datetime',
  p_description => 'When staff last asked the customer to change their answers. Reminders count from here.', p_is_native => true);
update meta.pc_0002 set read_only = true where object_type_id = 'pc_0067' and api_name = 'changes_requested_at';
select meta._log_change('update_property', 'pc_0067', null, '{"read_only": ["changes_requested_at"]}');

-- One row per reminder and channel, written before anything is sent, so a
-- crash or a second API process cannot remind someone twice.
create table auth.signing_reminders (
  id bigserial primary key,
  request_id text not null check (request_id ~ '^[0-9a-f]{10}$'),
  -- the signer (crm.pc_0068)
  signer_id text not null check (signer_id ~ '^[0-9a-f]{10}$'),
  -- when it became their turn: a signer whose turn comes again is reminded again
  turn_started_at timestamptz not null,
  -- after:<days>, before:<days before the link expires>, or manual (Remind on the request page)
  slot text not null check (slot ~ '^(manual|(after|before):[0-9]{1,3})$'),
  channel text not null check (channel in ('email', 'text')),
  status text not null default 'sending' check (status in ('sending', 'sent', 'skipped', 'failed')),
  reason text check (char_length(reason) <= 500),
  -- the emails or sms_messages record
  message_id text check (message_id ~ '^[0-9a-f]{10}$'),
  -- who pressed Remind; empty for automatic ones
  sent_by text check (sent_by ~ '^[0-9a-f]{10}$'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create unique index signing_reminders_once_idx on auth.signing_reminders (signer_id, turn_started_at, slot, channel) where slot <> 'manual';
create index signing_reminders_request_idx on auth.signing_reminders (request_id);
create index signing_reminders_signer_idx on auth.signing_reminders (signer_id, channel, created_at);
grant select, insert, update on auth.signing_reminders to pc_api;
grant usage on sequence auth.signing_reminders_id_seq to pc_api;

-- They go with a request that is deleted (its row stays, marked deleted).
create function meta.tg_signing_reminders_forget() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  delete from auth.signing_reminders where request_id = new.pc_0067_id;
  return null;
end $$;
revoke all on function meta.tg_signing_reminders_forget() from public;
create trigger signing_reminders_forget after update of record_status on crm.pc_0067
  for each row when (new.record_status = 'deleted') execute function meta.tg_signing_reminders_forget();
