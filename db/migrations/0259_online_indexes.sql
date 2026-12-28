-- Indexes on tables that can be large, built while people read and save
-- (migrations 0255 and 0257 say what for):
--   * what is running now, and what waits per automation. Both were looked up
--     by reading every run ever kept.
--   * the merged records of every object, for merging.
-- Checked by db/tests/098_background_work.sql and 100_merge_index_option_order.sql.
-- pcrm:online concurrently

create index concurrently if not exists automation_runs_running_idx on auth.automation_runs (automation_id) where status = 'running';
create index concurrently if not exists automation_runs_queue_idx on auth.automation_runs (automation_id, run_at) where status in ('queued', 'waiting');

select format('create index concurrently if not exists %I on crm.%I (merged_into_id) where merged_into_id is not null',
  o.object_type_id || '_merged_into_idx', o.object_type_id)
from meta.pc_0001 o
join pg_attribute a on a.attrelid = to_regclass(format('crm.%I', o.object_type_id)) and a.attname = 'merged_into_id' and not a.attisdropped
join pg_class c on c.oid = a.attrelid and c.relkind = 'r'
order by 1
\gexec
