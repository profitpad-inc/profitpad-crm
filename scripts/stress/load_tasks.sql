-- Stress test data: tasks, each associated with one contact. psql -v s=1 -v e=50000 -f load_tasks.sql
-- Needs load_owners.sql and load_assoc_prep.sql first. Owned only by the placeholder users (0000000003 to 0000000008),
-- which have no email and their task emails off, so nobody gets a task email.
begin;
set local crm.actor = 'system:stress_test';
set local crm.source = 'stress_test';
do $$ begin
  if (select count(*) from crm.pc_0000 where pc_0000_id between '0000000003' and '0000000008' and email is null) <> 6 then
    raise exception 'users 0000000003 to 0000000008 are not all placeholders without an email: these tasks could email them';
  end if;
end $$;
create unlogged table public.stress_ids (id text, g int);
with ins as (
  insert into crm.pc_0033 (name, task_type, status, priority, due_at, body, owner, created_at)
  select (array['Call back about the ','Email the ','Prepare the ','Check in on the '])[1 + g % 4]
      || (array['proposal','renewal','quote','site visit','contract','delivery','invoice','demo'])[1 + (hashint4(g * 43) & 2147483647) % 8] || ' ' || g,
    array[(array['call','email','todo','call'])[1 + g % 4]],
    array[case when g % 10 < 7 then 'completed' else (array['not_started','in_progress','waiting'])[1 + g % 3] end],
    array[(array['low','medium','high'])[1 + (hashint4(g * 47) & 2147483647) % 3]],
    -- finished ones in the past two years, open ones from two weeks ago to two weeks ahead
    case when g % 10 < 7 then now() - make_interval(days => 1 + (hashint4(g * 11) & 2147483647) % 700)
      else now() + make_interval(days => (hashint4(g * 11) & 2147483647) % 28 - 14, secs => g % 40000) end,
    'Made by the stress test.', array['000000000' || (3 + (hashint4(g * 7) & 2147483647) % 6)::text],
    now() - make_interval(days => (hashint4(g * 11) & 2147483647) % 700)
  from generate_series(:s, :e) g
  returning pc_0033_id, name
)
insert into public.stress_ids select pc_0033_id, substring(name from '[0-9]+$')::int from ins;
insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
select meta._default_label('pc_0010', 'pc_0033'), 'pc_0010', c.id, 'pc_0033', i.id
from public.stress_ids i, lateral (select count(*)::int c from public.stress_map_contacts) n, public.stress_map_contacts c
where c.rn = 1 + case when i.g % 10 < 7 then (hashint4(i.g * 61) & 2147483647) % greatest(n.c / 10, 1) else (hashint4(i.g * 61) & 2147483647) % n.c end;
drop table public.stress_ids;
commit;
