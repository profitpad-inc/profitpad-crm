# Handoff

What a new session needs to start working. Keep it under about 150 lines: replace what is out of date, never append dated entries. The past is in `docs/history.md` (900 KB, grep it, never read it whole).

## What this project is

ProfitPad CRM (working name): an object-based, AI-customizable CRM in the spirit of Foundry/HubSpot. Public repo: github.com/profitpad-inc/profitpad-crm. Principles:
- Rock-solid Postgres object model; one real typed column per property, one association table.
- Almost all changes are made by AI (or ProfitPad support) under strict rules that the database itself enforces (`meta.*` functions). See `docs/RULES.md`.
- AI reporting gets read-only access to the `reporting` schema.
- Customizations are custom views, automations, landing pages and packages, built through the CRM's own MCP server.
- Long term: one Postgres database per client on shared clusters, one shared app (`docs/tenant-isolation.md`). Today each CRM is its own install.

## Structure

- `api/`: TypeScript Fastify API, the MCP server and the background workers. `api/packages/<name>/`: packages (a niche's setup); read `api/packages/defense/DEFENSE_HANDOFF.md` before any defense work
- `web/`: React + Vite UI, public pages (`web/src/public/`), and the custom view runtime and kit (`web/src/view-runtime/`)
- `db/migrations/*.sql`: applied in byte order by `db/migrate.sh`, tracked by filename in `meta.migrations`. Never edit one that has been applied; fix it in a new file
- `db/tests/`: SQL assertions, run with `./db/test-local.sh` (throwaway local cluster, never a real database)
- `db/bootstrap/`: one-time superuser grants
- `deploy/install/` + `.github/workflows/images.yml`: the install from published images (`install.sh`; services `web`, `api`, `migrate`, `db`, `renderer`). `deploy/sandbox/`: the public sandbox
- `.github/workflows/release.yml`: tags and releases a new version in `CHANGELOG.md` once CI passes on main (`AGENTS.md`, Releasing)
- `scripts/deploy.sh`: deploys to live, defense, health or the sandbox. `scripts/generate_sample_data.py` (its argument `nps` adds only the NPS surveys and the views in `scripts/sample-views/`) and `scripts/seed_defense_data.py`: demo data, never against a real CRM unless asked

## Which doc to read

- `AGENTS.md`: rules for agents, release and deploy steps, UI wording
- `LOCAL.md` (gitignored): server address, SSH, database access, backup commands. Tracked files say "see LOCAL.md" and never name its values
- `FEATURES.md`: plain list of every feature. **Update it in the same change** as any feature added, changed or removed
- `CHANGELOG.md`: what changed in each release, in plain words. Add a line under "Unreleased" with each noticeable change
- `docs/architecture.md`: how each part of the code works, one section per area. Large (230 KB): list its headings with `grep -n '^##' docs/architecture.md` and read only the section you need
- `docs/RULES.md`: rules for changing a tenant. `docs/property-types.md`: property types
- By area: `docs/automations.md`, `docs/sms.md`, `docs/calling.md`, `docs/signing.md`, `docs/currency-rates.md`, `docs/sandbox.md`, `docs/hipaa.md`, `docs/gdpr.md`, `docs/offboarding.md`
- `docs/self-hosting.md` and `SETUP_WITH_AI.md`: installing. Keep both in step with `install.sh` and the Settings pages they name
- `docs/deploy.md`: diary of ProfitPad's own server. `docs/plans/`: designs not built or partly built

## Where we're at (2026-12-31)

Newest release: v0.4.8 (faster opening and building of custom views, phone email screens, plain emails in dark mode; no migrations; not tried in a browser). v0.4.7 (faster custom view queries, transcripts that ignore short peaks, migrations 0262 and 0263). v0.4.6 (AI apps know who the user is, better guides, faster view queries and Prospecting, migrations 0260 and 0261). v0.4.5: the speed round (migrations 0249 to 0259). v0.4.4: dates on every dropdown (migration 0248). v0.4.3: Prospecting speed (several cores for view queries, migration 0247). v0.4.2 (everything on live: the security round, the view, board and side panel work, the speed fixes; many breaking changes, see `CHANGELOG.md`). Before deploying it to health: check there that API keys of Super Admins used by integrations have the scopes they need, and that no custom view for non-admins reads a signer's `public_key`. New in v0.4.2, not on sandbox or health: the fixes of CodeRabbit PRs 43 to 93 (87 skipped, 82 covers it) and of Dependabot PRs 30 and 31 (with the renderer image on Playwright 1.66.1 to match, so update the renderer together with the API), applied by hand with corrections; PRs 33 to 95 are closed on GitHub. Also there: Dependabot PRs 94 and 95, and the fixes of the 98 CodeRabbit scan findings that had no PR (migrations 0234, 0235 and 0237 to 0241; 0236 is unused). Before deploying: check on each CRM that no live template uses the `include`, `render` or `layout` tags, that signing templates show signatures with `signers` or `signer_list` and not a query, that published automations have a fetch scope for every host they are redirected to (www too), and that no custom view query reads whole rows (`to_jsonb(c)`). The nginx change (`proxy_set_header X-Forwarded-For $remote_addr;`, as in `deploy/install/nginx-proxy.conf`) is on live, sandbox, defense and health; any other running server needs it by hand, after checking that no CDN or load balancer is in front. Texting from a custom view stays allowed. Editing an email campaign includes sending it (the Integrations permission no longer matters there): before deploying, check on each CRM which roles have Edit on Email campaigns. GitHub's CI runs no tests, only typecheck, build and audits: run them here, the database ones too (`PCRM_TEST_DB=1 PCRM_TEST_OAUTH=1` with `PGUSER=pc_api_login` on a throwaway cluster, one file at a time: `--test-concurrency=1`). Before deploying migrations 0227 and later anywhere: run `scripts/check-before-0228.sql` (read only) on that CRM and look at every payment and booking it lists, make, move and cancel one booking on the sandbox, and check which live automations start from records without that object's read scope (they keep running until their next publish). An install from before v0.3.58 needs the new release's `install.sh` put in its folder before updating: the script does not replace itself, and the old one does not set up updates from inside the CRM. Not tried in a browser or with real Stripe, Google, Microsoft, Zoom or S3. Known gaps: disconnecting an AI app does not stop a bulk job it started (`meta.bulk_jobs` does not store the grant); a payment staff add by hand after 0228 does not mark an invoice paid when confirmed, and says so. Highest migration in the repo: 0263 (0236 and 0253 are unused).

| CRM | Address | Runs |
|---|---|---|
| Live | crm.profitpad.com | c5e9457, from main (the same code as v0.4.4). Used only for testing for now |
| Dev | devcrm.profitpad.com (own server, see `LOCAL.md`) | v0.4.8 since 2026-12-31. Updated through its own MCP connector |
| Sandbox | sandbox.profitpad.com | v0.4.0. Wiped every Sunday 00:00 UTC |
| Defense | crm.defense.profitpad.com | v0.4.8 since 2026-12-31. For demos only, no real or controlled (CUI) data. Updated through its own MCP connector (ProfitPad Defense CRM) |
| Health | crm.health.profitpad.com (Strict mode) | v0.3.7 of 2026-12-01 is the last deploy in the log. Shut down on purpose (containers stopped, data kept); start it before deploying |

New in v0.3.52 (health does not have it yet):
- Survey links in texts, and signing reminders by email and text (migration 0220). No flow on live has reminders on yet
- Activities have no Activity tab and are not associated with each other (migration 0221, destructive: ask and back up before deploying it anywhere else)
- Call transcripts on by default, with the speech model downloading by itself when the CRM is idle (migration 0222; the download not checked on the server), Logged via and Recording URL on phone calls (migration 0223), a Call button on the Calls tab, and transcripts on the sample data's phone calls
- The call box opens before a call and its Call button dials, opened/clicked on the Emails tab's rows, and AI summaries of calls (migration 0224, off until turned on in Settings > Calling; they use the card scanner's Claude key when Settings > Connections has no Anthropic or Gemini key)
- A call out that reached a voicemail gets the outcome Voicemail, from its transcript or AI summary (`api/src/calling/voicemail.ts`; tested on the words of one real call). The call box's name and "Open the call" open the call on the contact's Calls tab
- A call's Outcome and Status can be changed in the opened call (migration 0226 unlocks Outcome)
- "Reply STOP to opt out." on the first text to a number, and replies that ask to stop in other words pause automated texts to that contact until someone decides (migration 0225)

None of it was tried with a real mailbox, Twilio or a real AI summary. The call box, the Emails tab and the summaries were tried in a browser on a local copy with stand-ins; the rest was not.

## Running it locally

```bash
cd api && cp -n .env.example .env && npm install
npm run create-key -- --name "Support admin" --scopes admin   # prints the key once
npm run dev                                                    # http://127.0.0.1:3000/docs
```

Then `cd web && npm run dev` and open http://localhost:5173 (it proxies `/v1` to the API). Sign in with an API key, or with Google or Microsoft if their credentials are in `api/.env`. To see your own face and menu, link the key to a user: `npm run create-key -- --name "<name>" --scopes admin --user <user id>`.

Safe playground: `.claude/launch.json` has `api-local-copy` (:3001, on the local test cluster from `db/test-local.sh`, port 5499) and `web-local-copy` (:5174). Fill it with `PCRM_API_URL=http://127.0.0.1:3001 /usr/bin/python3 scripts/generate_sample_data.py`.

## What's next

**Check with real accounts or devices**
- Weekly maintenance (`api/src/maintenance.ts`, `maintenance` in `install.sh`'s service) and the stable marker (`deploy/install/stable.txt`, `scripts/mark-stable.sh`; nothing is marked yet): the maintenance ran on devcrm by itself on 2026-12-28 (restart, 27 seconds offline); the marker is tested with stand-ins only
- Updates from inside the CRM (`api/src/update.ts`, `setup_updates` in `install.sh`): devcrm went from v0.3.58 to v0.3.60 through Claude on 2026-12-25.
- Email replies: that one sent through Outlook lands in the same conversation (Gmail confirmed by the user 2026-12-23)
- Zoom booking and recordings with a real Zoom app (only ever run against a fake server); calendar meetings and Meet / Teams recordings (`docs/deploy.md`)
- Before relying on PDF, survey or signing links in texts on live: that the A2P campaign allows links
- Recent phone, text and email UI changes marked "not tried in a browser" in `docs/history.md`

**Open**
- **Prospecting shows before its counts, and the view frame downloads ahead of time** (the user, 2026-12-28; in v0.4.6; migration 0260). `useQuery(..., { hold: false })` lets a custom view show without waiting for that query; Prospecting's stage counts use it. `preloadViewFrame` (`web/src/lib/view-prefetch.ts`) loads the sandboxed frame when the browser is idle; it must be a frame, browsers keep a page's own fetches apart. Measured with the local build against devcrm's data (a million contacts): a click shows the leads after about 0.45 s, 0.85 to 0.95 s before. Not measured on a phone. Next, if wanted: Prospecting loads 2,000 leads (1.1 MB) each time
- **Speed round, released in v0.4.5** (the user, 2026-12-28; migrations 0250 to 0259, `CHANGELOG.md` has the list). Everything tested together, and against v0.4.4 on the same 100,000 contacts: pages open 2 to 2.8 times faster on a simulated phone, and the API answers 3 times as many requests with 20 people at once. Checked on devcrm: the update itself, brotli files, `render_view` with a chart. Still to check there: one test campaign. Rules it added, easy to break:
  - Inside `withTx`, `pool.query` goes to a side pool of 4 connections (`api/src/db.ts`), so a save never waits for a connection that another save holds. Never call Google, Zoom or a mailbox while holding one: addresses go through `withTxAndLookups` (`api/src/lookups.ts`), whose function can run twice; bookings wait in `api/src/calendar/booking-line.ts` (better design, not built: `docs/plans/booking-holds.md`)
  - `drainCalcQueue` needs every record the write touched. `prepareOnce` is only for fixed lookups by key
  - Custom view queries run 12 at a time (`api/src/view-queue.ts`)
  - Automation triggers and their runs are made in one transaction (`processOutbox` in `api/src/automations/engine.ts`): never take changes out of the outbox before their runs exist
  - `AUTOMATION_SANDBOXES` stays 2. On the Mac, 3 or 4 ran 1.2 to 2.3 times as many automations; to try on a server
  - Totals: only a search of 1 or 2 letters may stop at "10,000+"; everything else is exact
  - Table rows are memoized (`MemoRow` in `web/src/pages/ObjectTable.tsx`): a new prop that changes on every render undoes it
  - A migration with `-- pcrm:online` in its header may run while the old version still answers: only for changes the old version does not notice and that lock nothing for long. Never mark 0248
  - Updates (`switch_over` in `deploy/install/install.sh`, `migrate.sh online`): the new version is tried and the marked migrations run while the old one answers. The images before are kept as `before-<prefix>`. Rehearsed in a container with 200,000 contacts: 2 seconds without saves instead of 21. Not tried: a full disk, a real server. Never add `request_buffers` to the Caddyfiles
  - The slowest queries of an install: `docker compose run --rm migrate psql -d postgres -c 'select calls, mean_exec_time, query from pg_stat_statements order by total_exec_time desc limit 20'`
  - Later, agreed with the user: shrinking record history, minimum server recommendations in the README
- **The MCP helps AI apps write fast views** (the user, 2026-12-28; first part in v0.4.5): query times and slow warnings (`api/src/view-speed.ts`), and "Fast queries" in `view_guide` topic sql. Tested by having new subagents rebuild the 14 stress views; results and what stays slow: `scripts/stress/VIEW_SPEED_AUDIT.md`. Migration 0261 lets view queries use several processors; `api/src/views.ts` turns merge joins off for them, and parallel work off for viewers with sharing rules. **In v0.4.7**: migrations 0262 (index on email opens) and 0263 (statistics on every dropdown), join limits of 20 in `views.ts`, more in the guide and the slow warning. 0263 fixes a slowdown v0.4.6 brought: `stress-leaderboard` about 6 times slower on devcrm (12 months: 2.8 s, and 0.55 s again on v0.4.8). Before changing planner settings again, run the `stress-` views' own queries. All 14 views now pass on a first try, not all in the same round. **In v0.4.8**, for opening speed, build time and tokens in that order (the user): a one-call guide (`view-quick-guide.ts`), saves that check themselves (`view-check.ts`), dates compared as datetimes (`view-dates.ts`), `parallel_tuple_cost`; numbers in the audit file, rounds 13 to 17. The `stress-` views on devcrm stay as they are
- **Faster call transcripts** (the user, 2026-12-27; in v0.4.5, timed on devcrm 2026-12-28, `scripts/stress/RESULTS.md` round 9: an 8 minute call takes 42 to 57 s when quiet and about 92 s with 50 sales users, so about 39 calls an hour of the 60 they make; the rest waits for a quiet moment. It hardly ever goes above a quarter while dashboards are used, because one short peak holds it down for 10 s): a quarter of the processor always, up to three quarters when the rest is free (`api/src/calling/pace.ts`), the model loads once a call, open calls first then the newest, and no wait between calls. Servers with 1 core get less than before when busy. To check on devcrm: that it goes down when the dashboards are used, with `PCRM_CALLS` in `scripts/stress/http_bench.py`.
- **Speech model download fixed, in v0.4.5** (2026-12-27): the publisher replaced the GitHub file on 2026-12-25, so CRMs without the model could not download it. Now from our own copy, the GitHub release `speech-model-1` (never change or delete it; a newer model gets its own tag), with Hugging Face at a pinned commit as the second try (`MODEL_FILES` in `api/src/calling/speech.ts`). Live has the model; devcrm got a copy of live's by hand. Still to check: a full download on a server.
- **Speech model: staying with Parakeet v3** (the user, 2026-12-28), after a comparison with nine others: none was both faster and as accurate (`scripts/transcribe-bench/RESULTS.md`). Speed comes from the faster transcripts above.
- **Dates on every dropdown, in v0.4.4, on live (c5e9457) and devcrm since 2026-12-27, not tried in a browser** (the user's idea, instead of calculated properties reading the history). Migration 0248: `row_dropdown_dates` on every object table, `<dropdown>__dates` in views and formulas, `view_data.dropdown_dates`, corrections on the record and over the MCP (role permission `dropdown_dates`), and the shipped Prospecting's boxes read it (`docs/architecture.md`, "Dates of dropdowns"). It rewrites every object table that has dropdowns and holds all writes and reads of records meanwhile: devcrm (1 million contacts, 40 million history rows) was down about 7 minutes. **Prospecting's boxes for all owners are no faster on devcrm** (1.67 to 1.64 s; one owner 1.1 to 0.47 s): each date is worked out again for every number. Fixed by counting by date first (0.5 s on devcrm, same numbers): migration 0249, uncommitted, for the shipped view; the same query is published on live's copy (2026-12-27). Live's own Prospecting is a user's copy: its `metrics` query has the new SQL too, published 2026-12-27 (same numbers). The "in this stage since" date in Prospecting's lead list (`rows`) still reads the history. Look at: a dropdown's clock > Correct dates, on a computer and a phone
- **Prospecting speed, in v0.4.3** (the user: 3 seconds to open on devcrm). Migration 0247: the access rule functions let Postgres use several cores (not `rls.can_see`, it fails there), and Prospecting counts its leads once instead of three times; the lead count beside the title is gone (the user). Measured on devcrm, the page's queries together: 3.3 s before, 1.6 s after (the boxes; reused for 5 minutes, then about 1 s). On live too (c5e9457). Also: the MCP dropped `cache_minutes` when saving queries, fixed in `mcp.ts`. An index on owner and stage was tried and dropped: it made the lead list slower.
- **View fixes, in v0.4.2**: frozen headers move exactly with the columns sideways, tabs and stages keep their size when picked, cards glide on boards, Add to menu opens the menu form with the view picked, Prospecting's SMS tab stays loaded (migration 0246 for the shipped view; the live CRM's own Prospecting has the same change, published). Checked in Chrome's engine, not Safari or Firefox.
- **Built-in view components, in v0.4.2, not tried in a browser by Claude (the user is looking at it)**: every custom view's page now scrolls itself and table headers freeze at the top, a row click opens the record in a side panel (`web/src/components/ViewRecordPanel.tsx`), `<Kanban>` in the kit, and the Deals board view (migration 0245). Look at: scrolling with narrow and wide tables, Prospecting, an older view without `frame = 'fill'`, dragging a deal, the side panel with Back, phones. Update the web app, API and frame together
- **hosting.com's $25 plan is load tested (2026-12-27): sufficient**, up to about 150 people at once with 1.5M records and 1.2M activities (`scripts/stress/RESULTS.md`, round 6; README and `SETUP_WITH_AI.md` updated). **The pages that were too slow there are fixed** (2026-12-27, in v0.4.2): associated-record lookups in custom views (migration 0242), and Prospecting, lists, Reporting and searched or filtered tables (migration 0244, `cache_minutes` on view queries, `count` none/only on searches and list records so rows show before the total). **A sales team's day (round 8, half the actions on dashboards, with call transcripts): 50 users pass, 75 do not, and transcripts keep up only to about 22 users** (60 calls an hour for every 50 users, about 8 minutes each). **Load tested again on v0.4.4 (2026-12-27, round 7), nothing skipped:** every page loads; basic mix fine to 500 users (p95 464 ms); whole CRM passes at 150 (p95 1.93 s, little room left) and fails at 200 (6.6 s), database CPU is the limit. Slowest: Revenue by industry (test view), Prospecting, Activity trend. The changed pages have not been looked at in a browser. Also open: calculations need hours to catch up after a bulk load, and visitors sharing one address get only about 10 landing page visits a minute. devcrm keeps the test data (14 GB), 6 placeholder users, 14 "Stress test" views and the landing page (the user, 2026-12-26). The user started running the guide on a real one on 2026-12-25 (Debian 13): `/etc/resolv.conf` came empty, so DNS failed, and the guide now covers it. It installed and answers at devcrm.profitpad.com. The user signed in, connected Claude and set up backups. Notification emails through Google and address autocomplete are done there too. Not tried yet: phase 10 (calendars for everyone)
- ProfitPad CRM v4 landing page (`profitpad-crm-v4`, cloned from the v3 draft) has the new pricing, published 2026-12-24 (v3 is still public with $450): Managed at $100 a month plus listed "hidden fees", Self-hosted, Partnered (called Custom until 2026-12-24; no price on v4 and v5, it says "Let's talk"). Not looked at in a browser by Claude. Managed is a blank CRM installed on the server; processes, views and data moves are Partnered only (the user, 2026-12-24). Managed support: tickets submitted in the app (not built yet, see the TODO below) for hosting problems and questions, no response time promised. Backups are included (the user plans database dumps to ProfitPad's Google Drive; not set up). The Managed card leaves out Backups, Automations, Address autofill and the two AI lines (card scanning, call summaries) and lists Anthropic API at $0 and "Your time" at 15 minutes; the line-by-line table still lists backups, automations and address autofill. Opening the line-by-line table puts `?pricing=open` in the address (`setParam` in `web/src/public/page.ts`); not tried in a browser. Open: whether the first month is free and whether Twilio charges a monthly campaign fee
- ProfitPad CRM v5 landing page (`profitpad-crm-v5`, cloned from v4, published 2026-12-24, not looked at in a browser by Claude): Managed at $200 a month instead of the hidden fees joke, with 10,000 marketing emails, 3 numbers, 2,000 texts and 2,000 minutes included; $30 cheaper without marketing email, $70 cheaper without calling. Phone registration is included (the user, 2026-12-24). To confirm with the user: what goes over the included amounts (the page says $1.15 per extra number, Twilio rates, and $115 a month more for 125,000 emails)
- **TODO: support tickets in the app.** The v4 landing page says Managed clients can submit support tickets from inside their CRM; nothing for it exists yet. To decide: where the button goes, how a ticket gets from a client's own server to ProfitPad (likely a ticket in the main CRM), and hiding it on self-hosted installs
- Main CRM: what lived in the old database before the 2026-11-08 reinstall (users, theme, embed domains, calendars, n8n keys); not checked which were set up again
- Defense package: "Still to do" in DEFENSE_HANDOFF.md
- What the sandbox's knowledge base starts with

**Later**
- Security: row-level security and tenant isolation (`docs/tenant-isolation.md`), security log retention, stopping public forms from overwriting existing contact data
- Google Maps in custom views: does not draw today. Two routes, a view host of its own (recommended; not decided) or a map piece the CRM draws over the view: "Google Maps in views" in `docs/plans/view-outside-code.md`
- MCP: archive/delete and schema tools, cleanup of abandoned registered apps and expired tokens
- File storage on Cloudflare R2 (`docs/plans/file-storage.md`)
- Daily AI agents that tune slow report and calculation SQL (need `pg_stat_statements`)
- `pg` 9 drops `~/.pgpass` support: switch `api/src/db.ts` to a password function before upgrading
- Automatic nightly updates by root cron, never Watchtower (it skips `migrate`); the user's call

**Ideas, not decided**
- Marketing texts: text campaigns to lists, with their own opt-in (the form consent only covers texts about a request) and an A2P campaign that covers marketing
- Team chat inside the CRM, a small Slack (`docs/plans/slack_plan.md`): parked by the user 2026-12-24, open questions to answer first
- Record properties (`docs/plans/record-properties.md`), credit applications (`docs/plans/credit-applications.md`), an AI call answerer, RCS and group texts

**Dropped by the user, do not suggest again:** magic-link and passkey sign-in.
