-- Texts written now and sent later from the SMS tab
-- (api/src/sms/scheduled.ts, docs/sms.md). One row per text. It becomes an
-- sms_messages record only when it is sent.

create table auth.scheduled_texts (
  id bigserial primary key,
  contact_id text not null check (contact_id ~ '^[0-9a-f]{10}$'),
  -- who scheduled it, or changed it last: it is sent as them, with the access they have then
  user_id text not null check (user_id ~ '^[0-9a-f]{10}$'),
  to_number text not null,
  body text not null check (char_length(body) <= 1600),
  -- [{"file_id", "content_type"}], as on the record
  media jsonb not null default '[]',
  send_at timestamptz not null,
  -- sending: handed to Twilio; never picked up again by itself, so nothing goes out twice
  status text not null default 'queued' check (status in ('queued', 'sending', 'sent', 'cancelled', 'failed')),
  reason text check (char_length(reason) <= 500),
  -- the sms_messages record
  message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index scheduled_texts_contact_idx on auth.scheduled_texts (contact_id);
create index scheduled_texts_due_idx on auth.scheduled_texts (send_at) where status in ('queued', 'sending');
grant select, insert, update on auth.scheduled_texts to pc_api;
grant usage on sequence auth.scheduled_texts_id_seq to pc_api;

-- They go with a contact that is deleted or erased (its row stays, marked
-- deleted), and move to the other contact when two are merged.
create function meta.tg_scheduled_texts_contact() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  if new.record_status = 'deleted' then
    delete from auth.scheduled_texts where contact_id = new.pc_0010_id;
  else
    update auth.scheduled_texts set contact_id = new.merged_into_id where contact_id = new.pc_0010_id;
  end if;
  return null;
end $$;
revoke all on function meta.tg_scheduled_texts_contact() from public;
create trigger scheduled_texts_contact after update of record_status on crm.pc_0010
  for each row when (new.record_status = 'deleted' or (new.record_status = 'merged' and new.merged_into_id is not null))
  execute function meta.tg_scheduled_texts_contact();
