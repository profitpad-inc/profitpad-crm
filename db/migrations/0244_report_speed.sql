-- Three pages that were slow in a CRM with a million contacts:
--   * Prospecting read all history of contacts (16 million rows) to find when
--     each reached its stage, and ran out of time. An index over the history
--     of stages only: small, and saves that do not change a stage skip it.
--   * A list sorted every member to show the 50 newest.
--   * Reporting's totals and Prospecting's counts by month read every record
--     each time someone opened the page. They may now be up to 5 minutes old
--     (cache_minutes, api/src/views.ts). Only in the two views a CRM comes
--     with, and only queries nobody changed.
-- Checked by db/tests/086_report_speed.sql.

create index if not exists record_history_stage_idx on meta.record_history (object_type_id, property, record_id, changed_at)
  include (new_value) where property in ('lifecycle_stage', 'stage');

create index if not exists list_members_newest_idx on meta.list_members (list_id, added_at desc, record_id);

select set_config('crm.actor', 'system:migration', true);

do $$
declare
  v record;
  v_col text;
  v_queries jsonb;
  v_name text;
  v_hash text;
  v_changed boolean;
begin
  for v in select pc_0055_id as id, slug, queries, draft_queries from crm.pc_0055
           where created_by = 'system:migration' and slug in ('reporting', 'prospecting-lead-stages') loop
    foreach v_col in array array['queries', 'draft_queries'] loop
      v_queries := nullif(case v_col when 'queries' then v.queries else v.draft_queries end, '')::jsonb;
      v_changed := false;
      -- the md5 of each query's SQL as it came with the CRM
      for v_name, v_hash in
        select q.name, q.hash from (values
          ('reporting', 'counts', '0013b8080896a2d89366274db1961c23'),
          ('reporting', 'money_by_currency', '159b30a17161077672ea4cf261fb2fc3'),
          ('reporting', 'won_by_month', '3836cd1515d2844e6797f0c691c9fadb'),
          ('reporting', 'open_deals_by_stage', 'e6c461b30fe40a336c4e381d62b8d88f'),
          ('prospecting-lead-stages', 'metrics', 'ab050e9d73b15975ecbdc2328e298b93')
        ) q (slug, name, hash) where q.slug = v.slug
      loop
        if md5(v_queries -> v_name ->> 'sql') = v_hash and not (v_queries -> v_name) ? 'cache_minutes' then
          v_queries := jsonb_set(v_queries, array[v_name, 'cache_minutes'], '5');
          v_changed := true;
        end if;
      end loop;
      if v_changed then
        execute format('update crm.pc_0055 set %I = $1 where pc_0055_id = $2', v_col) using jsonb_pretty(v_queries), v.id;
      end if;
    end loop;
  end loop;
end $$;
