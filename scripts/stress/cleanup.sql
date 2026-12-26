-- Removes every stress-test record, association, history row, page view, placeholder user and helper table. Not run automatically.
-- psql -v ON_ERROR_STOP=1 -f cleanup.sql
-- Afterwards: vacuum (full) on the large tables to give the disk space back (locks them while it runs).
begin;
set local crm.skip_history = 'on';
-- everything to remove, picked before anything goes; the calls http_bench.py logs through the API are found by name
create unlogged table public.stress_gone as
select 'pc_0010' t, pc_0010_id id from crm.pc_0010 where created_by = 'system:stress_test'
union all select 'pc_0011', pc_0011_id from crm.pc_0011 where created_by = 'system:stress_test'
union all select 'pc_0012', pc_0012_id from crm.pc_0012 where created_by = 'system:stress_test'
union all select 'pc_0030', pc_0030_id from crm.pc_0030 where created_by = 'system:stress_test' or name ~ '^Stress test logged call [0-9]+$'
union all select 'pc_0031', pc_0031_id from crm.pc_0031 where created_by = 'system:stress_test'
union all select 'pc_0033', pc_0033_id from crm.pc_0033 where created_by = 'system:stress_test'
union all select 'pc_0055', pc_0055_id from crm.pc_0055 where slug like 'stress-%' and name like 'Stress test: %'
union all select 'pc_0069', pc_0069_id from crm.pc_0069 where created_by = 'system:stress_test'
union all select 'pc_0059', pc_0059_id from crm.pc_0059 where created_by = 'system:stress_test'
union all select 'pc_0000', pc_0000_id from crm.pc_0000 where created_by = 'system:stress_test';
create unique index on public.stress_gone (t, id);
analyze public.stress_gone;
delete from crm.pc_0005 where created_by = 'system:stress_test';
delete from crm.pc_0005 a using public.stress_gone s where s.t = 'pc_0030' and a.to_object_type = s.t and a.to_id = s.id;
delete from auth.page_views where visitor_id >= '57e55000-0000-0000-0000-000000000000' and visitor_id < '57e55001-0000-0000-0000-000000000000';
delete from auth.web_visitors where visitor_id >= '57e55000-0000-0000-0000-000000000000' and visitor_id < '57e55001-0000-0000-0000-000000000000';
delete from ui.landing_page_views v using public.stress_gone s where s.t = 'pc_0059' and v.page_id = s.id;
delete from crm.pc_0030 r using public.stress_gone s where s.t = 'pc_0030' and r.pc_0030_id = s.id;
delete from crm.pc_0031 r using public.stress_gone s where s.t = 'pc_0031' and r.pc_0031_id = s.id;
delete from crm.pc_0069 r using public.stress_gone s where s.t = 'pc_0069' and r.pc_0069_id = s.id;
delete from crm.pc_0033 r using public.stress_gone s where s.t = 'pc_0033' and r.pc_0033_id = s.id;
delete from ui.view_errors v using public.stress_gone s where s.t = 'pc_0055' and v.view_id = s.id;
delete from ui.view_user_settings v using public.stress_gone s where s.t = 'pc_0055' and v.view_id = s.id;
delete from ui.view_write_approvals v using public.stress_gone s where s.t = 'pc_0055' and v.view_id = s.id;
delete from crm.pc_0055 r using public.stress_gone s where s.t = 'pc_0055' and r.pc_0055_id = s.id;
-- lists such as "All contacts" fill themselves with the contacts
delete from meta.list_members m using public.stress_gone s, crm.pc_0064 l
  where l.pc_0064_id = m.list_id and s.t = 'pc_0010' and m.record_id = s.id;
delete from meta.list_member_changes m using public.stress_gone s where s.t = 'pc_0010' and m.record_id = s.id;
delete from crm.pc_0059 r using public.stress_gone s where s.t = 'pc_0059' and r.pc_0059_id = s.id;
delete from crm.pc_0010 where created_by = 'system:stress_test';
delete from crm.pc_0011 where created_by = 'system:stress_test';
delete from crm.pc_0012 where created_by = 'system:stress_test';
delete from auth.role_assignments a using public.stress_gone s where s.t = 'pc_0000' and a.user_id = s.id;
delete from crm.pc_0000 r using public.stress_gone s where s.t = 'pc_0000' and r.pc_0000_id = s.id;
delete from meta.record_history where source = 'stress_test';
-- edits and calls made through the API during the HTTP tests carry source 'api'
delete from meta.record_history h using public.stress_gone s where h.object_type_id = s.t and h.record_id = s.id;
delete from meta.calc_queue q using public.stress_gone s where q.object_type_id = s.t and q.record_id = s.id;
delete from auth.calendar_lookback where email like '%@stress-test.example.com';
drop table if exists public.stress_map_contacts, public.stress_map_companies, public.stress_map_deals;
drop table public.stress_gone;
commit;
