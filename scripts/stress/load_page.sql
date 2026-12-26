-- Stress test data: one published landing page, /p/page/stress-test-page. Run once, before load_traffic.sql.
begin;
set local crm.actor = 'system:stress_test';
set local crm.source = 'stress_test';
insert into crm.pc_0059 (name, slug, status, html, draft_html, meta_title, meta_description, published_at)
select 'Stress test page', 'stress-test-page', '{published}', h, h, 'Stress test page', 'Made by the stress test, safe to delete.', now()
from (select '<!doctype html><html><head><title>Stress test page</title></head><body><h1>Stress test page</h1>'
  || repeat('<section><h2>What you get</h2><p>Plain text that stands in for a real page, long enough to weigh about as much as one.</p></section>', 200) || '</body></html>' h) x
where not exists (select 1 from crm.pc_0059 where lower(slug) = 'stress-test-page');
commit;
