-- Smaller index changes from the speed audit.
--   * Two contact indexes held the same entries as the ones each phone and
--     dropdown property gets by itself (pci_<property id>_gin), so every
--     contact save wrote both. They go, if the other one is there.
--   * Open tasks: the home page reads one person's open tasks, soonest due
--     first, and counts them. Without an index of the open ones it read past
--     every completed task.
--   * Texts: two background jobs read every text every few minutes to find
--     the few still on their way (sms/status-check.ts) and the ones with
--     attachments (sms/save-media.ts).
-- Only for columns that exist with the type they came with. "Completed" is
-- the choice the home page takes for it (Home.tsx, TasksCard); without one
-- there is no index, and with another one later the index is just not used.
-- Checked by db/tests/097_small_indexes.sql.
-- pcrm:online concurrently

-- the kept index covers at least the same rows, in the same way
select format('drop index concurrently if exists %s', d.indexrelid::regclass)
from pg_index d
where d.indexrelid in (to_regclass('crm.pc_0010_phone_idx'), to_regclass('crm.pc_0010_email_unsubscribed_topics_gin'))
  and not d.indisunique
  and not exists (select 1 from pg_constraint c where c.conindid = d.indexrelid)
  and exists (
    select 1 from pg_index k
    join pg_class kc on kc.oid = k.indexrelid
    join pg_class dc on dc.oid = d.indexrelid
    where k.indrelid = d.indrelid and k.indexrelid <> d.indexrelid and kc.relname like 'pci\_%'
      and k.indisvalid and k.indisready and k.indpred is null and k.indexprs is null and d.indexprs is null
      and kc.relam = dc.relam and k.indkey::text = d.indkey::text and k.indclass::text = d.indclass::text
      and k.indcollation::text = d.indcollation::text and k.indoption::text = d.indoption::text)
\gexec

with done as (
  select o.api_value as v
  from meta.pc_0002 p join meta.pc_0003 o on o.property_id = p.pc_0002_id and o.record_status = 'active'
  where p.object_type_id = 'pc_0033' and p.api_name = 'status' and p.type = 'dropdown'
    and (o.api_value = 'completed' or o.label ~* '^complete')
  order by o.display_order, o.pc_0003_id limit 1
)
select format('create index concurrently if not exists %I on crm.%I %s', i.name, i.code, i.def)
from (
  select 'pc_0033', 'pc_0033_open_owner_idx', array['owner:text[]', 'status:text[]'],
    format('using gin (owner) where record_status = %L and not coalesce(status && %L::text[], false)', 'active', array[v]) from done
  union all
  select 'pc_0033', 'pc_0033_open_due_idx', array['due_at:timestamp with time zone', 'status:text[]'],
    format('(due_at, pc_0033_id) where record_status = %L and not coalesce(status && %L::text[], false)', 'active', array[v]) from done
  union all
  select 'pc_0069', 'pc_0069_on_its_way_idx', array['sent_at:timestamp with time zone', 'direction:text[]', 'status:text[]'],
    $x$(sent_at) where direction[1] = 'outbound' and status[1] in ('queued', 'sent')$x$
  union all
  select 'pc_0069', 'pc_0069_media_idx', array['sent_at:timestamp with time zone', 'direction:text[]', 'media:text'],
    $x$(sent_at) where direction[1] = 'inbound' and media like '[{%'$x$
) i (code, name, needs, def)
where not exists (
  select 1 from unnest(i.needs) n
  where not exists (
    select 1 from pg_attribute a
    where a.attrelid = to_regclass(format('crm.%I', i.code)) and not a.attisdropped
      and a.attname = split_part(n, ':', 1) and format_type(a.atttypid, a.atttypmod) = split_part(n, ':', 2)))
order by i.name
\gexec
