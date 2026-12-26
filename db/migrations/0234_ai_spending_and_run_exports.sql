-- What AI calls cost, for the monthly cap (Settings > Automations). It was
-- added up from run history, so runs still going did not count and cleaning up
-- history lowered it. One row per call (api/src/automations/ai.ts), booked at
-- an estimate before the call and set to the real cost after it. Rows older
-- than last month are cleaned up with the run history.
create table auth.ai_spending (
  id bigint generated always as identity primary key,
  created_at timestamptz not null default now(),
  cost_usd numeric(12, 6) not null check (cost_usd >= 0)
);
create index ai_spending_created_idx on auth.ai_spending (created_at);
grant select, insert, update, delete on auth.ai_spending to pc_api;

-- this month so far, counted the old way
insert into auth.ai_spending (cost_usd)
select spent from (
  select (select coalesce(sum(ai_cost_usd), 0) from auth.automation_runs where created_at >= m.start)
    + (select coalesce(sum(cost_usd), 0) from auth.call_summaries where updated_at >= m.start) as spent
  from (select date_trunc('month', now() at time zone 'utc') at time zone 'utc' as start) m
) x where spent > 0;

-- When a run was last exported after it finished. The history cleanup waits
-- for this instead of for the day the run was made: a run that waited or was
-- retried past that day had only its first part exported.
alter table auth.automation_runs add column exported_at timestamptz;

-- Runs that finished on the day they were made were whole when that day was
-- exported. Any other run is exported once more.
update auth.automation_runs r set exported_at = r.finished_at
from auth.automation_settings s
where r.created_at < s.last_export_day + 1 and r.finished_at < r.created_at::date + 1;
