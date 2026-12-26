-- Stress test data: emails, each associated with one contact. psql -v s=1 -v e=50000 -f load_emails.sql
-- Needs load_assoc_prep.sql first. Nothing is sent: every email is already sent, delivered or received.
-- Who gets them: 1% go to 20 very busy contacts, 70% to the first tenth of the contacts, the rest to anyone.
begin;
set local crm.actor = 'system:stress_test';
set local crm.source = 'stress_test';
create unlogged table public.stress_ids (id text, g int);
with n as (select count(*)::int c from public.stress_map_contacts),
ins as (
  insert into crm.pc_0031 (name, subject, body, direction, status, from_address, to_addresses, sent_at, created_at, owner, stream,
    delivered_at, first_opened_at, open_count, message_id)
  select subj, subj,
    '<html><body><p>Hi there,</p>' || repeat('<p>Following up on our conversation about the ' || topic || '. We looked at the numbers together and I would like to go over the next steps with your team this week. Let me know which day works.</p>', 2 + g % 6) || '<p>Thanks,<br>Stress Test</p></body></html>',
    array[case when inbound then 'inbound' else 'outbound' end],
    array[case when inbound then 'received' when g % 50 = 1 then 'bounced' else 'delivered' end],
    case when inbound then 'person' || g || '@stress-test.example.com' else 'rep' || g % 7 || '@stress-test.example.com' end,
    case when inbound then 'rep' || g % 7 || '@stress-test.example.com' else 'person' || g || '@stress-test.example.com' end,
    at, at, array['000000000' || (2 + g % 7)::text],
    array[case when g % 5 < 2 and not inbound then 'broadcast' else 'one_to_one' end],
    case when not inbound and g % 50 <> 1 then at + interval '20 seconds' end,
    case when not inbound and g % 50 <> 1 and g % 3 = 0 then at + interval '2 hours' end,
    case when not inbound and g % 50 <> 1 and g % 3 = 0 then 1 + g % 4 end,
    '<' || g || '@stress-test.example.com>'
  from (
    select g, g % 4 = 0 inbound, topic, (array['Next steps on the ', 'Question about the ', 'Following up: ', 'Updated '])[1 + g % 4] || topic subj,
      now() - make_interval(days => (hashint4(g * 11) & 2147483647) % 700, secs => g % 86400) as at
    from generate_series(:s, :e) g,
    lateral (select (array['proposal','renewal','quote','site visit','contract','delivery','invoice','demo'])[1 + (hashint4(g * 43) & 2147483647) % 8] topic) t
  ) x
  returning pc_0031_id, message_id
)
insert into public.stress_ids select pc_0031_id, substring(message_id from 2 for position('@' in message_id) - 2)::int from ins;
insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
select meta._default_label('pc_0010', 'pc_0031'), 'pc_0010', c.id, 'pc_0031', i.id
from public.stress_ids i, lateral (select count(*)::int c from public.stress_map_contacts) n, public.stress_map_contacts c
where c.rn = 1 + case when i.g % 100 = 0 then (i.g / 100) % 20
  when i.g % 10 < 7 then (hashint4(i.g * 61) & 2147483647) % greatest(n.c / 10, 1) else (hashint4(i.g * 61) & 2147483647) % n.c end;
drop table public.stress_ids;
commit;
