# Stress test, 2026-11-26

Live CRM (crm.profitpad.com, `profitpad_crm_db`) on the e2-standard-2 server (2 vCPU, 8 GB, 100 GB disk), which also runs the defense CRM, ERPNext and n8n.

## Data loaded

| What | Rows | Load speed (all triggers on) |
|---|---|---|
| Companies | 200,000 | 1,300 to 1,600 rows/s |
| Contacts | 1,000,000 | 1,100 rows/s at first, 700 rows/s by the end |
| Deals | 300,000 | 1,200 to 1,800 rows/s |
| Associations | 1,600,000 (contact to company, deal to company, deal to contact) | about 2,400 associations/s |
| History rows written | 22.3 million | |

Total load time about 50 minutes. Database grew from 28 MB to 6.5 GB (record_history 4.3 GB of it); disk 53 GB to 60 GB. Records are tagged `created_by = 'system:stress_test'`, history `source = 'stress_test'`. The calculation worker kept its queue near zero throughout. Backup taken first: `backups/profitpad_crm_db_pre_stress_20261126_204643.dump`.

## Single user, through the API (median of 5)

| Action | Time |
|---|---|
| Record page (record, associations, history) | 150 ms |
| Companies table (200k) | 350 ms |
| Deals table (300k) | 530 ms |
| Home page counts | 1.1 s |
| Contacts table, newest first | 1.6 s |
| Contacts table, saved view (sorted by phone) | 2.0 s |
| Contacts search "smith" | 10.6 s |
| Sidebar global search | 7 to 11 s |

## Concurrent users (mixed actions, 0.5 to 2 s think time, 90 s)

| Users | p50 | p95 | Errors |
|---|---|---|---|
| 5 | 1.8 s | 10.7 s | 8 of 49 (504 on every search) |
| 10 | 10.8 s | 25.3 s | 10 of 63 |
| 20 | 24.4 s | 55.7 s | 15 of 69, record pages up to 55 s |

CPU was the limit: load average 9.4, Postgres on both cores. Memory never ran short (about 4.8 GB free throughout).

## Causes, in order of impact

1. **Every list request also runs a full `count(*)`** (`searchRecords` in `api/src/records.ts`), and the home page asks for counts of every object. At 1M rows that is a scan per page load, run in parallel with the page query on 2 cores.
2. **Contact search can't use an index**: email and phone are matched with `ilike` inside `jsonb_array_elements` (`multiMatch` in `api/src/search.ts`), plus `concat_ws(first, last) ilike` and `first_name`/`last_name ilike`, none of them indexed. About 4.4 s of CPU per query, twice per search (page and count).
3. **`order by ... desc nulls last` never matches a plain index** (`compileSearch`), so "newest first" sorts all 1M rows (820 ms) instead of reading the `created_at` index (a few ms). The same for every sort on an indexed column.
4. **Saved views sort by unindexed columns**: "All contacts" sorts by phone (a jsonb expression), "All companies" by name (only a trigram index).
5. **The API has 10 DB connections** (`PGPOOL_MAX`, `api/src/db.ts`) and each search uses 2, so a few slow searches make record pages wait. That is why 150 ms pages took up to 55 s.
6. **Postgres runs default settings**: `shared_buffers` 128 MB, `work_mem` 4 MB (the offset-10000 page sort spilled to disk).
7. **Bug: the `db` container has Docker's default 64 MB `/dev/shm`** (no `shm_size` in `deploy/install/docker-compose.yml`). VACUUM of the contacts and history tables failed with "could not resize shared memory segment ... No space left on device"; parallel queries can fail the same way.

## Fixes worth making

- Counts: cap them (count up to 10,001 and show "10,000+"), or use the planner estimate for unfiltered tables, and cache the home page counts.
- Search: a trigram index on a generated text column holding all emails, phones and "first last" (or `pg_trgm` GIN indexes per column), and search that one column.
- Sorting: emit `desc` without `nulls last` for not-null columns, or create the indexes `desc nulls last`; add btree indexes for commonly sorted columns (name, last_name, and the primary email/phone expressions).
- Keyset pagination instead of `offset` for deep pages.
- Compose: `shm_size: 1g` on `db`; Postgres settings for 8 GB (shared_buffers 1 to 2 GB, effective_cache_size 4 GB, work_mem 16 MB, and random_page_cost 1.1 if the disk is SSD-backed, which is not checked yet).
- A statement timeout on the search route shorter than the proxy's, so abandoned searches stop using CPU.

## Scripts

`run_load.sh` and `load_*.sql` (loading), `sql_bench.py` with `bench.sql`, `http_bench.py` (single and concurrent), `monitor.sh`, `cleanup.sql` (removes all stress data; not run). Raw output: `sql_bench_results.txt`, `http_single_results.txt`, `http_concurrent_results.txt`, `load.log`, `monitor.log`.

## Contact search experiment, 2026-11-27

Tried on the loaded data, then removed (the schema is back as it was). Server-side times, warm.

| Search | Today (page + count) | Expression index | Stored search column + trigram index |
|---|---|---|---|
| "smith" (20,000 matches), page | 4.4 s | 50 to 500 ms | **10 ms** |
| "smith", count | 5.5 s | 440 ms | **180 ms** (15 ms capped at 1,000) |
| "sarah smith" (504 matches) | about 4.4 s | 16 ms to 2.5 s, depends on plan | **17 ms** |
| "sarah", 8 results (sidebar) | about 4.4 s | 8 to 500 ms | **3 ms** |
| "wright.77" (rare), page | 1.9 s | 7 ms | **4 ms** |
| phone digits "6135550" | slow (full scan) | 5 ms | **5 ms** |
| "sm" (two letters) | slow (full scan) | 50 ms to 16 s | **13 ms** |
| "smith", sorted by last name | | | 215 ms |

What worked: one `text` column per object, generated and stored, holding name, first name, last name, "first last", every email, every phone and its digits, joined with a separator character so a query never matches across two fields. A `gin_trgm_ops` index on it, and search becomes `search_text ilike '%query%'`. Building it on 1M contacts took under 2 minutes (column plus index); the index was 76 MB.

The plain expression index (no stored column) was unreliable: the planner sometimes walks the `created_at` index and evaluates the expression on every row (2 to 3 s), and forcing the index scan instead is slow for very common terms (16 s for "sm").

Scripts: `search_index_try.sql`, `search_column_try.sql`, `search_bench*.sql`; output in `search_bench_results.txt`.

## Sizing answer (estimates from this test)

Today's code, at 1.5M records: about 3 CPU-seconds per user action in the test mix. A real user doing about 4 actions a minute keeps about 0.2 of a core busy, so at 60% CPU: 2 vCPU about 5 users, 4 vCPU about 10, 8 vCPU about 20 to 25, and 50 users about 16 vCPU. More cores do not make one search faster: each search would still take 7 to 11 s.

With the search column, capped counts and index-friendly sorting, the slow actions drop to tens of milliseconds, and 50 users should fit on 4 vCPU and 16 GB. That needs re-testing once the fixes are in.

## Fixes, 2026-11-27 (in the code, not released)

- **Search column** (migration `0144_search_text.sql`): every object table gets `row_search_text`, a stored generated column of its search properties (names, "first last", every email, every phone and its digits, separated so a query never matches across fields) with a trigram index. `meta.rebuild_search_text` keeps it in step when search properties change, a searched property is archived, unarchived or converted, and for new objects. The API (`compileSearch`) uses it when it holds exactly the properties the caller may search, and falls back to the old per-property match otherwise (a hidden property, an older table). Changing search properties rewrites the table, so those API calls get a 15 minute statement timeout.
- **Capped counts**: searches count up to 10,000 (`total_capped: true` beyond that; the table shows "10,000+"). The home page asks for `exact_total`.
- **Sorts**: created_at, updated_at (as row_updated_at) and the record id sort without `nulls last`, so their indexes serve the sort. A btree index on `name` (active records) for every object.
- **Pool**: 20 connections by default (`PGPOOL_MAX`). The API already had a 30 s statement timeout.
- **Compose**: `shm_size: 1g`, and Postgres memory settings from `.env` (`PCRM_PG_*`, defaults for a 2 to 4 GB server).
- History and the accepted-quote lock ignore `row_search_text`.

Checks: API typecheck, 197 API tests (3 new), web build, SQL suite with the new `035_search_text.sql`.

### The fixed queries on the live data

Migration 0144 and these queries ran in one transaction that was rolled back (`bench_after.py`, output in `bench_after_results.txt`). Server-side, median of 3.

| Query | Before | After |
|---|---|---|
| Contacts newest first, page | 820 ms | under 1 ms |
| Contacts newest first, offset 5,000 | 1.9 s (offset 10,000) | 15 ms |
| Contacts recently updated, page | | 110 ms |
| Contacts count (every table page) | 200 ms | 6 ms (capped) |
| Contacts count, exact (home page) | 200 ms | 300 ms |
| Search "smith", page + count | 4.4 s + 4.2 to 5.5 s | 7 ms + 41 ms |
| Search "sarah smith", page + count | about 4.4 s each | 17 ms + 18 ms |
| Sidebar "sarah" (5 results + count) | 7 to 11 s through the API | 1 ms + 51 ms |
| Rare term, page + count | 1.9 s | 3 ms + 2 ms |
| Phone number with punctuation | full scan | 11 ms |
| Filter owner and stage, count | | 174 ms (capped) |
| Companies by name, page | 80 to 270 ms | under 1 ms |
| Companies search "acme", page + count | | 1 ms + 25 ms |
| Deals newest first, page + count | | under 1 ms + 4 ms |
| Contacts sorted by phone, page | 1.2 s | 1.3 s (unchanged) |

Still slow: sorting by a column with no index, such as phone (the "All contacts" view has sorted by phone since it was changed on 2026-11-25). The concurrent-user test needs the fixed API deployed, so it has not been re-run; the README sizing table still describes the code as it is released.

## Before the next round, 2026-11-27

- **Vacuum**: `vacuum (analyze)` on contacts, companies, deals, associations and record_history (4 s, 1 s, 1 s, 0 s, 8 s), now that `/dev/shm` is 1 GB. Every page is marked all-visible again after migration 0144 rewrote the tables.
- **"All contacts"** (ui.views id 1) sorts by created_at, newest first, instead of phone (1.3 s to under 1 ms per page).
- **Filters on associated records** (`compileAssociationFilter`, not released): read `crm.pc_0005` directly, one subquery per direction the pair's labels allow (looked up per request in `filterAssociationContext`; both directions when labels run both ways), instead of the two-way `associations_both` view, whose row estimate made Postgres gather every match before sorting. Contacts whose company's industry contains "software" (100,530 match): page 1.8 s to 50 to 140 ms; capped count about 1 s before, 0.5 to 2 s after (it scans the matching companies, then the association index; times varied with the server's load). Few matches: page and count under 80 ms. No match: about 200 ms each.
- The association column on the contacts table (the query the API sends) takes 2 to 3 ms; the 600 ms in `bench.sql` came from that test query's `in (subquery)` form.

## Round 2 through the site, 2026-11-27 (v0.2.42 + migration 0145)

Same data (1.5M records), same `http_bench.py` (the default contacts view now sorts newest first, and a filter on the associated company's industry was added to the mix). Temporary key `stress-test-2`, revoked afterwards.

**Found and fixed on the way: row-level security kept the API off the search index.** pc_api is a member of pc_view_reader, so the custom-view policy applied to the API too, and Postgres will not use an index for `ilike` (not leakproof) ahead of a policy check. My earlier database benchmarks ran as the table owner, which skips row-level security, so they missed it. Migration `0145_api_rls_policy.sql` gives pc_api a plain `true` policy on every object table (`api_all`; the API already read every row and applies record access itself; custom views keep their own policy). Applied to the live database before these runs; not yet released (the defense CRM does not have it).

### One user at a time (median of 5)

| Action | Round 1 | Round 2 |
|---|---|---|
| Home page counts | 1.1 s | 80 ms |
| Contacts table, default view | 2.0 s | 69 ms |
| Contacts table, newest first | 1.6 s | 62 ms |
| Companies / deals tables | 350 / 530 ms | 58 / 57 ms |
| Record pages | 150 ms | 146 to 161 ms |
| Contacts search "smith" | 10.6 s | 164 ms |
| Contacts search, rare term | | 66 ms |
| Sidebar search "sarah" | 7 to 11 s | 423 ms |
| Sidebar search "acme" | | 2.4 s (contacts: no match, see below) |
| Filter: owner and stage | | 128 ms |
| Filter: company industry contains "software" (100k matches) | | 1.6 s |

### Users at once (0.5 to 2 s think time, 90 s each)

| Simulated users | Actions/s | p50 | p95 | Errors |
|---|---|---|---|---|
| 5 | 3.3 | 145 ms | 1.6 s | 0 |
| 10 | 5.5 | 161 ms | 2.8 s | 0 |
| 20 | 8.4 | 170 ms | 5.1 s | 0 |
| 50 | 6.5 | 3.9 s | 21 s | 0 |

Round 1 for comparison: 5 users p95 10.7 s with 504s on every search; 20 users p50 24 s.

Up to 20 simulated users, tables, record pages and contact search stayed under about 0.3 s at p50; the p95 came from the company industry filter (2 to 16 s) and sidebar search (0.5 to 3.7 s). At 50 simulated users the database used both cores fully (load average about 17) and everything slowed; memory stayed at about 3.8 GB available. No request failed at any level.

A simulated user here acts every 0.5 to 2 s. A person working in the CRM acts about every 15 s, so 3.3 actions a second (the 5-user run) is about 50 people working at once. That is an estimate from the action rate, not a test with real people.

### Still slow, fixed in the code (not released)

- **Searches with no or few matches** ("acme" in contacts: 4.4 s). Postgres guesses thousands of matches and walks the whole table in sort order. `searchRecords` now counts first (through the index, about 1 ms here): no matches, no page query; up to 1,000, it fetches exactly those and sorts them (49 ms for "sarah smith", 7 ms for a rare term, measured as pc_api); more, the usual query.

### Still slow, not fixed

- **Filter on an associated record's property matching many records** (100k contacts): 1.6 s alone, the main cost under load. The capped count scans the matching companies and their associations.

## Exact counts again, 2026-11-27 (in the code, not released)

The user preferred real totals to "10,000+", so the cap is gone (`total_capped` and `exact_total` removed; the web app shows plain numbers again). Searches and filters still avoid the slow plans: a probe for up to 1,001 matching ids runs alongside the exact count, and decides the page query (none: no query; up to 1,000: fetch those ids and sort; more: the usual query).

Exact counts on the live data, as pc_api (median of 3): contacts table 107 ms, companies 21 ms, deals 36 ms, search "smith" (20k) 139 ms, "sarah" (25k) 167 ms, two letters "sm" 2.1 s, owner + stage 124 ms, company industry contains "software" (100k) 1.6 s. Probes: "acme" (no match) under 1 ms, "smith" 18 ms.

## Text filter indexes, 2026-11-27 (in the code, not released)

Migration `0146_text_filter_indexes.sql`: a trigram index (`pci_<id>_trgm`) on every single-line text property (about 110, most on small tables; multi-line text such as email and note bodies is left out). `meta._apply_property_rules` adds it for new properties, keeps it when other settings change, and drops it when a property stops being single-line. Test `db/tests/037_text_filter_indexes.sql`.

Measured on live as pc_api with the first and last name indexes built inside a rolled-back transaction (each built in about 2 s on 1M contacts):

| Filter | Count before | Count after | Probe after |
|---|---|---|---|
| First name starts with "chris", case-sensitive (no matches) | 454 ms | 41 ms | 73 ms |
| First name starts with "Chris", case-sensitive | 468 ms | 48 ms | |
| First name contains "chris", ignoring case | 836 ms | 58 ms | |
| Last name contains "zzq" (no matches) | 793 ms | under 1 ms | under 1 ms |
| Last name ends with "son" | 694 ms | 200 ms | |

The no-match page query on its own stays slow (1.5 to 2.2 s: Postgres still walks contacts in date order), but the API's probe (in the code alongside) skips it when nothing matches, so the case-sensitive "chris" filter goes from about 1.8 s to about 0.1 s.

## Round 3 through the site, 2026-11-27 (v0.2.43)

Exact counts, the no-match probe, the API row-level security policy (0145) and text filter indexes (0146), all released. Same data and `http_bench.py`, plus a case-sensitive "first name starts with chris" filter. Temporary key `stress-test-3`, revoked afterwards (401 confirmed).

### One user at a time (median of 5)

| Action | Round 2 | Round 3 |
|---|---|---|
| Contacts table, newest first | 62 ms | 196 ms (exact count of 1M) |
| Contacts table, default view | 69 ms | 192 ms |
| Home page counts | 80 ms | 209 ms |
| Companies / deals tables | 58 / 57 ms | 56 / 126 ms |
| Record pages | 146 to 161 ms | 225 to 237 ms |
| Contacts search "smith" | 164 ms | 203 ms |
| Contacts search, rare term | 66 ms | 71 ms |
| Sidebar search "acme" | 2.4 s | 133 ms |
| Sidebar search "sarah" | 423 ms | 206 ms |
| First name starts with "chris", case-sensitive | about 1.8 s (before) | 133 ms |
| Owner and stage filter | 128 ms | 191 ms |
| Company industry contains "software" | 1.6 s | 2.2 s |

### Users at once (90 s each)

| Simulated users | Actions/s | p50 | p95 | Errors | Round 2 p50 / p95 |
|---|---|---|---|---|---|
| 5 | 2.9 | 248 ms | 2.5 s | 0 | 145 ms / 1.6 s |
| 10 | 4.8 | 309 ms | 3.3 s | 0 | 161 ms / 2.8 s |
| 20 | 6.4 | 769 ms | 2.5 s | 0 | 170 ms / 5.1 s |
| 50 | 5.7 | 4.3 s | 18.9 s | 0 | 3.9 s / 21 s |

Load average peaked at about 17 at 50 users (both cores busy), memory stayed at about 3.8 GB available, no request failed.

**What changed:** searches with no or few matches and the case-sensitive name filter are now fast, but every table load counts all its records exactly again (about 100 ms of database time for 1M contacts, more when the server is busy). Under load that extra work shows: the server handled fewer actions a second at 20 users (6.4 against 8.4) and the median rose. The company industry filter (2 to 27 s under load) is still the slowest action.

Ways to win that back without capping: keep a running count per object (updated by triggers, or refreshed every few seconds) for unfiltered tables and the home page, and make filters on associated records cheaper.

## Cached counts, and slow writes found on the way, 2026-11-27 (in the code, not released)

**Cached record counts** (migration `0147_record_counts.sql`, test `038_record_counts.sql`): each object table keeps a running count per status (`meta.record_counts` plus per-statement deltas from statement-level triggers, folded in by the API every 30 s). The API uses it for an unfiltered table the caller can read in full; anything filtered or record-restricted is still counted with count(*). Reading it takes 0.5 ms (count(*) of 1M contacts: about 100 ms). The triggers add about 1 ms per insert statement of 2,000 rows.

**Writes were slow** (found while timing the triggers): every insert or edit of any record spent about 190 ms per row in `meta._enqueue_calcs` (the after_write trigger's calculation queueing), looking up the record's associations in crm.pc_0005. Inside the trigger, its static query took 160 to 190 ms per lookup; the same query through `EXECUTE ... USING` took 0.5 ms, and outside a trigger both were fast. It only shows with many associations (1.6M here), which is why the first round's load, done before the associations existed, ran at about 1,100 rows a second. Migration `0148_enqueue_calcs_dynamic.sql` runs the query through EXECUTE: 200 inserts went from about 39 s (194 ms each) to 0.3 s in that trigger, and 2,000 inserts with history on take 2.8 s (about 1.4 ms each). A single-row edit takes about 2 ms.

All measured on live inside rolled-back transactions.

## Round 4 through the site, 2026-11-27 (v0.2.44)

Cached record counts (0147) and the faster write trigger (0148) released. Searches sent as QUERY, like the web app. New in the mix: editing a stress-test contact's job title (10% of actions; only stress-test contacts, checked afterwards). Temporary key `stress-test-4`, revoked afterwards (401 confirmed). `cleanup.sql` now also removes the history these edits wrote.

### One user at a time (median of 5)

| Action | Round 3 | Round 4 |
|---|---|---|
| Contacts table, newest first | 196 ms | 54 ms |
| Contacts table, default view | 192 ms | 82 ms |
| Companies / deals tables | 56 / 126 ms | 45 / 47 ms |
| Home page counts | 209 ms | 155 ms |
| Edit a contact | | 88 ms |
| Contacts search "smith" | 203 ms | 188 ms |
| Sidebar search "acme" / "sarah" | 133 / 206 ms | 106 / 182 ms |
| First name starts with "chris", case-sensitive | 133 ms | 193 ms |
| Record pages | 225 to 237 ms | 239 to 242 ms |
| Company industry contains "software" | 2.2 s | 2.5 s |

### Users at once (90 s each)

| Simulated users | Actions/s | p50 | p95 | Errors | Round 3 p50 (actions/s) |
|---|---|---|---|---|---|
| 5 | 2.8 | 171 ms | 2.9 s | 0 | 248 ms (2.9) |
| 10 | 4.5 | 188 ms | 2.0 s | 0 | 309 ms (4.8) |
| 20 | 8.0 | 249 ms | 2.0 s | 0 | 769 ms (6.4) |
| 50 | 6.9 | 3.8 s | 17.7 s | 0 | 4.3 s (5.7) |

The first 20 and 50-user runs were thrown away: the test script picked contacts to edit with a heavy search from every simulated user at once, those searches failed and the threads stopped. It now picks them once before starting.

Throughput at 20 users is back to round 2's level (8.0 against 8.4 actions a second) with exact counts and edits in the mix. Edits stay at 85 to 176 ms (p50) up to 20 users. At 50 users both cores were busy (load average about 17.7), memory stayed at about 3.8 GB available, no request failed.

The one slow action left is the filter on an associated company's property matching many contacts (2.5 s alone, 21 s at p50 with 20 users). It takes CPU from everything else under load.

## Round 5, a Medium server and a real-paced ramp, 2026-11-28 (v0.2.57)

The server was resized to a Google Cloud e2-standard-4 (4 vCPU, 16 GB). For the test the defense CRM was stopped, so this was the only CRM on the server (ERPNext and n8n stayed up but were idle), and Postgres got the installer's 16 GB row (shared_buffers 4GB, effective_cache_size 12GB, work_mem 32MB, maintenance_work_mem 1GB). Same data as rounds 1 to 4 (1M contacts, 200k companies, 300k deals, 1.6M associations). Temporary key `stress-test-5`, revoked afterwards (401 confirmed).

New in `http_bench.py`: `ramp`. Earlier rounds simulated a few very fast users (an action every 0.5 to 2 s). A ramp user acts every 10 to 20 s (about 15 s on average, the README's definition of a concurrent user), first actions spread over one think period, 30 s of warm-up not counted, 150 s measured per step. It stops at the first step where p95 passes 2 s or more than 1% of actions fail. Raw output: `http_ramp_results_4vcpu.txt`, `http_single_results_4vcpu.txt`, `monitor.log`.

### One user at a time (median of 5)

| Action | Round 4 (2 vCPU) | Round 5 (4 vCPU) |
|---|---|---|
| Contacts table, newest first | 54 ms | 69 ms |
| Contacts table, default view | 82 ms | 74 ms |
| Companies / deals tables | 45 / 47 ms | 71 / 52 ms |
| Home page counts | 155 ms | 58 ms |
| Edit a contact | 88 ms | 69 ms |
| Contacts search "smith" | 188 ms | 123 ms |
| Sidebar search "acme" / "sarah" | 106 / 182 ms | 99 / 193 ms |
| First name starts with "chris", case-sensitive | 193 ms | 162 ms |
| Record pages | 239 to 242 ms | 230 to 252 ms |
| Company industry contains "software" | 2.5 s | 933 ms |

One user sees little difference apart from the slow association filter: most actions are bound by round trips, not CPU.

### Real-paced users

| Users | Actions/s | p50 | p95 | Max | Errors |
|---|---|---|---|---|---|
| 50 | 2.9 | 148 ms | 336 ms | 1.7 s | 0 |
| 100 | 5.9 | 142 ms | 337 ms | 1.8 s | 0 |
| 150 | 8.8 | 141 ms | 327 ms | 1.8 s | 0 |
| 200 | 11.7 | 141 ms | 337 ms | 2.1 s | 0 |
| 300 | 17.7 | 143 ms | 373 ms | 3.1 s | 0 |
| 400 | 23.3 | 157 ms | 834 ms | 7.0 s | 0 |
| 500 | 27.5 | 392 ms | 5.0 s | 13.4 s | 0 |

Up to 300 users the times barely move. At 400 the p95 more than doubles (the company industry filter reaches 5 s at p95, sidebar and contact searches about 0.7 s) but every other action stays under 350 ms at p95. At 500 everything queues: tables and record pages reach 1.6 to 5.6 s at p95, the industry filter 11 s. No request failed at any step.

**The limit is the database's CPU.** At 400 users `pc-db` used 240 to 345% of the 400% available (load average about 6); the API container stayed at 10 to 15%, and memory never mattered (11.6 GB or more available throughout, no swap). At 500 the load average reached 17.

**Sizing:** a Medium server meets the "p95 under 2 s" bar at 400 real-paced users and fails at 500. The README's Medium row says 300, leaving headroom for background work (list refreshes, campaign sends, imports, the slow association filter), none of which ran during the test. The 2 vCPU Base row has not been ramped this way; its 50 users is still worked out from round 4's actions per second.

After the test the defense CRM was started again and both installs set to the installer's 8 GB row (shared_buffers 2GB, effective_cache_size 6GB, work_mem 32MB, maintenance_work_mem 512MB), which is what two installs on a 16 GB server get. Earlier `.env` copies are in `.env.bak-*` in each install folder.

## Round 6, hosting.com's Linux VPS 8GB with activities and custom views, 2026-12-27 (v0.4.1)

devcrm.profitpad.com: unmanaged hosting.com VPS, 4 vCPU, 8 GB, 160 GB NVMe, no swap, Debian 13, the only CRM on it. Postgres on the installer's 8 GB row. The simulated users ran on a Mac over the internet, so times include that trip.

Data: 1M contacts, 200k companies, 300k deals, and for the first time activities: 500k emails, 250k texts, 250k calls and meetings, 200k tasks, 1M landing page views; 3.05M associations. Database 14 GB (record history 8.2 GB). The load took about 66 minutes, one failed batch included. The data, 6 placeholder users, 14 custom views and the landing page were kept on devcrm. The temporary key was revoked afterwards (401 confirmed).

Raw output: `http_single_results_hostingcom.txt`, `http_ramp_results_hostingcom.txt`, `http_ramp_results_hostingcom_full.txt`, `http_ramp_results_hostingcom_full_no_slow_lookups.txt`.

### Same mix as round 5

| Users | p95, round 5 (4 vCPU, 16 GB) | p95, hosting.com (4 vCPU, 8 GB) | p50 | Max | Errors |
|---|---|---|---|---|---|
| 50 | 336 ms | 570 ms | 232 ms | 1.1 s | 0 |
| 100 | 337 ms | 533 ms | 230 ms | 1.1 s | 0 |
| 150 | 327 ms | 561 ms | 228 ms | 1.2 s | 0 |
| 200 | 337 ms | 610 ms | 238 ms | 1.3 s | 0 |
| 300 | 373 ms | 564 ms | 234 ms | 1.5 s | 0 |
| 400 | 834 ms | 604 ms | 242 ms | 2.1 s | 0 |
| 500 | 5.0 s | 801 ms | 263 ms | 4.3 s | 0 |

Not a pure server comparison: the CRM version, the data and the distance to the server differ.

### The whole CRM (`PCRM_MIX=full`)

Eight pages could not load even with one user, so they were left out of every step: the built-in Prospecting page and the custom views Revenue by industry, My day, Call list, Deals going quiet, Opened but not called, My recent meetings and Company finder. Each passed the 10 second limit for view queries.

| Users | p50 | p95 | Errors | p95 without My pipeline and Pipeline by stage | Errors |
|---|---|---|---|---|---|
| 50 | 264 ms | 1.8 s | 0 | not run | |
| 100 | 261 ms | 1.8 s | 3 of 951 | not run | |
| 150 | 306 ms | 2.5 s, stopped | 19 of 1,419 | 1.7 s | 0 |
| 200 | | | | 1.3 s | 0 |
| 300 | | | | 5.2 s, stopped | 0 |

All 22 errors were view queries over the 10 second limit: 21 on My pipeline, 1 on Pipeline by stage. Both use the lookup described below. The second set of columns leaves those two out as well, to see what the server holds without that fault.

**The limit is the database's CPU** (about 385% of 400% in the last two steps). Lowest free memory was 3.2 GB; no swap, nothing killed.

**Landing page traffic was hardly tested.** In the first full ramp 622 of 675 visits got 429: the script sent 90 a minute, and `web/Caddyfile` allows one address 30 requests a minute on `/v1/public/*`, 3 of which go to each visit. The default is now 9 a minute; the last ramp ran with that, 22 visits a step, no errors.

### Findings

1. **`view_data.associations` cannot use its index when filtered by object name.** Views filter with `a.object = 'contacts'`, which is `meta.pc_0001.api_name`, joined on. The indexes `pc_0005_from_idx` and `pc_0005_to_idx` start with the object type id, which the planner does not know at that point, so the `to_id` side reads the whole 3M-row unique index for every record looked up. One lookup as `pc_view_reader`: 1,332 ms. The same with `object_type_id = 'pc_0010'` and `other_object_type_id = 'pc_0030'`: 0.2 ms, and My day's rows went from over 10 s to 107 ms. Not fixed. To try: indexes starting with `from_id` and `to_id`, or translating the names to ids before planning. The seven failing custom views and Prospecting all use this lookup; only My day's query was timed with ids, and Revenue by industry joins every deal's association at once, so it may need more than this.
2. **Calculations take hours to catch up after a bulk load.** `meta.expand_calc_chains(5000)` runs every 30 s, about 12 hours for this load. It was drained by hand with batches of 1M before the test.
3. **One large transaction can deadlock with the calculation worker** (emails 150,001 to 200,000, rolled back, then loaded in batches of 10,000). `run_load.sh` now retries a batch.
4. **Visitors sharing one address get about 10 landing page visits a minute** between them (an office, an event), because of the 30 a minute limit.

Not covered: imports, campaign sends, automations and AI connections running beside the users, and browser rendering.

**Sizing:** sufficient for the README's Base row (50 users) with room to spare. The README says 150 for this size: 200 passed, 300 did not, and background work needs headroom. That counts on finding 1 being fixed for CRMs with this many associations.

### Page fixes after round 6 (2026-12-27, not load tested yet)

Database time of one run each, alone, on the same data. Not comparable with the page times above, which include the network and every query of a page.

| Query | Before | After | What changed |
|---|---|---|---|
| Associated records in 9 test views | 4 to over 10 s for the page | 0.05 to 0.6 s; Revenue by industry 3.5 s | migration 0242: the lookup view can use the association indexes |
| Prospecting, leads by stage | over 10 s | 1.0 s | migration 0242 |
| Prospecting, counts by month | over 10 s | 2.6 s, then reused for 5 minutes | migration 0244: index on the history of stages (110 MB, built in 9 s) |
| List, first 50 members of 1M | 0.9 s | 0.6 ms | migration 0244: index on newest members. The total still takes about 0.7 s, now after the rows |
| Contacts by company industry | rows waited for the count, 0.8 to 2.4 s | rows take about 20 ms | the web app asks for the total separately |
| Reporting, totals | about 1 s for every viewer | the same once, then reused for 5 minutes | `cache_minutes` |

`http_bench.py` now times searched or filtered tables and lists until their rows arrive, as people see it, and still counts the total. Use `PCRM_OLD_COUNT=1` for the old way, to compare with earlier rounds.

## Round 7, the same server on v0.4.4, 2026-12-27

Same server and data as round 6, simulated users again on a Mac over the internet. Nothing was skipped this time. The temporary key was revoked afterwards (401 confirmed). Raw output: `http_single_results_hostingcom_v0.4.4.txt`, `http_ramp_results_hostingcom_v0.4.4.txt`, `http_ramp_results_hostingcom_full_v0.4.4.txt`.

**One user at a time:** no errors, and every page loads. Slowest medians: Revenue by industry 3.9 s, Prospecting 2.1 s (over 10 s in round 6), Activity trend 1.5 s, Call list 1.4 s. All others are under 0.9 s.

**Same mix as round 5:** no errors at any step.

| Users | p50 | p95 | Max | p95, round 6 |
|---|---|---|---|---|
| 50 | 170 ms | 418 ms | 440 ms | 570 ms |
| 100 | 172 ms | 412 ms | 551 ms | 533 ms |
| 150 | 171 ms | 415 ms | 480 ms | 561 ms |
| 200 | 174 ms | 416 ms | 509 ms | 610 ms |
| 300 | 175 ms | 421 ms | 742 ms | 564 ms |
| 400 | 178 ms | 437 ms | 745 ms | 604 ms |
| 500 | 186 ms | 464 ms | 1.1 s | 801 ms |

**The whole CRM (`PCRM_MIX=full`), every page:** 150 users passed, just under the 2 s limit; 200 did not.

| Users | p50 | p95 | Max | Errors |
|---|---|---|---|---|
| 50 | 250 ms | 1.1 s | 5.6 s | 0 |
| 100 | 271 ms | 1.97 s | 8.1 s | 0 |
| 150 | 300 ms | 1.93 s | 7.5 s | 0 |
| 200 | 833 ms | 6.6 s, stopped | 15.2 s | 4 of 1,777 |

The 4 errors were 504s: 3 on Revenue by industry, 1 on Prospecting. Round 6 passed 200 users only with ten pages left out, so its full ramp is not comparable.

The database's CPU was the limit again (about 375 to 382% of 400% in the samples of the full ramp; load average 15.3 at the end). Lowest free memory was 2.7 GB, and no container restarted. At 150 users the slowest pages at p95 were Revenue by industry 7.5 s, Prospecting 5.1 s, Activity trend 4.9 s, Leaderboard 4.2 s and Call list 3.8 s.

## Round 8, a sales team's day with call transcripts, v0.4.4, 2026-12-27

Same server and data as round 7. New mix, `PCRM_MIX=sales`: 51% of actions open a dashboard, 9% a plain table (weights are an estimate, not usage data). `PCRM_CALLS` transcribed recorded calls on the server meanwhile with the CRM's own speech code: 60 an hour for every 50 users (20 sales reps at 2.5, 10 customer service reps at 1), 2 to 20 minutes long around 8. Left out: fetching recordings from Twilio and saving the text. The speech model was copied from the live server by hand, because its download was broken. The temporary key was revoked afterwards (401 confirmed). Raw output: `http_ramp_results_hostingcom_sales_calls_v0.4.4.txt`.

| Users | p50 | p95 | Max | Errors | Calls in | Transcribed | Waiting at the end |
|---|---|---|---|---|---|---|---|
| 25 | 419 ms | 1.7 s | 4.6 s | 0 | 1 | 0 | 1 |
| 50 | 416 ms | 1.99 s | 4.6 s | 0 | 4 | 1 | 4 |
| 75 | 465 ms | 3.1 s, stopped | 8.8 s | 0 | 8 | 2 | 10 |

**Dashboards:** 50 users passed, just under the 2 s limit. The p95 starts high because half the actions are dashboards and some take 1 to 4 s even alone. At 75 users the salespeople's own pages stayed usable (My day p95 1.1 s, My pipeline 1.3 s, My recent meetings 0.5 s, Call list 3.3 s); Revenue by industry (8.8 s), Activity trend (7.1 s), Prospecting (6.7 s) and Leaderboard (5.3 s) did not.

**Transcripts cannot keep up:** an 8 minute call took about 130 to 136 s, so the server does about 26 calls an hour at the average length of 8.3 minutes. That is about 22 users at these call rates; 50 users need more than twice that. Only 3 calls finished, and the made-up call has almost no silence, so real calls may go faster.

Transcribing used half a core and about 0.9 GB of memory. The database reached 378% of 400% in samples. Lowest free memory was 2.3 GB, close to the 2 GB below which transcripts wait. No restarts. Not measured: the same mix without transcripts, so their share of the slowdown is not known.

## Round 9, Parakeet v3 timed after the transcript speed-ups, v0.4.5, 2026-12-29 (UTC)

Same server and data as round 8. v0.4.5 gives transcripts a quarter of the processor always (1 core here, half a core before) and up to three quarters when the rest is quiet, and loads the model once a call instead of twice. Raw output: `http_ramp_results_hostingcom_sales_calls_v0.4.5.txt`. The model comparison is in `../transcribe-bench/RESULTS.md`.

**An 8 minute call alone on the server**, both sides, through the CRM's own speech code:

| Call | Server quiet (2.7 to 3 cores) | Held to a quarter (1 core) |
|---|---|---|
| The made-up call of `make_call.py`, as in round 8 | 40 s | 60 s |
| AppTek `en_CA_Travel_1590630` (role-played, natural speech) | 57 s | 96 s |
| AppTek `en_US_General_Hospitality_1587185` (the same) | 42 s | not run |

One run each. In round 8 the made-up call took about 130 to 136 s, with users on the CRM.

**50 sales users for 9 minutes, 60 calls an hour coming in** (`PCRM_MIX=sales`, `PCRM_CALLS`), now with the natural calls (the two above and `en_CA_Health_1588706`, one after the other), which take longer than the made-up one:

| | Round 8, v0.4.4 | Round 9, v0.4.5 |
|---|---|---|
| p50 | 416 ms | 417 ms |
| p95 | 1.99 s | 2.04 s |
| Max | 4.6 s | 6.3 s |
| Errors | 0 | 0 of 1,627 |
| An 8 minute call takes | 129 s (made-up call) | 92 s (natural calls) |
| Calls an hour, 8 minutes each | about 28 | about 39 |
| Came in, finished | 4, 1 | 9, 5 |

**Transcripts are faster, but do not keep up with 50 busy users yet:** 60 calls an hour need about 1.5 times what the server does while they work. About 39 an hour is enough for about 32 users at these call rates. What is left waits and is done when it gets quieter: alone on the server, the natural calls went at about 63 to 86 an hour.

**Why:** the transcripts stayed at about 1 core nearly the whole time, though the database used only about 0.7 of 4 cores on average (samples every 15 s). Dashboards make short peaks (up to 3.5 cores), and `pace.ts` goes up only after 10 seconds without one, which hardly ever happens with 50 users.

**Pages:** p95 passed the 2 s limit by 37 ms, so by the rule of these tests 50 users no longer passes. The difference from round 8 is too small to mean anything, and transcripts ran far more of the time. The slowest at p95 were Activity trend 6.3 s, Leaderboard 3.3 s and Prospecting 3.1 s. No errors, no restarts, lowest free memory 2.6 GB. Not measured: the same mix without transcripts.

## Round 10, transcripts that ignore short peaks, v0.4.6, 2026-12-29 (UTC)

Same server and data. A change to `pace.ts`, not released: a peak in the processor counts only once it has lasted 1 to 1.5 seconds (before: at once, and for 10 seconds), and 2 threads at most instead of 4. Tried with `PCRM_CALLS_LOCAL=1`. Raw output: `http_ramp_results_hostingcom_sales_v0.4.6_*.txt`.

**Threads**, 2 minutes of sound, the server quiet: 1 thread 10.2 s, 2 threads 7.0 to 7.4 s, 3 threads 7.0 s, 4 threads 5.7 s. Processor time 10.2, 13 to 14, 17.8 and 17.0 s. An 8 minute call (`en_CA_Travel_1590630`) took 58 s with 2 threads and 57 s with 3.

**How much a dashboard takes** (v0.4.5, one user, database only, two runs): the reports peak at 1.7 to 4 cores, mostly for 0.2 to 0.7 s above one core (Leaderboard 0.6 and 1.5 s). The salespeople's pages peak at 0.4 to 2.1 cores for 0 to 0.5 s.

**50 sales users, 60 calls an hour, natural calls:**

| | New pacing | Old pacing | No transcripts |
|---|---|---|---|
| Measured for | 528 s | 529 s | 319 s |
| p50 | 441 ms | 449 ms | 374 ms |
| p95 | 2.2 s | 2.25 s | **1.2 s** |
| Errors (all Leaderboard, 504) | 3 of 1,619 | 4 of 1,627 | 0 of 977 |
| An 8 minute call takes | 83 s | 87 s | |
| Calls an hour, 8 minutes each | about 43 | about 41 | |
| Came in, finished | 12, 4 | 8, 3 | |
| Cores used, database and API (with transcripts) | 1.1 and 1.1 | 1.3 and 0.9 | 1.1 and 0.03 |

- **The change helps little:** about 5% on 3 or 4 calls, which can be chance. It did not slow the pages either. Round 9 blamed the 10 second wait for the slow transcripts; that was mostly wrong. Even now they got only about 1.1 cores on average.
- **Transcripts slow the pages:** without them p95 is about half. Prospecting p50 1.2 s against 2.3 s, Warm emails p95 0.7 s against 1.9 s, Call list p95 1.0 s against 2.7 s. The server was not full on average, so why is not known.
- **60 calls an hour is too many for this server while 50 people work.** What is left over waits for the evening.
- **Leaderboard got slower in v0.4.6:** 1.9 to 4.0 s alone, 0.8 s in v0.4.4. Not looked into here.
- Lowest free memory 2.4 GB, no restarts.
