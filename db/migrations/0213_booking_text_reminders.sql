-- Text reminders for booked meetings (api/src/calendar/booking-texts.ts),
-- beside the emails of 0137. The page's email_settings JSON gains
-- "text_reminders" (minutes before, empty or missing = none). They need a form
-- that requires the contact's phone number and agreeing to texts.

select set_config('crm.actor', 'system:migration', true);

select meta.update_property(p_object => 'booking_pages', p_api_name => 'email_settings',
  p_description => 'Reminders to the visitor, as JSON: confirm (confirmation, moved and cancelled emails), reminders (emails, minutes before), text_reminders (text messages, minutes before) and note (added to every email). Emails go out from the host''s mailbox. Text reminders need one of the page''s forms to require the contact''s phone number and agreeing to texts. Set in the booking page editor. Empty: confirmation on, one email an hour before, no texts.');

-- One row per text reminder.
create table auth.booking_texts (
  id bigserial primary key,
  call_id text not null check (call_id ~ '^[0-9a-f]{10}$'),
  contact_id text check (contact_id ~ '^[0-9a-f]{10}$'),
  minutes_before integer not null,
  -- the meeting start it was written for (a moved meeting gets new reminders)
  meeting_start timestamptz not null,
  send_at timestamptz not null,
  -- the number the visitor gave with this booking, when they agreed to texts
  to_number text,
  body text not null,
  owner_id text,
  -- sending: handed to Twilio; never picked up again, so nothing goes out twice
  status text not null check (status in ('queued', 'sending', 'sent', 'skipped', 'cancelled', 'failed')),
  reason text check (char_length(reason) <= 500),
  -- the sms_messages record
  message_id text,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index booking_texts_call_idx on auth.booking_texts (call_id);
create index booking_texts_contact_idx on auth.booking_texts (contact_id);
create index booking_texts_due_idx on auth.booking_texts (send_at) where status in ('queued', 'sending');
grant select, insert, update on auth.booking_texts to pc_api;
grant usage on sequence auth.booking_texts_id_seq to pc_api;

-- They hold the visitor's number, so they go with the meeting or the contact:
-- deleting a record (and erasing a contact) keeps its row, marked deleted.
create function meta.tg_booking_texts_forget() returns trigger
  language plpgsql security definer
  set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
begin
  if tg_table_name = 'pc_0030' then
    delete from auth.booking_texts where call_id = new.pc_0030_id;
  else
    delete from auth.booking_texts where contact_id = new.pc_0010_id;
  end if;
  return null;
end $$;
revoke all on function meta.tg_booking_texts_forget() from public;
create trigger booking_texts_forget after update of record_status on crm.pc_0010
  for each row when (new.record_status = 'deleted') execute function meta.tg_booking_texts_forget();
create trigger booking_texts_forget after update of record_status on crm.pc_0030
  for each row when (new.record_status = 'deleted') execute function meta.tg_booking_texts_forget();
