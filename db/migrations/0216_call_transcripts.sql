-- Transcripts of recorded calls and voicemails, made on this server
-- (api/src/calling/transcripts.ts, docs/calling.md). Off to begin with.
--
--   auth.call_settings     gains the switch (Settings > Calling)
--   auth.call_transcripts  the queue, one row a call; finished rows are
--                          cleared after a week
--
-- The text goes on the call's own Transcript property (0108).

alter table auth.call_settings add column transcripts boolean not null default false;

create table auth.call_transcripts (
  call_id text primary key check (call_id ~ '^[0-9a-f]{10}$'),
  -- done with no transcript on the call: nobody spoke
  state text not null default 'waiting' check (state in ('waiting', 'working', 'done', 'failed')),
  attempts int not null default 0,
  error text,
  run_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index call_transcripts_waiting_idx on auth.call_transcripts (created_at) where state = 'waiting';
grant select, insert, update, delete on auth.call_transcripts to pc_api;

update meta.pc_0002 set description = 'What was said: a phone call''s, written by the CRM from its recording, or a meeting''s, fetched from Zoom, Google Meet or Teams.'
where object_type_id = 'pc_0030' and api_name = 'transcript';
