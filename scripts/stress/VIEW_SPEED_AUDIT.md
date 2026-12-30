# Speed audit of the stress test's custom views, 2026-12-28

The 14 `stress-` views (`views.py`) on the dev CRM, v0.4.4, 1M contacts. Read-only: no view, index or function was changed. Times are database medians without the network, run as the API runs them for someone who may read every record. Results were compared by checksum. Viewers who see only some records were not measured.

## Queries

| Query | Before | After | Change |
|---|---|---|---|
| Call list, rows | 633 ms | 8 ms | Look in the newest 5,000 contacts first; run the full query only if that gives fewer than 100. A rep with no contacts gains nothing (444 to 458 ms). |
| Revenue by industry, rows | 2,789 ms | 1,159 ms | Pick the won deals first, then their companies, instead of grouping every deal's associations. |
| Email results, 3 queries | 861 ms | 298 to 331 ms | One read of the emails gives totals, chart and table. |
| Lead sources, 2 queries | 538 ms | 266 to 270 ms | The page adds up the totals from the table's query. |
| Won by month, 3 queries | 241 ms | 67 to 73 ms | One read of the deals. |
| Pipeline, 3 queries | 517 ms | 178 ms | Totals from the chart's query; pick 50 deals before the labels; companies in a second query by id (one more round trip, ids as a param not tested). |
| Stale deals, rows | 141 ms | 118 ms | Pick 50 ids first, then the wide columns. |

For the pages with several queries, before and after are the sums of the queries, not the wait in a browser. The one-read versions need changes to the page code too. Everything else gained 13% or less from its SQL.

**A bug in a view, not speed:** Activity by week's chart counts meetings as calls; its totals and table do not.

## Server changes

- **Already in the working tree, not released:** 0250 (association access check once per query) and 0252 (owner, amount and close date indexes). In a trial of the same idea as 0250, Revenue by industry went from about 2,850 to 755 ms with its original SQL. Time these queries again after that release, before changing any view.
- **Still open:**
  1. `rls.can_see` is parallel unsafe, and stays in the associations view after 0250, so a query that reads associations uses one core. About twice as slow on large reads. Do not only change the flag: its `exception` block has to go first.
  2. Postgres has no statistics on `lifecycle_stage[1]` and the like: it expected 64 contacts where there were 107,890, and read the whole table. 0252's indexes give it some for owner. Extended statistics on common dropdowns should fix it; not tested.
  3. No index on `deals.amount_base` (0252 has `amount`) or `emails.first_opened_at`.
  4. `ilike` in views cannot use the search indexes, because of the row access policy.

## Why the MCP did not prevent this

The author (Claude) read the guide's SQL topic, tried the queries on a small local copy, then saved and published through the MCP without timing them on the large CRM. Nothing prompted it to:
- No tool says how long a query took: not try_view_query, run_view_query, render_view, save_view_draft or publish_view.
- The guide gives 10 seconds as the limit and no target. The review checklist does not mention speed.
- The guide's own example for contacts per deal groups the associations of every deal, the shape of the slowest query here.
- Nothing says how many records an object has or which columns are indexed.
- try_view_query adds `limit 51`, so a query can look faster there than on the page.

## Recommended MCP changes, most useful first

1. **Time in the results** of try_view_query and run_view_query: `ms` (the query only, not the queue), `from_cache`, and a warning over 500 ms that names the guide's section. Run try_view_query with the real row cap and cut to 50 afterwards. Where: `execute()` in `api/src/views.ts`, the two tools in `api/src/mcp.ts`.
2. **Times in render_view**: every query the page ran, slowest first, with the same warning. **publish_view and save_view_draft** say which queries have never been run on this CRM.
3. **Correct the examples** in `api/src/views-guide.ts`: contacts per deal (limit the deals first), the first query (it hard-codes a stage, against the guide's own rule), time in stage (use dropdown_dates).
4. **A "Fast queries" section** at the top of topic sql:
   - Aim for under 0.5 s on this CRM's data. Fix the query before using cache_minutes.
   - Pick the records first (filter, sort, limit), then look up their associations. Never group the associations of a whole object.
   - Read the records once: totals, chart and table over the same records are one grouped query, or the page adds them up.
   - Newest records for one person: look in the newest few thousand first, then fall back to the full query.
   - In totals, group by the api_value and get the label from property_options afterwards.
   - Give "limit" an order by with the id last, or which records show is arbitrary.
5. **Checklist**: "No query over 0.5 s with the longest period and the busiest owner, or say which and why."
6. **Record counts and indexed columns** in describe_object and topic schema (`meta.record_count` has the counts), only for people who read every record of the object.

Leave the server instructions alone: they are already at their size limit.

Do not teach: turning off index scans, `offset 0` to force a plan (5 ms for one rep, 2 s for another), or joining back by id everywhere (meetings went from 22 to 255 ms).

## Built, and tested with new subagents

Built: every query answer starts with its time and warns over 0.5 s; saving and publishing name the slow and never-run queries; test renders list each query's time; a timeout says what to do; the guide has a "Fast queries" section and faster examples; one shipped example (`deals_report`) is faster.

Tested on a private copy of the CRM on a Mac (the code and migrations of that day, 1M fake contacts). New Sonnet subagents got the original request and one view's name and description, with only the MCP. Nobody told them about speed. After each round the guide was changed where they went wrong. Times are the slowest query of the page, best of three without kept results, on a Mac busy with other work; first loads took up to several seconds. Not comparable with the devcrm times above.

| View | Round 1 | Last round |
|---|---|---|
| Opened but not called, own | 1,423 ms | 147 and 153 ms (two subagents) |
| Opened but not called, everyone | 3,828 ms | list 371 ms, exact total 560 ms (the second subagent offers one person at a time) |
| Lead sources, 12 months | 573 ms | 608 and 306 ms |
| Lead sources, all time | 2,184 ms | 1,218 and 804 ms |
| Revenue by industry, this year | 557 ms | 874 and 761 ms |
| Revenue by industry, all time | 983 ms | 1,462 and 1,359 ms |
| Deals going quiet | up to 282 ms | up to 245 ms |
| Call list | 134 ms | rows under 100 ms; the total after them 348 to 1,682 ms, kept |
| Sales leaderboard, this year | 423 ms | 293 ms |

The other 8 opened in under 0.5 s in round 1. No round had script errors, and totals agreed between subagents that counted the same thing. What still looked slow "whatever the SQL" then was mostly Postgres choosing badly; see the next part.

### Rounds 5 to 12 (2026-12-28 and 29)

Goal: every query of every view under 0.5 s, at opening and at the heaviest choices, on a new subagent's first try. Measured one view at a time on an idle Mac (M2, Postgres 14 with an 8 GB install's settings), best of three without kept results. The page's own queries run together, as they do for people. First loads after a restart still took up to 3 s: cold data.

| Round | Views | Passed | What missed, and what changed |
|---|---|---|---|
| 5 | 14 | 13 | Opened but not called 0.85 s: collapse limits |
| 6 | 14 | 12 | Deals going quiet 2.1 s, Opened but not called 0.52 s: opens index, dropdown statistics, named causes in the slow warning |
| 7 | 14 | 12 | Deals going quiet 0.81 s, Call list 0.78 s (a search that finds nobody): two guide patterns |
| 8 | 14 | 13 | Deals going quiet 0.83 s for one filter and order: total in the same query |
| 9 | 2 | 1 | Deals going quiet 0.56 s: no row_number() over every record |
| 10 | 1 | 0 | Deals going quiet about 2 to 4 s (the subagent's own timing): coalesce() in a filter |
| 11 | 2 | 2 | |
| 12 | 1 | 1 | Deals going quiet again, to see that round 11 was not luck: 0.41 s |

So the 14 did not all pass in one round under one version of the guide: 12 passed in round 8, the other two in round 11, after three more additions to the guide. Slowest query per view in the round that passed: Activity by week 0.17 s, Call list 0.30, Company finder 0.14, Email results 0.20, Revenue by industry 0.34, Lead sources 0.27, Sales leaderboard 0.17, My recent meetings 0.04, My day 0.03, My pipeline 0.08, Pipeline by stage 0.08, Won deals by month 0.15, Opened but not called 0.27, Deals going quiet 0.43.

Not measured: these views on devcrm, or many people using them at once.

Causes in Postgres, fixed for every view:

- `rls.can_see` was marked unsafe for parallel work, and one timestamp was taken for one group (migration 0261, v0.4.6).
- Merge joins sorted text ids for seconds: off for view queries (v0.4.6). **This made `stress-leaderboard` about 6 times slower on devcrm (0.47 to 2.8 s for 12 months, measured there by another session)**: Postgres expected 1 active user and counted everything again for each. Fixed by migration 0263, not by turning merge joins back on: statistics on the first value of every dropdown, so the estimate is right (0.79 to 0.20 s here). It also fixed plans that merge joins never helped.
- Past 8 tables Postgres joins in the order written, and labels count as tables: `join_collapse_limit` and `from_collapse_limit` 20. A query that found the last call of 100 deals by reading every call went from over 10 s to 0.6 s.
- No index knew when an email was first opened (migration 0262).

After those, none of the 67 query and period combinations of the `stress-` views was slower than with merge joins on (with the new statistics in both cases). Run them before any later change to these settings; that is how the leaderboard was missed.

Causes in the SQL, now in the guide, the marked ones also named by the slow warning when they are in the query:

- Everyone's records two associations away: read each list once, join the pairs with their records in one step, carry ids and dates only, and look up names and subjects for the rows shown (0.8 to 0.4 s).
- (named) `array_agg(... order by ...)` or `distinct on` over every record.
- (named) `row_number() over (order by ...)` before the limit.
- (named) `coalesce()` around a column in a filter: 1.66 instead of 0.41 s.
- (named) `count(*) over ()`.
- A list that checks every record anyway gives back the total too. Postgres has 8 helper processes by default; two such queries at once compete for them, and each then takes twice as long.
- A search sorted by newest: find the matches first, then sort (0.71 to 0.20 s when nobody matches).

Found on the way and fixed: test renders sorted dates by the name of the weekday, and `run_view_query` repeated the old time of a kept result.

### Rounds 13 to 17 (2026-12-29): opening, building, tokens

Goal, in this order: how soon a view opens, how fast an AI builds it, how many tokens that takes. A view stays blank until the slowest query it waits for has answered (all but `{ hold: false }`), so that query's time is the opening time: best of three, no kept results, one view at a time, on the same Mac and server. Round 8's views were saved again and timed on 2026-12-29, before the two database fixes below.

| | Round 8 | Newest build of each view |
|---|---|---|
| Opening, average | 87 ms | 37 ms |
| Opening, slowest | 331 ms (Revenue by industry) | 77 ms (Pipeline by stage) |
| Building, average | 105 s | 54 s |
| Tokens written, average | 11,900 | 6,600 |
| Tokens read for the build (without the subagent's own start) | 103,000 | 50,000 |

Not one round: 8 views are from round 14, 3 from 15 (Opened but not called, Email results, Won deals by month), 2 from 16 (Revenue by industry, Lead sources) and 1 from 17 (Deals going quiet). Each round changed the guide a little. One build per view and round, and the same view differs by tens of seconds between builds: Email results took 53 s in round 14 and 77 s in 15. Part of the faster opening is that three reports now open on the last 30 days instead of 12 months; at 12 months Revenue by industry still takes 0.36 s, Lead sources 0.25 s.

What changed:

- One guide call instead of three: `api/src/view-quick-guide.ts` with the columns of the objects named, about 24,000 characters instead of 120,000. The old overview is topic `workflow`.
- `create_view` and `save_view_draft` answer with a look at the saved view (`api/src/view-check.ts`): opening time, query times, errors and layout at four screen sizes. It was a call for each before.
- `try_view_query` takes up to 8 queries and gives back 10 rows.
- **A datetime column compared with a date read the whole table** (`sent_at >= :since::date`): Postgres does not run that comparison before the row access rules. `api/src/view-dates.ts` turns the date into a datetime before the query runs. A month of email 131 to 19 ms, a month of new contacts 170 to 15. Same rows in two time zones.
- `parallel_tuple_cost` 0.01 for view queries: the number of groups is guessed too high, and Postgres then used one process. A year of email 234 to 137 ms. None of the 67 combinations of the `stress-` views got slower (`stress-` queries do not compare with dates, so they do not test the change above).

Still slow: "contacted before, longest ago" over deals (0.45 to 0.55 s), and Deals going quiet takes the longest to build (87 s; 145 s in round 8).

## The faster queries

### Call list, rows

```sql
with near as materialized (select n.id, n.name, n.phone, n.job_title, n.address_city, n.stage, n.created_at from (select pc_0010_id as id, name, phone, job_title, address_city, owner, lifecycle_stage, lifecycle_stage__label as stage, created_at from contacts order by created_at desc limit 5000) n where n.owner = :owner and n.lifecycle_stage in ('lead', 'mql', 'sql') and n.phone is not null order by n.created_at desc limit 100), p as materialized (select * from near where (select count(*) from near) = 100 union all select f.* from (select pc_0010_id as id, name, phone, job_title, address_city, lifecycle_stage__label as stage, created_at from contacts where owner = :owner and lifecycle_stage in ('lead', 'mql', 'sql') and phone is not null order by created_at desc limit 100) f where (select count(*) from near) < 100) select p.*, (select max(k.started_at) from associations a join calls k on k.pc_0030_id = a.other_record_id where a.object = 'contacts' and a.other_object = 'calls' and a.record_id = p.id) as last_call from p order by p.created_at desc
```

### Revenue by industry, rows

```sql
with w as materialized (select d.pc_0012_id as id, d.amount_base from deals d join property_options o on o.object_type_id = 'pc_0012' and o.property = 'stage' and o.api_value = d.stage and o.is_won where d.close_date >= (now() - make_interval(days => :days::int))::date), x as (select w.id, w.amount_base, min(a.other_record_id) as company from w join associations a on a.record_id = w.id and a.object_type_id = 'pc_0012' and a.other_object_type_id = 'pc_0011' group by w.id, w.amount_base) select coalesce(c.industry, 'none') as id, coalesce(c.industry, 'No industry') as industry, count(distinct c.pc_0011_id) as companies, count(*) as deals, sum(x.amount_base) as value from x join companies c on c.pc_0011_id = x.company group by c.industry order by 5 desc nulls last
```

### Email results, all three (the page splits on part and works out the percentages)

```sql
with g as materialized (select date_trunc('month', sent_at) as m, subject, count(*) as sent, count(delivered_at) as delivered, count(first_opened_at) as opened from emails where direction = 'outbound' and sent_at >= now() - make_interval(days => :days::int) group by 1, 2)
select 'totals' as part, null as key, coalesce(sum(sent), 0)::bigint as sent, coalesce(sum(delivered), 0)::bigint as delivered, coalesce(sum(opened), 0)::bigint as opened from g
union all (select 'month', to_char(m, 'YYYY-MM'), sum(sent)::bigint, sum(delivered)::bigint, sum(opened)::bigint from g group by m order by m)
union all (select 'subject', subject, sum(sent)::bigint, sum(delivered)::bigint, sum(opened)::bigint from g group by subject order by 3 desc, 2 limit 50)
```

### Lead sources, rows (the page adds up the totals)

```sql
with g as materialized (select contact_source, count(*) as contacts, count(*) filter (where lifecycle_stage = 'customer') as customers from contacts where created_at >= now() - make_interval(days => :days::int) group by contact_source)
select coalesce(g.contact_source, 'none') as id, coalesce(o.label, 'No source') as source, g.contacts, g.customers, g.customers::numeric / nullif(g.contacts, 0) as rate from g left join property_options o on o.object_type_id = 'pc_0010' and o.property = 'contact_source' and o.api_value = g.contact_source order by 3 desc
```

### Won by month, all three (the page splits on part)

```sql
with g as materialized (select date_trunc('month', close_date) as m, owner, count(*) as deals, sum(amount_base) as value, count(amount_base) as valued from deals where stage = any (array(select api_value from property_options where object_type_id = 'pc_0012' and property = 'stage' and is_won)) and close_date between (now() - make_interval(days => :days::int))::date and now()::date group by 1, 2)
select 'totals' as part, null as key, null as label, coalesce(sum(deals), 0)::bigint as deals, sum(value) as value, sum(value) / nullif(sum(valued), 0) as average from g
union all (select 'month', to_char(m, 'YYYY-MM'), null, sum(deals)::bigint, sum(value), null from g group by m order by m)
union all (select 'owner', g.owner, o.label, g.deals, g.value, null from (select owner, sum(deals)::bigint as deals, sum(value) as value from g group by owner) g left join property_options o on o.object_type_id = 'pc_0012' and o.property = 'owner' and o.api_value = g.owner order by g.value desc nulls last)
```

### Pipeline, chart and totals (average = sum of value / sum of valued)

```sql
with g as materialized (select stage, count(*) as deals, sum(amount_base) as value, count(amount_base) as valued from deals group by stage)
select coalesce(o.label, g.stage) as stage, g.deals, g.value, g.valued from g left join property_options o on o.object_type_id = 'pc_0012' and o.property = 'stage' and o.api_value = g.stage where not coalesce(o.is_closed, false) order by o.display_order
```

### Pipeline, rows without the company

```sql
with d as materialized (select pc_0012_id as id, name, stage, amount, currency, close_date, owner, amount_base from deals where (stage is null or stage <> all (array(select api_value from property_options where object_type_id = 'pc_0012' and property = 'stage' and is_closed))) order by amount_base desc nulls last, pc_0012_id limit 50) select d.id, d.name, s.label as stage, d.amount, d.currency as amount_currency, d.close_date, w.label as owner from d left join property_options s on s.object_type_id = 'pc_0012' and s.property = 'stage' and s.api_value = d.stage left join property_options w on w.object_type_id = 'pc_0012' and w.property = 'owner' and w.api_value = d.owner order by d.amount_base desc nulls last, d.id
```

### Stale deals, rows

```sql
with i as materialized (select d.pc_0012_id as id, d.amount_base from deals d where d.owner = :owner and d.close_date < now()::date and coalesce(d.stage, '') <> all (array(select o.api_value from property_options o where o.object_type_id = 'pc_0012' and o.property = 'stage' and o.is_closed)) order by d.amount_base desc nulls last limit 50), c as materialized (select i.id, (select ct.pc_0010_id from associations a join contacts ct on ct.pc_0010_id = a.other_record_id where a.object = 'deals' and a.other_object = 'contacts' and a.record_id = i.id limit 1) as contact from i) select c.id, d.name, d.stage__label as stage, d.amount, d.currency as amount_currency, d.close_date, (select max(k.started_at) from associations a join calls k on k.pc_0030_id = a.other_record_id where a.object = 'contacts' and a.other_object = 'calls' and a.record_id = c.contact) as last_contact from c join deals d on d.pc_0012_id = c.id order by d.amount desc nulls last
```
