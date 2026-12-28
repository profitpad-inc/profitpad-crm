-- Background jobs that lose nothing when they are stopped, and wait less on
-- each other.
--
-- Automations (api/src/automations/engine.ts):
--   * auth.automation_retries: a record change whose run could not be made.
--     It is tried again a few times, then set aside (set_aside_at) for 30
--     days, and the changes after it go on. It holds the record's id and which
--     properties changed, never their values.
--   * auth.automation_runs.database_lost: how many times the run went back in
--     the queue because the database went away under it, which is not a failure
--     of the automation. Counted, so a run that brings the database down itself
--     does not go on for ever.
-- Campaigns (email/campaigns.ts): handed_at is when an email was given to the
--   provider, until the answer is in. One left with it may have gone out, so
--   it is not sent again.
-- Mailboxes (mailbox/sync.ts): how far a read got that is not finished yet,
--   next to the place that read started from, and when to read next (after
--   the provider asked to wait, or when there is more to read).
-- Calendars (calendar/meetings.ts): when every event was last compared with
--   the CRM. The look back for new contacts only compares what it can change.
-- Checked by db/tests/098_background_work.sql.
-- pcrm:online

create table auth.automation_retries (
  id bigint generated always as identity primary key,
  -- null: the change itself could not be handled, for any automation
  automation_id text,
  trigger_index integer,
  -- the trigger as it was, to find it again after the automation was edited
  trigger text,
  object_type_id text not null,
  record_id text not null,
  change jsonb not null default '{}',
  attempts integer not null default 1,
  next_at timestamptz not null default now(),
  error text,
  set_aside_at timestamptz,
  created_at timestamptz not null default now()
);
create index automation_retries_due_idx on auth.automation_retries (next_at) where set_aside_at is null;
create index automation_retries_created_idx on auth.automation_retries (created_at);
grant select, insert, update, delete on auth.automation_retries to pc_api;

alter table auth.automation_runs add column database_lost smallint not null default 0;

alter table auth.email_outbox add column handed_at timestamptz;

alter table auth.mailbox_sync
  add column gmail_place text check (char_length(gmail_place) <= 40),
  add column ms_inbox_place text check (char_length(ms_inbox_place) <= 8000),
  add column ms_sent_place text check (char_length(ms_sent_place) <= 8000),
  add column next_read_at timestamptz;

alter table auth.calendar_connections add column every_event_at timestamptz;
