-- Stress test data: phone calls (3 of 5) and meetings (2 of 5), each associated with one contact and its company.
-- psql -v s=1 -v e=50000 -f load_calls.sql   (needs load_assoc_prep.sql and the companies' associations first)
-- All in the past, with no calendar event, recording or Twilio call behind them, so no reminder, sync or transcript starts.
begin;
set local crm.actor = 'system:stress_test';
set local crm.source = 'stress_test';
create unlogged table public.stress_ids (id text, g int);
with ins as (
  insert into crm.pc_0030 (name, call_type, direction, status, call_outcome, started_at, ended_at, duration_seconds, body, owner,
    from_number, to_number, meeting_platform, attendee_name, external_meeting_id, created_at)
  select case when meeting then 'Meeting about the ' else 'Call about the ' end || topic,
    array[case when meeting then 'meeting' else 'call' end],
    case when not meeting then array[case when g % 3 = 0 then 'inbound' else 'outbound' end] end,
    array[case when g % 20 = 0 and meeting then 'no_show' else 'completed' end],
    case when not meeting then array[(array['answered','answered','answered','voicemail','no_answer'])[1 + (hashint4(g * 71) & 2147483647) % 5]] end,
    at, at + make_interval(secs => secs), secs,
    'Talked through the ' || topic || '. ' || repeat('They asked about timing, price and who does the setup, and want a summary by email. ', 1 + g % 5),
    array['000000000' || (2 + g % 7)::text],
    case when not meeting then '+16135550100' end, case when not meeting then phone end,
    case when meeting then array[(array['google_meet','teams','zoom','other'])[1 + g % 4]] end,
    case when meeting then 'Stress Attendee ' || g end,
    'stress-call-' || g, at
  from (
    select g, g % 5 < 2 meeting, 60 + (hashint4(g * 73) & 2147483647) % 3000 secs,
      '+1613' || lpad(((hashint4(g * 67) & 2147483647) % 10000000)::text, 7, '0') phone,
      (array['proposal','renewal','quote','site visit','contract','delivery','invoice','demo'])[1 + (hashint4(g * 43) & 2147483647) % 8] topic,
      now() - make_interval(days => 1 + (hashint4(g * 11) & 2147483647) % 700, secs => g % 86400) as at
    from generate_series(:s, :e) g
  ) x
  returning pc_0030_id, external_meeting_id
)
insert into public.stress_ids select pc_0030_id, substring(external_meeting_id from 13)::int from ins;
create unlogged table public.stress_pick as
select i.id, c.id contact_id, c.rn
from public.stress_ids i, lateral (select count(*)::int c from public.stress_map_contacts) n, public.stress_map_contacts c
where c.rn = 1 + case when i.g % 100 = 0 then (i.g / 100) % 20
  when i.g % 10 < 7 then (hashint4(i.g * 61) & 2147483647) % greatest(n.c / 10, 1) else (hashint4(i.g * 61) & 2147483647) % n.c end;
insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
select meta._default_label('pc_0010', 'pc_0030'), 'pc_0010', contact_id, 'pc_0030', id from public.stress_pick;
-- the same company load_assoc.sql gives that contact
insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
select meta._default_label('pc_0011', 'pc_0030'), 'pc_0011', co.id, 'pc_0030', p.id
from public.stress_pick p join public.stress_map_companies co on co.rn = ((p.rn - 1) % (select count(*) from public.stress_map_companies)) + 1;
drop table public.stress_ids, public.stress_pick;
commit;
