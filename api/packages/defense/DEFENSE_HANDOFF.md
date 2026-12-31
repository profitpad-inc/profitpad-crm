# Defense package: handoff

The `defense` package rebuilds Matt's "Signal Flare CRM" prototype (Base44, `https://defenedge-growth-sync.base44.app`) on this CRM: business development for defense, public safety and federal sellers. This file says what the package is, what is built, where it runs, how to change and ship it, and what is left. It replaces the old planning doc `defense_crm_handoff.md` (repo root, last state 2026-11-04), which is still in git history.

Rewritten 2026-11-22 from the manifest, the view sources, `HANDOFF.md` and the code. Everything below marked "not checked" was not checked when written.

## Where things are

| What | Where |
|---|---|
| Manifest (objects, properties, pipeline, labels, option list, records, automations, views, document template, menu) | `api/packages/defense/manifest.json`, version `0.4.0` |
| Views (18) | `api/packages/defense/views/<slug>.tsx` plus `<slug>.queries.json` |
| Automations (10, the AI features and team notifications) | `api/packages/defense/automations/<key>.ts` (code), `.json` (config and queries), `.md` (each one's HANDOFF) |
| Installer | `api/src/packages.ts` (`checkManifest`, `installPackage`, `checkPackageViews`, `checkNav`), CLI `api/src/cli/install-package.ts` (`npm run install-package`), routes `api/src/routes/packages.ts`, tests `api/src/packages.test.ts`, docs `docs/architecture.md` (Packages) |
| Demo data for a real tenant | `scripts/seed_defense_data.py` (through the API) |
| Smoke test for views | `scripts/package-views/smoke.mts` with `scripts/package-views/seed-defense.sql` (throwaway cluster only) |
| Card scanner (core, used by the package's menu) | `web/src/pages/CardScanner.tsx`, `api/src/card-scan.ts`, `api/src/card-parse.ts` |
| Defense CRM install | `https://crm.defense.profitpad.com`, `/opt/profitpad-defense-crm` on ProfitPad's server, `PCRM_INSTANCE=defense`, containers `pc-defense-*`, web on 127.0.0.1:8082, sign-in with Google or Microsoft |
| Theme backup for the defense CRM | `backups/defense_theme_restore.sql`, `backups/defense_theme_20261122.json` (git-ignored) |
| Old worktree | `.claude/worktrees/defense-package` (branch `worktree-defense-package`) holds the first copy; everything in it is on main now |

## Status at a glance

| Area | State |
|---|---|
| Data model | Done: 12 custom objects, defense properties on 8 native objects, the Defense BD pipeline, 2 association labels, 1 shared option list, 16 opportunity sources |
| Views | 19 built, all published on the defense CRM; 18 in the default menu (all but `defense-velocity`, which the Pipeline links to) |
| AI features | 4 built as package automations the views call with `runAutomation`: Opportunity Evaluator, Reports, BOM reader, RFP Generator (since 2026-11-30, package 0.3.0; see AI features). Live on the defense CRM since 2026-11-30 (connection `anthropic` added, all four published and on; first runs of the evaluator and RFP generator succeeded, no report or BOM runs logged when checked) The card scanner calls Claude natively. The rest (follow-up drafts, lead extraction from email, intel feed, out-of-office email, receipt reading) are not built |
| Package installer | Install only. No upgrade and no uninstall. Sets the default menu only on the first install. Installs the four AI automations as drafts that are off |
| Defense CRM | Running v0.4.8 since 2026-12-31 (newer: see `HANDOFF.md`), with demo data. Package 0.4.0 is in place: all its properties, views and automations. Compared on 2026-12-31, the 10 automations and 15 of the views equal the package; `bant-calculator`, `defense-pipeline`, `materials-library` and `rfp-generator` differ only in spacing, wording or the object codes the installer fills in. On: Opportunity Evaluator, Reports, BOM reader, RFP Generator. Published but off: the other six. The installer has no upgrade, so later view changes are made there through the MCP connector |

## How to work on it

Install or check, from `api/` (it goes through the `meta.*` functions as `pc_api`, so the database rules apply):

```bash
npm run install-package -- defense
```

```bash
npm run install-package -- defense --apply
```

```bash
npm run install-package -- defense --check-views
```

The first is a plan (dry run), the second installs, the third compiles every view and runs its queries against a tenant that already has the package, changing nothing. On a server install, run it inside the API container (`docker compose exec api npm run install-package -- defense`). Admins can also call `POST /v1/packages/defense/install` (`dry_run` in the body), and `GET /v1/packages` lists packages with their installed version.

Smoke test: on a throwaway cluster (`db/test-local.sh` with its own `PCRM_TEST_PGDATA` and `PCRM_TEST_PORT`), install the package, load `seed-defense.sql`, then run `smoke.mts`. It runs every view query through `runQuery` and renders every view on the server with a stand-in kit in 38 param states. It does not check layout, clicks or phones: use the MCP `render_view` tool (1280 and 390 wide) against a tenant for that.

Demo data on a tenant: `/usr/bin/python3 scripts/seed_defense_data.py`. `PCRM_API_URL` defaults to `https://crm.defense.profitpad.com`; it asks for an API key (read and write, or admin) unless `PCRM_API_KEY` is set. Each run adds a new tagged set. On 2026-11-22 the key was made with `src/cli/create-key.ts` in `pc-defense-api` and revoked right after.

Deploy the CRM itself to the defense install: `./scripts/deploy.sh defense` (newest release). Migrations run when the containers start. Installing or changing the package is a separate step.

### Changing the package after it is installed

There is no upgrade. A re-run of `--apply` creates only what is missing (objects, properties, options, labels, records, views by slug) and reports the rest as `exists`; it never changes an existing view, property or menu. So every manifest change that touches something already on a tenant has to be made there by hand too: properties with the MCP property tools or Settings, views with `save_view_draft` and `publish_view` (or the view editor), the menu in Settings, Navigation or `PUT /v1/ui/nav/default`. Do both: change the manifest so new installs are right, and change each live tenant.

Rules the installer enforces that are easy to trip on:

- In view files, `{{code:<object>}}` and `{{id:<object>}}` become the tenant's object code and id column, because custom objects get their codes at install.
- Every view query is checked with `meta.analyze_view_query` inside the install transaction. A dry run that plans new properties skips that check ("queries are checked when installing").
- `compileSource` refuses code that compiles but does not parse (sucrase alone let an `await` in a non-async arrow through).
- View icons, menu section icons and `nav` shapes are checked (`checkNav`). `nav.bottom` is the whole phone hotbar: `menu` or `home` first, at most 4 items before Search (`HOTBAR_MAX` in `api/src/routes/ui.ts`). `nav.bottom_left` is refused.
- A user dropdown with `auto_append_users` on the `users` object itself breaks creating users (core bug, still there); the manifest check refuses it, which is why "reports to" is `teams.lead`.
- `publish_views: true` publishes new package views, and publishes the package's own never-published drafts.

## Data model

### Custom objects

| Object | Holds | Notable properties |
|---|---|---|
| `partnerships` | Teaming partners, VARs, distributors, alliances | partner_type, product_category, status (pill, default prospecting), agreement_type, agreement and renewal dates, rationale, value_to_us, value_to_partner, gaps_addressed, still_needed, notes, owner |
| `oem_integrations` | Integration work with OEM partners | integration_type, status (pill), priority, target_completion, go_live_date, description, value_proposition, next_steps, notes, owner, contact_name, contact_email |
| `proposals` | RFP, RFQ and RFI responses (shown by the `rfp-generator` view) | solicitation_number, contract_type, status (pill), due_date, estimated_value, template (file), ai_context, content (markdown), fit_evaluation (markdown), owner |
| `boms` | A product's bill of materials; parts are its line items | product_category, total_cogs, target_margin, bom_file (up to 5 files), notes |
| `trips` | Travel with the itinerary folded in | destination, purpose, status (pill), dates, est_airfare/hotel/meals/other, `est_total` (calculation), travel_poc, ooo_email, approver, approved_date, approval_notes, outbound and return from/to/departs/flight, hotel name/address, check-in/out, owner ("Traveller") |
| `expenses` | Expenses with receipts | amount, expense_date, category, vendor, receipt (up to 3 files), notes, owner ("Spent by") |
| `marketing_materials` | Slick sheets, presentations, posts | material_type, product_category, folder (no options, users add), description, file, notes, owner |
| `documents` | Business documents | doc_type, section, folder (no options, users add), file (1), notes, owner |
| `opportunity_sources` | Where to look for solicitations | url, category, description. 16 seeded records (SAM.gov, DIBBS, NATO NSPA, CanadaBuys and others); 4 have no address, none were checked, and the user chose to keep them as they are (2026-11-18) |
| `leads` | Lead inbox, and where each Opportunity Evaluator run is stored | source, status (pill), solicitation_number, agency, due_date, raw_text, summary, owner, fit_score, fit_risk, fit_evaluation (JSON), requirements_document (file). The user plans to remove this object (noted 2026-11-22); the evaluator's history depends on it, so that needs a new home first |
| `intel_topics` | Topics, competitors and tenders to follow | topic_type, query. Nothing searches them yet |
| `escalations` | Red Star alerts on a deal | roadblocks (multi-select, users can add), status (pill), notified_users (multi-select of users), notes, owner ("Raised by") |

Amounts on trips, expenses, BOMs and product prices are fixed to USD in the property options. Deal amounts are summed from `amount_base` (the base currency, through the core currency rates).

### Properties on native objects

| Object | Added |
|---|---|
| deals | customer_type, product_category, contract_vehicle, region, solicitation_number, pwin (0 to 100), bant_budget/authority/need/timeline (0 to 25 each), `bant_total` (calculation, null when no score is set), bant_answers (JSON), `weighted_amount` (calculation: amount_base x pwin / 100), next_step, next_step_date, loss_reason, loss_notes, description. `close_date` is the expected award date and `owner` the assigned owner |
| contacts | branch (users can add), command_unit, rank, department, customer_type, linkedin_url |
| companies | customer_type, cage_code, uei |
| products | product_category, specifications, key_features, compliance_standards (markdown), spec_documents (up to 20 files), msrp, gsa_price, distributor_price, price_effective_date, price_expiry_date, berry_compliant, country_of_origin, lead_time, target_margin |
| quotes | customer_type, price_list, payment_terms, lead_time, berry_compliant, country_of_origin, shipping_address, ship_length/width/height/weight, ship_units, est_freight (in the quote's currency), notes_terms |
| lines | berry_compliant, lead_time, country_of_origin |
| users | position |
| teams | lead (who the team's members report to) |

Quote and deal discounts (`discount_type`, `discount_value`) are core since migration 0104, not package properties. The defense CRM got them by hand first, as non-native properties, on 2026-11-22.

Trade show follow-up uses the native `marketing_event_participations` fields (priority, follow-up status and date, notes); the package adds nothing there.

### Pipeline, labels, shared list

- Pipeline `defense` ("Defense BD") with 8 stages: Initial discussion, RFI/RFQ/RFP posted, In discussion or review, Passed to VAR or partner, Proposal or quote submitted, Customer review, Awarded (closed, won), Lost (closed). The existing sales stages are scoped to the `sales` pipeline so they do not show on the defense board.
- Association labels: Point of contact (deals to contacts), Partner company (partnerships to companies).
- Shared option list `product_categories`, linked to `product_category` on products, deals, partnerships, BOMs and marketing materials, seeded with Sensor, UAS, CUAS and Contract manufacturing. A value typed on any of the five reaches all of them.
- Dropdown values follow Matt's lists with these changes made on 2026-11-20: deals' RFP contract vehicle and the International customer type were archived on the defense CRM and dropped from the manifest.

## Views

**How records open since 2026-12-01 (also on the defense CRM).** A record's name opens it in its home view's panel; "Open record" inside that panel is the way to the native record page. Deals open at `defense-pipeline?mode=workspace&deal=<id>` (from BANT calculator "Open in pipeline", Opportunity velocity, Opportunity discovery after Push to pipeline, the dashboards), quotes at `quotations?period=all&quote=<id>` (Command dashboard, the deal panel), BOMs at `operations-bom?edit=<id>` (Scenario generator, Quotations), leads at `opportunity-discovery?tab=leads&lead=<id>` (Opportunity evaluator), trips at `travel-ops?trip=<id>&when=all`. Companies, contacts, tasks, escalations and invoices have no view and open their record pages. The deal panel in the Pipeline also lists the deal's quotes (queries `detail_quotes`) and trips (`detail_trips`, shown only when there are any) and links its company (`company_id` in `deals`); Trade show follow-up links a person's company. The OEM card's "Open" button is gone (Edit opens the panel). Command dashboard's pipeline buttons keep the region filter, BANT calculator's Pipeline button returns to the deal being scored, and My dashboard's deal links no longer set `owner=me`. Second pass the same day: the deal panel also lists the deal's partnerships (`detail_partnerships`, open at `partnerships?edit=<id>`) and the proposals of the deal's company (`detail_proposals`, "Proposals for this customer", open at `rfp-generator?edit=<id>`; proposals are associated with companies, not deals), each shown only when there are any. Partnerships (panel) and RFP generator (panel) link the company; Quotations has "Open in pipeline" under Opportunity and "Open contact" under Contact; an expense's trip in Travel ops opens the trip; a BOM part associated with a catalog product opens it in Product pricing (`product_id` in `parts`; parts not associated with a product stay text). Still plain text: the company on cards and rows (the whole card is the click target), and a partnership's "N opportunities" (the Pipeline has no partnership filter). Views need no `push: true`: the CRM adds the history step itself when a view opens a record (see `CustomView.tsx` setParams).

**Names and menu since 2026-12-01 (package 0.3.1, also applied on the defense CRM), which override the Menu column and the tab lists in the table below.** One name per view, the same in the menu, the page title and links to it, in sentence case: Command dashboard, My dashboard, Pipeline (`defense-pipeline`), Partnerships, Quotations, OEM integrations, Reports, Trade show follow-up, Opportunity discovery, BANT calculator, RFP generator, Scenario generator, Opportunity evaluator, Card scanner, Contacts, Product pricing, Marketing materials (`materials-library`), Org chart, Operations, Travel ops, Opportunity velocity. Menu: Command dashboard, My dashboard, then Business development (Pipeline, Partnerships, Quotations, OEM integrations, Reports, Trade show follow-up, Opportunity discovery), Tools (BANT calculator, RFP generator, Scenario generator, Opportunity evaluator, Card scanner), Resources (Contacts, Product pricing, Marketing materials), Operations (Org chart, Operations, Travel ops). Phone bar: Menu, Business dev (the two dashboards first), Toolkit (Tools and Resources together; 'Tools & more' was cut off on a 320px phone), Operations, then Search. One home for each thing: Partnerships has no OEM tab any more (a button opens OEM integrations), Reports has no trade show tab (a button opens Trade show follow-up), the native Documents menu item is gone (documents are the Documents tab of Marketing materials), the Pipeline has an Opportunity velocity button, and the Scenario generator's BOM button opens Operations, not the native BOMs table. On the defense CRM the Partnerships and Reports views were changed with small edits, so their live code still holds the unused `Integrations`, `IntegrationPanel` and `TradeShow` components and their queries; the repo files have them removed.

All 18 are published on the defense CRM. "Menu" is where the package's default menu puts them.

| Slug | Menu | What it does | Core features it uses |
|---|---|---|---|
| `command-dashboard` | Dashboard | Pipeline and weighted value, average PWIN, PWIN bands, stage strip, 12-month award forecast by category or customer type, category and region tables, partnership chart, recent deals; Cash flow tab from quotes and invoices | |
| `my-dashboard` | My Dashboard | Per-person cards and quick links, month calendar (next steps, tasks, trips), action items, my opportunities; Training checklist; Achievements and ranks computed from counts | `useViewSetting` |
| `defense-pipeline` | Business Development, Pipeline | Board by stage with drag to move, PWIN band totals, workspace list; clicking a board card or a row opens the deal in a side panel (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest) with an edit form (stage, value, PWIN, expected award, next step and date) above the details (contacts, time in stage, escalations, Score BANT); New opportunity opens a blank panel that creates the deal in the defense pipeline associated with a company, Red Star alert that creates an escalation plus a task for each person notified | `property_history` |
| `partnerships` | Business Development, Partnerships | Partner cards by status and product line; clicking anywhere on a card (or New partnership) opens it in a side panel beside the cards (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest), and an OEM integrations board (drag to move; clicking a card or New integration opens the same side panel as the OEM Integrations view) | |
| `quotations` | Business Development, Quotations | Quote Tracker by period (This Month to All Time) with totals; clicking a quote (or New Quote) opens the builder in a side panel beside the tracker (`quote` param, id or `new`; old `tab=new` links open it too; panel min(780px, 58%), full screen below 900px, Escape closes); the builder in Base44's sections (customer, partner/VAR, opportunity, kit BOM link, shipping and terms, notes, optional discount, totals). Lines go through the CRM's line items editor after the quote is saved as a draft. "Sent to customer" stands in for Base44's "PDFs exported" | `editLineItems` |
| `oem-integrations` | Business Development, OEM Integrations | Status counters that filter, cards by status, star toggles high priority; New/Edit opens a side panel beside the cards (full screen on phones, Escape closes) | |
| `defense-reports` | Business Development, Reports | Quick Reports: Base44's six report cards with filters, sent to the `ai-report` integration, shown as a structured report (last one kept per person). Trade Show Follow-Up Plan tab | automation `defense-ai-report`, `property_history`, `useViewSetting` |
| `bant-calculator` | Tools, BANT Calculator | Matt's questions and points; writes the four scores, `bant_answers` and PWIN to a deal, or creates the deal (company, customer type, category, vehicle, stage, value). Picking a deal loads `bant_answers`; a section with a saved score but no answers fills in the answers when only one set gives that score, otherwise shows the saved score with a note until the section is answered (published on the defense CRM 2026-12-01). Since 2026-12-02 `scripts/seed_defense_data.py` seeds random answers and derives the scores from them, and the 10 open defense-CRM deals were backfilled with the answers closest to their old random scores (scores and PWIN rescored to match, Timeline mostly to 10); the 2 closed seeded deals were left as they were | |
| `scenario-generator` | Tools, Scenario Generator | BOM cost against bid and competitor price: margin, risk, position, discount table | |
| `rfp-generator` | Tools, RFP Generator | Base44's RFP / RFQ Generator (added 2026-11-24): proposal cards (status, customer organization, type, solicitation, due date, draft preview). The customer organization is the associated company, picked from a list (the newest association wins; the kit cannot remove an association, so changing it leaves the old one) laid out as a workspace since 2026-11-24 (the user's request): proposals in a list on the left (status, customer, type, due date with days left or overdue, draft preview), the open or new proposal in a panel beside it (full screen below 900px, Escape closes) with "Details and draft" (fields, previous proposal template, notes for AI, Generate Proposal with AI, the draft drawn as a serif document page with a word count, a Rendered / Markdown switch and Copy; on a panel 900px or wider the fields and the page sit side by side and scroll apart) and "Product fit" (a catalog product against the proposal, kept in `fit_evaluation` as markdown). Base44's PDF, Email, Share and Delete card buttons are not built (the view frame cannot print, download or email); Open goes to the record page | automations `defense-rfp-generator` and `defense-opportunity-evaluator` |
| `opportunity-evaluator` | Tools, Opp. Evaluator | Catalog by category, Manage Products (feature and compliance chips, spec upload; New/Edit opens a side panel beside the cards), Evaluator (product, optional lead, PDF or text upload plus pasted text) calling `opportunity-evaluator`; result card and History, stored on a `leads` record | automation `defense-opportunity-evaluator`, file upload |
| `product-pricing` | Resources, Product Pricing | MSRP, GSA and distributor prices, margins, expiring price lists; clicking a row (or Add product) opens in a side panel (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest) with prices, cost, target margin, compliance and price dates | |
| `materials-library` | Resources, Marketing Materials | Marketing materials and documents by folder and type; clicking a row opens in a side panel (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest) with its fields and files; New material / New document opens a blank panel that uploads (one record per file); Manage folders (`edit=folders`) opens a panel to add, rename and remove folders, the Folder dropdown's choices, through the kit's addOption / renameOption / archiveOption (removing moves the folder's items to No folder, then archives the choice; until the CRM has those calls the panel says so) | file upload |
| `org-chart` | Operations, Team Hierarchy | Customer contacts by organization (clicking a contact opens in a side panel (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest); email and phone read-only because they hold lists); our teams under their leads | |
| `operations-bom` | Operations, Operations | BOM cards (COGS, target margin, price and profit at target, parts), margin projection matrix, New/Edit BOM in a side panel beside the list (with its parts, Edit parts opening the CRM line items editor, and the matrix; the address param focus=parts opens the panel at the parts; part cost reads unit_cost, else unit_price, as a fallback for BOM lines seeded before the seed set unit_cost) with "Read with AI" (PDF or CSV; fills COGS and saves parts as line items; Excel must be saved as CSV) | automation `defense-bom-reader`, file upload |
| `travel-ops` | Operations, Travel Ops | Trips with itinerary, budget against spend and approval; expenses with receipt upload (camera on phones). A trip row (or New trip, `trip=new`) opens in a side panel (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest) with the approval buttons (for the trip's approver and Super Admins) and budget; an expense row opens an expense panel (`expense` param) | file upload |
| `defense-velocity` | not in menu | Days per stage, bottleneck, days to win and lose | `property_history` |
| `opportunity-discovery` | not in menu | Sources directory (opens outside links), lead inbox with push to pipeline, intel topics; on every tab a card or row (or New source / Add a lead / New topic) opens in a side panel (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest) (`edit` for sources and topics, `lead` for leads) | `openUrl` / `ExternalLink` |
| `trade-show-follow-up` | not in menu (also a tab in Reports) | People met at events, hottest first, with follow-up buttons; clicking a person (`person` param) opens in a side panel (full screen below 900px, Escape closes, Save disabled until changed, Open record for the rest) for priority, follow-up status and date, notes and job title; email and phone read-only | |

The menu also has the Contacts object link and the native Card scanner. Sections and the phone bar: see the note at the top of this section.

View conventions used throughout: inputs with a fixed minimum width use `minWidth: 'min(Npx, 100%)'` so they fit a 360px phone. Four stat tiles stack one per row on phones in most views (left as is).

## AI features

Views call ten package automations (all but `defense-notify-team` call Claude) (`docs/automations.md`), with `runAutomation(key, input)` from `@pcrm/view` wrapped in a small `runAi` helper in each view: it throws the run's error when the run did not succeed, else gives back what the automation returned. Each automation answers `{ ok: true, ... }` or `{ ok: false, error }`, the same shapes the views always read. Each has its own HANDOFF in `automations/<key>.md` with every path and edge case. All four have `callable.from_views` for everyone, no triggers, `retries` 0 and `timeout_seconds` 120; a run acts as the viewer. All but `defense-notify-team` are `callable.read_only` (they change nothing in the CRM), so views run them without asking the viewer; `defense-notify-team` sends notifications, so the viewer is asked "Run the automation ..." first, as for record changes. Installs made before read_only existed keep asking until each automation's settings get `read_only: true` and it is published again.

| Automation | Called from | Calls Claude with | Scopes |
|---|---|---|---|
| `defense-opportunity-evaluator` | Opp. Evaluator (Evaluate), RFP Generator (Product fit) | the "anthropic" connection's `fetch` to the Messages API, `claude-sonnet-5-5`, max 2,500 tokens, the PDF as a document block | `connection:anthropic` |
| `defense-ai-report` | Reports (Generate) | `ai()` with a JSON schema, `claude-sonnet-5-5` at effort low, max 6,000 tokens | `ai` |
| `defense-bom-reader` | Operations (Read with AI) | the "anthropic" connection's `fetch`, `claude-sonnet-5-5`, max 4,000 tokens | `connection:anthropic` |
| `defense-rfp-generator` | RFP Generator (Generate Proposal with AI) | the "anthropic" connection's `fetch`, `claude-sonnet-5-5` at effort low, max 6,000 tokens, server-side refusal fallback; asks for 1,100 to 1,500 words; answers `truncated: true` at the cap | `connection:anthropic` |
| `defense-follow-up` | Pipeline deal panel (Draft follow-up) | `ai()` with a JSON schema, `claude-sonnet-5-5` at effort low, max 1,500 tokens | `ai` |
| `defense-notify-team` | Pipeline (Red Star alert), Command dashboard and RFP generator (Share) | `notify()`, the CRM's notification emails to chosen CRM users; no Claude | `notify_users` |
| `defense-intel-search` | My dashboard (Intel feed), Opportunity discovery (Intel topics) | `ai()` with web search (at most 5 searches) and a JSON schema, `claude-sonnet-5-5` at effort low | `ai` |
| `defense-lead-extract` | Opportunity discovery (Ingest from email) | `ai()` with a JSON schema, `claude-sonnet-5-5` at effort low | `ai` |
| `defense-ooo-email` | Travel ops trip panel (Write with AI) | `ai()` with a JSON schema, `claude-haiku-5-5` | `ai` |
| `defense-receipt-reader` | Travel ops expense panel (Read receipt) | the "anthropic" connection's `fetch`, `claude-haiku-5-5`, the photo or PDF as a block | `connection:anthropic` |

Why four use `fetch` and not `ai()`: `ai()` takes a text prompt only, and these send PDFs or photos. The cost of those calls is not counted in the run's cost or the monthly AI cap, and the connection's outside call stops after 30 seconds (measured earlier: evaluator about 18 s for a sample Army RFP PDF, RFP draft about 17 s, BOM about 4 s for a 5-part CSV, report about 11 s). Letting `ai()` take documents would remove both limits; not built.

To make them work on a tenant: install the package (the automations go in as drafts that are off), create a connection named `anthropic` of type anthropic in Settings > Connections with the tenant's Anthropic key (it is also the default for `ai()` when Settings > Automations names none), then an admin publishes each automation. They are called only from views, so they need no turning on (a view call checks only that the automation is published and `callable.from_views`).

Checked 2026-11-30 on the defense CRM: one Opportunity evaluator run and one RFP generator run succeeded; the user reported everything worked. When checked, the run history had no AI report or BOM reader runs.

The card scanner is native, not an integration: Claude Haiku 5.5 with the tenant's Anthropic key (Settings, Card scanner), Tesseract without one. It has Trade Show Mode (pick or create an event and a default priority; each scan also records the participation with that priority). Since 2026-12-01 the package's `card_scanner` key gives it three extra fields, read into their own contact properties: Branch or agency (`branch`, the dropdown; a value that is none of its choices is shown under the field and not saved, no choice is added), Command or unit (`command_unit`) and Rank or grade (`rank`, no longer folded into the job title). Set on install only when the CRM has no extra fields yet; change them in Settings > Card scanner > Extra fields. Tesseract leaves them empty.

## Quote template

`templates/defense-quote.liquid` with `templates/defense-quote.queries.json`, installed by the manifest's `document_templates` (package 0.2.0, migration 0167) as "Defense quote", published and the default quote template. It is the Standard quote plus: quote number and date, the partner or VAR ("Through partner", the first associated partnership), Berry, country of origin, lead time and customizations per line (the Berry column only when a line has one), estimated freight and the total with freight under the total (apart from the quote's amount, as in the Quotations view), a "Terms and shipping" block (payment terms, lead time, Berry, country of origin, pricing basis, ship to, size and weight in the chosen units), "Kit contents" from the associated BOM (query `kit_parts`: part names, SKUs and quantities only, never costs, since the page goes to customers) and "Notes and special terms" (markdown shown as plain text with its line breaks; there is no markdown filter in the template engine). Empty fields leave their rows and blocks out. The seller logo shows top right when the CRM has one.

Checked 2026-11-28 on a throwaway cluster: the install created it as the default, it rendered a seeded quote (company, partner, two lines, a BOM with two parts, a 10% discount, freight) with no warnings and the right totals, and the page was looked at as a screenshot and a local Chrome PDF. Not printed through the server's PDF renderer.

On the defense CRM since 2026-11-30: "Defense quote" (template 0000000002) is published and the default quote template, with "Standard quote" kept as the other choice (checked 2026-12-01 with the MCP `list_document_templates`). To put it on another tenant, re-run the installer there; it adds only what is missing, and a template already named "Defense quote" is left alone.

## Core features the package relies on

All built and on main. Listed so nobody rebuilds them.

| Feature | Where |
|---|---|
| Package install (migration 0091), package views (`publish_views`), package menu (0098) | `api/src/packages.ts` |
| Stage and property history for views (0089) | `view_data.property_history` |
| Per-user view settings (0090) | `useViewSetting`, `/v1/views/:slug/settings` |
| File upload and file properties from views | kit `uploadFile`, `FileInput` (`capture` for phone cameras), `FileImage`, `FileLink`, `openFile` |
| Outside links from views | `openUrl`, `ExternalLink`; the viewer confirms the domain |
| Line items editor from a view | `editLineItems(object, id)` |
| Email, print, CSV and quote PDF from a view (built 2026-12-01 for this package) | kit `composeEmail` (the record page's composer over the view, `web/src/components/ViewEmailComposer.tsx`), `downloadFile` with `toCsv`, `printDocument` with `markdownToHtml` and `escapeHtml` (a hidden frame with no scripts and no outside requests, `web/src/lib/print-document.ts`), `downloadQuotePdf`; host side in `web/src/pages/CustomView.tsx` |
| Card scanner extra fields (built 2026-12-01) | manifest `card_scanner.fields`, `api/src/card-scan-fields.ts`, Settings > Card scanner |
| Multi-currency totals (0068a) | `amount_base`, `view_data.convert_currency` |
| Quote PDF and page as Liquid document templates (migration 0080, built-in "Standard quote") | document templates (MCP `save_document_template_draft`, the template editor). The old Settings, Quote document page was removed 2026-11-04. The package ships its own "Defense quote" (see Quote template below) |
| Quote, deal and invoice discounts (0104) | `web/src/lib/lines.ts` `parentTotals` |
| Shared option lists (0097) | manifest `option_lists` |
| Sidebar sections with icons and flyouts | `web/src/components/Sidebar.tsx` |
| Email: Gmail and Outlook sending, autolog, Postmark campaigns, notification emails for mentions and tasks | `api/src/mailbox/`, `api/src/email/`, `api/src/notifications/` |

## Still to do

From Matt's app: everything on the 2026-12-01 gap list was built that day (package 0.4.0, see "Built 2026-12-01" below) and is on the defense CRM, `travel-ops` in its v0.4.8 version since 2026-12-31. Left there: turn on the six automations that are off (`defense-follow-up`, `defense-notify-team`, `defense-intel-search`, `defense-lead-extract`, `defense-ooo-email`, `defense-receipt-reader`) when they are wanted, and try a real trip approval, also as someone who is not a Super Admin.

### Built 2026-12-01 (package 0.4.0)

| View | What was added |
|---|---|
| `defense-pipeline` | Deal panel: Draft follow-up (optional "What should it ask for?", `defense-follow-up` from the deal, point of contact and 10 newest notes, then Open in email or Copy). Board cards: an email button (composer on the deal, to the point of contact) and owner and region selects that save at once. Red Star alert: still the escalation plus a task per person, and now `defense-notify-team` emails them (a failed email leaves a warning, the alert stands). Queries `poc_emails`, `detail_notes`; `detail_contacts` reads rank |
| `rfp-generator` | Warning when a draft hit the length cap (`truncated`); on a saved proposal: Print or PDF, Email (composer on the proposal with the draft), Share (teammates plus a message through `defense-notify-team`, and Copy link to `?edit=<id>`), Delete (the CRM's Delete dialog). Query `users`. Not on the list rows (each row is one button) |
| `quotations` | "PDFs exported" replaces the "Sent to customer" stand-in (quotes in the period with `pdf_exports` > 0, total downloads as the hint); Download PDF in the quote panel (`downloadQuotePdf`, then `pdf_exports` + 1 and `last_pdf_export`); refused with the reason for a draft or a quote with no customer link |
| `opportunity-discovery` | Lead inbox: Ingest from email (paste, or pick one of the 50 newest logged emails; `defense-lead-extract`; check the fields, then Create lead with source Email and the email associated); address param `ingest=1`. Intel topics: cards with saved findings, Search now and Search all (`defense-intel-search`, saved in `findings` and `last_searched`). Query `recent_emails` (HTML stripped in the view) |
| `my-dashboard` | Tabs Opportunity discovery (`tab=discovery`: my new and reviewed leads, counts by status, links into the discovery view) and Intel feed (`tab=intel`: newest findings across topics, topics never searched, Search all) |
| `travel-ops` | Trip panel: Out-of-office email field with Write with AI (`defense-ooo-email`, destination left out unless switched on) and Copy; Approver and Point of contact while away selects; only the named approver or a Super Admin approves, rejects or changes the approval details, nobody else names themselves approver, and only a Super Admin changes the approver of a saved trip or saves a trip straight as approved or completed (past trips); the API enforces it for the package's own trips object (`api/src/trip-approval.ts`); Approval request with Print or PDF and Email (to the approver, logged on the trip; disabled while there are unsaved changes). Expenses: Read receipt (`defense-receipt-reader`, photos shrunk to 1,600 px) fills the form, a warning for non-USD receipts. Export CSV on trips and expenses (follows the filters) |
| `command-dashboard` | Print or PDF (headline stats, stage, forecast, category, region and recent deals) and Share (`defense-notify-team` with a key numbers summary) |
| `materials-library` | Row picking on both lists with Email selected (pick a contact, the composer on the contact with up to 20 of the picked files attached), plus Edit all and Delete all |

Core: kit `composeEmail`, `downloadFile`, `toCsv`, `printDocument`, `markdownToHtml`, `escapeHtml`, `downloadQuotePdf`, and `title` / `ariaLabel` on `Button` (see Core features). The card scanner reads branch, command or unit, and rank as their own fields (manifest `card_scanner`). It also reads a card that lists several people, each saved as their own contact (core, every CRM).

Checked: API typecheck and 284 tests, web build, SQL suite, and on a throwaway cluster the 0.4.0 install (every view query passes the install check) plus `scripts/package-views/smoke.mts` (every query run for real, every view rendered in 54 param states, all clean). The seed (`seed-defense.sql`: user and contact emails are JSON lists now; product categories come from the package) and the smoke test (new states, a `window` stand-in, the user lookup) were fixed for the current schema. Not checked: any automation against Claude, printing, the composer opened from a view, downloads, the receipt photo shrink in the frame, and any layout (desktop or phone).

Package and installer:

- Activities on the package's objects (2026-12-23): partnerships, OEM integrations, proposals and leads show calls and emails (`activities` in the manifest; migration 0210 where the package is installed already). The other objects show notes and tasks only; an admin can change either in Settings > Objects.
- No upgrade path (version-aware changes to owned items) and no uninstall.
- No manifest key for tenant switches (such as turning gamification off).
- The `leads` object's future (see Data model).
- The old worktree `.claude/worktrees/defense-package` can be removed once nobody needs it.

## Reference: Matt's app

Matt's app has 14 record types and these pages (sidebar order). Read 2026-11-03 and again for the Quotations, OEM Integrations, Opportunity Evaluator, Reports and Operations pages on 2026-11-22.

| Group | Page | Here |
|---|---|---|
| | Command Dashboard | `command-dashboard` |
| | My Dashboard (Home, Opportunity Discovery, Intel Feed, Training, Achievements) | `my-dashboard`, `opportunity-discovery` |
| Business Development | Pipeline (board, Opportunity Workspace, Velocity, Draft Follow-up, Red Star) | `defense-pipeline`, `defense-velocity` |
| | Partnerships | `partnerships` |
| | Quotations | `quotations` |
| | OEM Integrations | `oem-integrations` |
| | Reports (six AI reports, Trade Show Follow-Up Plan) | `defense-reports`, `trade-show-follow-up` |
| Tools | BANT Calculator | `bant-calculator` |
| | RFP Generator | `rfp-generator` |
| | Scenario Generator | `scenario-generator` |
| | Opp. Evaluator | `opportunity-evaluator` |
| | Card Scanner (Trade Show Mode) | native Card Scanner |
| Resources | Contacts, Org Chart | Contacts object, `org-chart` |
| | Product Pricing | `product-pricing` |
| | Marketing Materials, Documents | `materials-library`, Documents object |
| Operations | Team Hierarchy | `org-chart` |
| | Operations (BOMs, margins) | `operations-bom` |
| | Travel Ops (trips, itineraries, expenses) | `travel-ops` |

Mapping of his record types: Opportunity to deals; Contact to contacts plus the company; Product and ProductPricing merged into products; Quote to quotes and lines; Cash Flow invoices to invoices; TeamMember to users and teams; trade show events to marketing events; TradeShowFollowUp to marketing event participations; Itinerary folded into trips; the rest are the custom objects above.

**BANT scoring** (as built in `bant-calculator.tsx`; Matt's numbers):

- **Budget (25):** budget exists (5); funding amount (above $5M 10, above $3M 8, above $1M 6, above $500K 4, above $100K 2, else 0); funding line assigned (5); product priority (1st 5, 2nd 3, 3rd 1)
- **Authority (25):** approving officer grade (O-6 15, O-7 12, O-8 9, O-9 6, O-10 3, Civilian/SES/CO 11, unknown 0); contract vehicle identified (yes 10, partial 5, unknown 0)
- **Need (25):** event-based need (10); existing program (none 5, building 3, active 0); incumbent vendor (none 5, weak 3, strong 0); customer product knowledge (qualified operators 5, unqualified 3, none 0)
- **Timeline (25):** 120 to 180 days 25, 6 to 12 months 20, 12 to 18 months 15, 18 to 24 months 10, over 24 months 0

PWIN is set to the BANT total as a percent; reps may override it on the deal.

## Controlled information (CUI)

Researched 2026-12-31, nothing built. General guidance, not legal advice.

- The defense CRM on ProfitPad's server is for demos only. Never put CUI in it.
- Hiding protected deals with permissions is not enough: once CUI is in a CRM, the rules cover that whole CRM. Use a separate protected install, or keep CUI out.
- A protected install needs a US government-ready cloud, FIPS 140-3 validated encryption in the operating system and in every container (today's images do not have it), Strict mode, approved people and computers, and backups and logs in approved services.
- The AI automations call Anthropic directly, so they would have to be off or moved to an approved service.

## Open questions for Matt

- **"CLASSIFIED • FOUO" footer** in his app. Not reproduced. FOUO has been replaced by CUI marking in DoD use, and a label implying the system may hold controlled information is a compliance claim this CRM cannot back. (General guidance, not legal advice.)
- **Export control.** CUAS and UAS products can fall under ITAR or EAR. Should products carry an export classification (USML category or ECCN) and deals an export license status? Not in the package; flagged as a likely need, unverified.
- **Stage list.** His records used two stage sets; the package uses the newer one. Confirm it is final.
- **Gamification.** Achievements and military ranks: wanted by buyers or a demo flourish? They are on for everyone, with no switch.
- **Lead inbox.** If the `leads` object goes, where should evaluator runs and incoming tenders live?
