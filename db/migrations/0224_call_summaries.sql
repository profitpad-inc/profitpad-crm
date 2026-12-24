-- AI summaries of phone calls and voicemails, written from their transcripts
-- (api/src/calling/summaries.ts, docs/calling.md). Off to begin with: the
-- transcript goes to the AI company whose key the CRM has.
--
--   calls.ai_summary       the summary
--   auth.call_settings     gains the switch (Settings > Calling)
--   auth.call_summaries    the queue, one row a call. Finished rows stay 40
--                          days: their cost counts toward the monthly AI cap

do $m$
declare
  v_phi jsonb;
begin
  -- says as much as the transcript does, so it is health information when that is
  select case when options -> 'phi' = 'true'::jsonb then '{"phi": true}'::jsonb else '{}'::jsonb end into v_phi
  from meta.pc_0002 where object_type_id = 'pc_0030' and api_name = 'transcript';
  perform meta.create_property(
    p_object => 'calls', p_api_name => 'ai_summary', p_label => 'AI summary', p_type => 'text',
    p_options => coalesce(v_phi, '{}'::jsonb),
    p_description => 'What a phone call or voicemail was about, written by AI from its transcript. It can be edited.', p_is_native => true);
end $m$;

alter table auth.call_settings add column summaries boolean not null default false;

create table auth.call_summaries (
  call_id text primary key check (call_id ~ '^[0-9a-f]{10}$'),
  -- done with no summary on the call: nothing in it to sum up
  state text not null default 'waiting' check (state in ('waiting', 'working', 'done', 'failed')),
  attempts int not null default 0,
  error text,
  cost_usd numeric(12, 6) not null default 0,
  run_after timestamptz not null default now(),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index call_summaries_waiting_idx on auth.call_summaries (created_at) where state = 'waiting';
grant select, insert, update, delete on auth.call_summaries to pc_api;
