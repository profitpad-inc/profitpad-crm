-- Prospecting's boxes (leads qualified, new customers) were no faster for all
-- owners with a million contacts after 0248: Postgres worked out each
-- contact's two dates again for every one of the six numbers. Contacts are now
-- counted by those dates first, so each date is worked out once (1.6 s to
-- 0.5 s on a million contacts), with the same numbers.
-- Only where the query is the one the CRM came with.
-- Checked by db/tests/092_prospecting_boxes_speed.sql.
-- pcrm:online

select set_config('crm.actor', 'system:migration', true);

do $do$
declare
  c_old constant text := $x$with e as (select timezone(:tz, (ct.lifecycle_stage__dates -> :qual -> 0 ->> 0)::timestamptz)::date as q, timezone(:tz, (ct.lifecycle_stage__dates -> :won -> 0 ->> 0)::timestamptz)::date as w from contacts ct where :mode = 'all' or (:mode in ('mine', 'auto') and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null))) select count(*) filter (where q >= :y0::date and q < :mnext::date) as qual_year, count(*) filter (where q >= :mlast::date and q < :mthis::date) as qual_last, count(*) filter (where q >= :mthis::date and q < :mnext::date) as qual_this, count(*) filter (where w >= :y0::date and w < :mnext::date) as won_year, count(*) filter (where w >= :mlast::date and w < :mthis::date) as won_last, count(*) filter (where w >= :mthis::date and w < :mnext::date) as won_this from e$x$;
  c_new constant text := $x$with e as (select timezone(:tz, (ct.lifecycle_stage__dates -> :qual -> 0 ->> 0)::timestamptz)::date as q, timezone(:tz, (ct.lifecycle_stage__dates -> :won -> 0 ->> 0)::timestamptz)::date as w, count(*) as n from contacts ct where :mode = 'all' or (:mode in ('mine', 'auto') and ct.owner = :me) or (:mode = 'id' and ct.owner = :oid) or (:mode = 'none' and ct.owner is null) or (:mode = 'auto' and not exists (select 1 from contacts m where m.owner = :me and m.lifecycle_stage is not null)) group by 1, 2) select coalesce(sum(n) filter (where q >= :y0::date and q < :mnext::date), 0)::bigint as qual_year, coalesce(sum(n) filter (where q >= :mlast::date and q < :mthis::date), 0)::bigint as qual_last, coalesce(sum(n) filter (where q >= :mthis::date and q < :mnext::date), 0)::bigint as qual_this, coalesce(sum(n) filter (where w >= :y0::date and w < :mnext::date), 0)::bigint as won_year, coalesce(sum(n) filter (where w >= :mlast::date and w < :mthis::date), 0)::bigint as won_last, coalesce(sum(n) filter (where w >= :mthis::date and w < :mnext::date), 0)::bigint as won_this from e$x$;
begin
  update crm.pc_0055 set
    queries = case when queries::jsonb -> 'metrics' ->> 'sql' = c_old
      then jsonb_pretty(jsonb_set(queries::jsonb, '{metrics,sql}', to_jsonb(c_new))) else queries end,
    draft_queries = case when draft_queries::jsonb -> 'metrics' ->> 'sql' = c_old
      then jsonb_pretty(jsonb_set(draft_queries::jsonb, '{metrics,sql}', to_jsonb(c_new))) else draft_queries end
  where slug = 'prospecting-lead-stages' and created_by = 'system:migration'
    and c_old in (queries::jsonb -> 'metrics' ->> 'sql', draft_queries::jsonb -> 'metrics' ->> 'sql');
end $do$;
