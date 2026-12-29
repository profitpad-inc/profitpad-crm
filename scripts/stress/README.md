# Stress testing

Tools for loading a large amount of fake data into a CRM database, measuring it through the API and the database, and removing it again. They were used on the live CRM in November 2026 (1M contacts, 200k companies, 300k deals, 1.6M associations); the findings and the fixes they led to are in [RESULTS.md](RESULTS.md).

Every fake record is tagged `created_by = 'system:stress_test'` (history `source = 'stress_test'`), and contact emails end in `@stress-test.example.com`, so the data can always be told apart from real records and removed.

## Before you start

- **Take a backup.** Loading writes millions of rows and history; see `CLAUDE.md` for the `pg_dump` command.
- **Database access.** The SQL scripts run `psql` with the standard `PGHOST`, `PGPORT`, `PGUSER` and `PGDATABASE` variables; set them to the database under test (as `pc_migrator`). `monitor.sh` needs `PCRM_DEPLOY_HOST`, the server's SSH host.
- **Owners.** The loaders assign owners `0000000002` to `0000000008` (`0000000001` is the CRM's own Automations user, which cannot own records). On a new CRM, `load_owners.sql` adds the missing ones as placeholder users with no email, so nobody can sign in as them.
- **Disk.** The November run grew the database from 28 MB to 6.5 GB, most of it record history.

## Reusable tools

| File | What it does |
|---|---|
| `run_load.sh` | Loads one object in 50k-row transactions and logs rows/s to `load.log`: `./run_load.sh companies 1 200000`, then `contacts`, then `deals`. Batch size: `STEP=...`. |
| `load_companies.sql`, `load_contacts.sql`, `load_deals.sql` | The generators `run_load.sh` runs (deterministic fake values, so reruns give the same data). |
| `load_assoc_prep.sql`, `load_assoc.sql` | Associations: run the prep once (`psql ... -f load_assoc_prep.sql`), then `./run_load.sh assoc 1 1000000` (contact to company, deal to company, deal to contact). |
| `load_emails.sql`, `load_sms.sql`, `load_calls.sql` | Activities, each associated with a contact (calls and meetings with its company too): `./run_load.sh emails 1 500000`, then `sms`, then `calls` (3 of 5 are phone calls, 2 of 5 meetings). Run them after the associations. Nothing is sent or dialed: every one is already finished. A few contacts get hundreds, a tenth get most of the rest, as in a real CRM. |
| `load_tasks.sql` | Tasks for the placeholder users only, so nobody gets a task email: `./run_load.sh tasks 1 200000`. |
| `views.py` | Creates and publishes 14 custom views through the API, 7 reports and 7 pages for salespeople (`Stress test: ...`, admins only, not in the menu). `views.py check` runs each query once and prints its time. The key needs the schema scope too. |
| `load_page.sql`, `load_traffic.sql` | Web traffic: run `load_page.sql` once (one published landing page, `/p/page/stress-test-page`), then `./run_load.sh traffic 1 1000000` (page views, 1 visitor in 5 a known contact). |
| `http_bench.py` | Load test through the API with the requests the web app sends. `PCRM_API_KEY=... /usr/bin/python3 http_bench.py single` (each scenario alone) or `concurrent 20 60` (20 fast simulated users for 60 s), or `ramp 50,100,200,400 150` (users paced like real people, about 15 s between actions, 150 s a step, stopping once p95 passes 2 s or more than 1% fail). `PCRM_API_URL` defaults to the live CRM; use a temporary key with read and write scopes and revoke it after. The `edit_contact` scenario edits stress-test contacts only. `PCRM_MIX=full` adds the rest of the CRM: opening the app, the home page, tasks, lists, deal pages, contact timelines, text conversations, the emails and calls tables, logging calls by hand, the built-in Reporting and Prospecting pages, the custom views of `views.py`, and landing page visits sent beside the users (`PCRM_PAGE_VISITS`, 9 a minute; `web/Caddyfile` allows one address 30 public requests a minute and a visit makes 3). `PCRM_MIX=sales` is the same pages weighted like a sales rep's day: half the actions open a dashboard, about a tenth a plain table. `PCRM_CALLS=ssh_alias` also transcribes recorded calls on that server during the test, with the CRM's own speech code (`calls_load.mjs`): 60 an hour for every 50 users (`PCRM_CALLS_PER_50`; 20 sales reps at 2 to 3 calls an hour, 10 customer service reps at 1). `make_call.py` makes the recording for it (`PCRM_CALL_AUDIO`). `PCRM_CALLS_LOCAL=1` uses this checkout's `speech.ts` and `pace.ts` instead of the server's, to try a change before it is released. `PCRM_SKIP=name,name` leaves pages out of the mix. `PCRM_OLD_COUNT=1` asks for rows and total together, as the web app did up to v0.4.1. Without it the actions are the November 2026 ones, for comparing. |
| `sql_bench.py` + `bench.sql` | Runs each `-- Q:<name>` query in a `.sql` file 3 times with EXPLAIN ANALYZE and prints server-side timings. The queries in `bench.sql` are the shapes the API sent in November 2026 and may be out of date. |
| `monitor.sh` | Samples load, memory, disk and container stats every 30 s into `monitor.log` while a test runs. For another server set `PCRM_DEPLOY_HOST`, and `PCRM_MONITOR_CONTAINERS` for its container names. Stop it when the test ends. |
| `cleanup.sql` | Deletes every stress-test record, association, history row, page view, placeholder user and helper table in one transaction. Then `vacuum (full)` the large tables to return the disk space (locks them while it runs). |

## Records of the November 2026 runs

`RESULTS.md` (findings, five rounds), `http_single_results*.txt`, `http_concurrent_results*.txt` and `http_ramp_results*.txt` (per release or server size), `sql_bench_results.txt`, `load.log`, `monitor.log`.

One-off experiments from that run, kept because `RESULTS.md` cites them; they no longer run as written (the search column they tried became migration 0144): `search_index_try.sql`, `search_column_try.sql`, `search_bench*.sql`, `search_bench_results.txt`, `bench_after.py`, `bench_after_results.txt`.
