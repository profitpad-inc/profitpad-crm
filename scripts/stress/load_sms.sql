-- Stress test data: text messages, each associated with one contact. psql -v s=1 -v e=50000 -f load_sms.sql
-- Needs load_assoc_prep.sql first. Nothing is sent: every text is already delivered or received.
begin;
set local crm.actor = 'system:stress_test';
set local crm.source = 'stress_test';
create unlogged table public.stress_ids (id text, g int);
with ins as (
  insert into crm.pc_0069 (name, body, direction, status, from_number, to_number, sent_at, delivered_at, created_at, owner, twilio_sid)
  select left(txt, 60), txt, array[case when inbound then 'inbound' else 'outbound' end],
    array[case when inbound then 'received' else 'delivered' end],
    case when inbound then phone else '+16135550100' end, case when inbound then '+16135550100' else phone end,
    at, at + interval '3 seconds', at, array['000000000' || (2 + g % 7)::text], 'stress-sms-' || g
  from (
    select g, g % 3 = 0 inbound, '+1613' || lpad(((hashint4(g * 67) & 2147483647) % 10000000)::text, 7, '0') phone,
      (array['Hi, are you free for a quick call today?','Yes, that works for me.','The quote is in your inbox.','Thanks, got it.','Can we move our meeting to Thursday?','See you at 2 pm.','Any update on the delivery?','It ships tomorrow morning.'])[1 + (hashint4(g * 43) & 2147483647) % 8] txt,
      now() - make_interval(days => (hashint4(g * 11) & 2147483647) % 700, secs => g % 86400) as at
    from generate_series(:s, :e) g
  ) x
  returning pc_0069_id, twilio_sid
)
insert into public.stress_ids select pc_0069_id, substring(twilio_sid from 12)::int from ins;
insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
select meta._default_label('pc_0010', 'pc_0069'), 'pc_0010', c.id, 'pc_0069', i.id
from public.stress_ids i, lateral (select count(*)::int c from public.stress_map_contacts) n, public.stress_map_contacts c
where c.rn = 1 + case when i.g % 100 = 0 then (i.g / 100) % 20
  when i.g % 10 < 7 then (hashint4(i.g * 61) & 2147483647) % greatest(n.c / 10, 1) else (hashint4(i.g * 61) & 2147483647) % n.c end;
drop table public.stress_ids;
commit;
