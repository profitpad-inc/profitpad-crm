-- Stress test data: page views (web traffic), about 5 to a visitor, 1 visitor in 5 a known contact.
-- psql -v s=1 -v e=50000 -f load_traffic.sql   (needs load_assoc_prep.sql and load_page.sql first)
-- Visitor ids start with 57e55000, so cleanup.sql finds them.
begin;
create unlogged table public.stress_views as
select g, ('57e55000-0000-4000-8000-' || lpad(to_hex(g / 5), 12, '0'))::uuid visitor_id, c.id contact_id,
  now() - make_interval(days => (hashint4((g / 5) * 11) & 2147483647) % 365, secs => (g / 5) % 80000 - (g % 5) * 60) as at, g % 2 = 0 landing
from generate_series(:s, :e) g
left join public.stress_map_contacts c on (g / 5) % 5 = 0
  and c.rn = 1 + (hashint4(g / 5) & 2147483647) % greatest((select count(*) from public.stress_map_contacts) / 10, 1);
insert into auth.web_visitors (visitor_id, contact_id, identified_at, first_seen_at, last_seen_at)
select visitor_id, min(contact_id), case when min(contact_id) is not null then max(at) end, min(at), max(at) from public.stress_views group by 1
on conflict (visitor_id) do nothing;
insert into auth.page_views (visitor_id, contact_id, viewed_at, source, landing_page_id, url, host, path, title, referrer, utm_source, utm_medium, utm_campaign)
select v.visitor_id, v.contact_id, v.at, case when v.landing then 'landing_page' else 'website' end, case when v.landing then p.id end,
  'https://stress-test.example.com' || path, 'stress-test.example.com', path, 'Stress test page',
  case when v.g % 3 = 0 then 'https://www.google.com/' end,
  case when v.g % 4 = 0 then 'google' end, case when v.g % 4 = 0 then 'cpc' end, case when v.g % 4 = 0 then 'spring' end
from public.stress_views v, (select pc_0059_id id from crm.pc_0059 where slug = 'stress-test-page' and created_by = 'system:stress_test') p,
lateral (select case when v.landing then '/p/page/stress-test-page' else '/page-' || v.g % 40 end path) q
order by v.at;
insert into ui.landing_page_views (page_id, day, views)
select p.id, (v.at at time zone 'UTC')::date, count(*)::int
from public.stress_views v, (select pc_0059_id id from crm.pc_0059 where slug = 'stress-test-page' and created_by = 'system:stress_test') p
where v.landing group by 1, 2
on conflict (page_id, day) do update set views = ui.landing_page_views.views + excluded.views;
drop table public.stress_views;
commit;
