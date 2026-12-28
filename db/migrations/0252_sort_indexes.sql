-- Sorting a table by a column without an index read and sorted every record
-- (0.1 to 0.4 s, on three cores, at a million contacts). Indexes for the
-- sorts people use most: contacts by last name, owner and phone, deals by
-- owner, amount and close date.
--   * Written exactly as the API sorts (api/src/search.ts): a dropdown by its
--     first value, a phone list by its first number. The record id comes last,
--     because many records share a last name or an owner.
--   * One index serves both directions: read backwards for Z to A, where the
--     API reads the empty values apart (pageSql).
--   * The owner ones also find one person's records for custom views, which
--     read owner[1] (My day, Call list, My pipeline, Deals board), so calls,
--     emails and tasks get one too.
-- Only for columns that exist with the type they came with. Deleting the
-- property, or turning last name into another type, drops its index.
-- Checked by db/tests/095_sort_indexes.sql.
-- pcrm:online concurrently

set maintenance_work_mem = '256MB';
select format('create index concurrently if not exists %I on crm.%I (%s, %I) where record_status = %L',
  i.code || '_' || i.suffix || '_sort_idx', i.code, i.expr, i.code || '_id', 'active')
from (values
  ('pc_0010', 'last_name', 'text', 'last_name', 'last_name'),
  ('pc_0010', 'owner', 'dropdown', 'owner', '(owner[1])'),
  ('pc_0010', 'phone', 'phone', 'primary_phone', $x$(phone -> 0 ->> 'value')$x$),
  ('pc_0012', 'owner', 'dropdown', 'owner', '(owner[1])'),
  ('pc_0012', 'amount', 'number', 'amount', 'amount'),
  ('pc_0012', 'close_date', 'date', 'close_date', 'close_date'),
  ('pc_0030', 'owner', 'dropdown', 'owner', '(owner[1])'),
  ('pc_0031', 'owner', 'dropdown', 'owner', '(owner[1])'),
  ('pc_0033', 'owner', 'dropdown', 'owner', '(owner[1])')
) i (code, property, type, suffix, expr)
join meta.pc_0002 p on p.object_type_id = i.code and p.api_name = i.property and p.type = i.type
join pg_attribute a on a.attrelid = to_regclass(format('crm.%I', i.code)) and a.attname = i.property and not a.attisdropped
order by i.code, i.suffix
\gexec

-- an index on an expression (owner[1]) tells the planner nothing until its
-- table is analyzed. That reads a sample, so its time does not grow with the
-- table, and people can read and save meanwhile.
select distinct format('analyze crm.%I', t.relname)
from pg_class x join pg_index i on i.indexrelid = x.oid join pg_class t on t.oid = i.indrelid
where x.relnamespace = 'crm'::regnamespace and x.relname ~ '^pc_[0-9]{4}_(last_name|owner|primary_phone|amount|close_date)_sort_idx$'
order by 1
\gexec
