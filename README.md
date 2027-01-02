# ProfitPad CRM

An object-based CRM in the spirit of HubSpot: contacts, companies, deals, quotes, invoices, forms, email and your own custom objects, built so that almost every change (new objects, properties, calculations, permissions) can be made safely by AI or by an admin. The rules live in the database itself, in `meta.*` functions, so a change that breaks them is refused no matter who makes it.

- **Database:** Postgres. One real, typed column per property, one association table, enum metadata in the database, explicit merges and deletes.
- **API:** TypeScript + Fastify. The OpenAPI document is generated from the live schema, so it changes as objects and properties do.
- **Web app:** React + Vite. Table views, record pages, settings, users and roles, public quote, invoice, form and booking pages.
- **Sign-in:** Google or Microsoft for people (no passwords); API keys for scripts and jobs; OAuth for apps a user connects, including AI assistants through the built-in MCP server.

MIT licensed.

## Setting up the CRM

**The easy way: set it up with AI.** Start a new conversation with an AI assistant (Claude, ChatGPT or another), then copy this message and send it:

```
Help me setup the ProfitPad CRM. Here's the instructions: https://raw.githubusercontent.com/profitpad-inc/profitpad-crm/refs/heads/main/SETUP_WITH_AI.md
```

The assistant walks you through everything, one step at a time: buying the server, DNS, Google sign-in, the install, connecting the assistant to the CRM, your team, backups, Postmark email, address autocomplete and the rest. Once the CRM is connected, the assistant checks each step itself through the CRM's setup checklist.

Or by hand:

1. [Get a server](https://github.com/profitpad-inc/profitpad-crm#1-get-a-server)
2. [Install Docker](https://github.com/profitpad-inc/profitpad-crm#2-install-docker)
3. [Point your address at the server](https://github.com/profitpad-inc/profitpad-crm#3-point-your-address-at-the-server)
4. [Create a sign-in app](https://github.com/profitpad-inc/profitpad-crm#4-create-a-sign-in-app)
5. [Run the installer](https://github.com/profitpad-inc/profitpad-crm#5-run-the-installer)
6. [Set up HTTPS](https://github.com/profitpad-inc/profitpad-crm#6-set-up-https)

## Install

Everything runs in Docker from published images: there is nothing to clone or build.

### 1. Get a server

A Linux server with a public IP address, ports 80 and 443 open, and at least 2 CPU cores, 4 GB of memory and 50 GB of storage. Any server works: a Google Cloud, AWS or other VM, or your own machine. [Server size](#server-size) lists what larger installs need.

### 2. Install Docker

Docker with the compose plugin:

```bash
curl -fsSL https://get.docker.com | sudo sh
```

### 3. Point your address at the server

Create a DNS record (an A record) for your address, e.g. `crm.example.com`, pointing at the server's public IP address. Use your own name in place of `crm.example.com` throughout.

### 4. Create a sign-in app

People sign in with Google or Microsoft, so set up at least one of these. The installer asks for the IDs and secrets; you can also leave them blank and fill in `.env` later.

- **Google:** a Google OAuth client of type Web application, with the redirect URI `https://crm.example.com/v1/auth/google/callback`
- **Microsoft:** a Microsoft Entra app registration with a client secret, with the Web redirect URI `https://crm.example.com/v1/auth/microsoft/callback`

[docs/self-hosting.md](docs/self-hosting.md#2-sign-in-apps) has the step by step for each.

### 5. Run the installer

On the server:

```bash
sudo mkdir -p /opt/profitpad-crm && cd /opt/profitpad-crm
sudo curl -fsSLO --retry 6 --retry-delay 5 https://github.com/profitpad-inc/profitpad-crm/releases/latest/download/install.sh
sudo bash install.sh
```

The installer asks for your address, which sign-in to use (Google, Microsoft or both) and the first admin's email. It writes `.env` and `db.env` with new random passwords and keys, pulls the images and starts everything. The CRM listens on `127.0.0.1:8080` (or the next free port; the installer says which).

**Back up `.env` and `db.env`.** The keys in them cannot be recovered from the server's data.

### 6. Set up HTTPS

The installer leaves ports 80 and 443 free, so your reverse proxy can serve your address over HTTPS and forward it to the CRM's port. With nginx:

1. Get the certificate first: `sudo certbot certonly --nginx -d crm.example.com`.
2. Copy [`deploy/install/nginx-proxy.conf`](deploy/install/nginx-proxy.conf) into your nginx sites and set your address and the CRM's port in it (its comments walk through it).
3. Enable the site and reload nginx: `sudo nginx -t && sudo systemctl reload nginx`. Do not run plain `certbot --nginx` on this file: it adds TLS settings nginx then refuses as duplicates.

Then open your address and sign in with the admin's Google or Microsoft account. That's the whole install.

### Other install options

You don't need any of these for a normal install. Each one replaces `sudo bash install.sh` in step 5.

- **No reverse proxy at all.** Only if nothing else runs on the server: `sudo PCRM_BEHIND_PROXY=off bash install.sh` lets the CRM take ports 80 and 443 and get its own HTTPS certificate, and you skip step 6.
- **A different port.** `sudo PCRM_BEHIND_PROXY=8090 bash install.sh` starts looking for a free port at 8090 instead of 8080.
- **A second install on the same server** (a demo, say). `sudo PCRM_INSTANCE=demo bash install.sh` puts it in its own folder on the next free port. See [several installs on one server](docs/self-hosting.md#several-installs-on-one-server).

### Server size

Pick the row that covers both your record count and how many people use the CRM at the same time.

| Level | vCPU | Memory | Disk | Total records, up to | Concurrent users, up to |
|---|---|---|---|---|---|
| Minimum | 2 | 4 GB | 50 GB | 250,000 | 50 |
| **Base (tested)** | **2** | **8 GB** | **100 GB** | **1,500,000** | **50** |
| **Base plus (tested)** | **4** | **8 GB** | **160 GB** | **1,500,000, plus 1,200,000 activities** | **150** |
| **Medium (tested)** | **4** | **16 GB** | **100 GB** | **1,500,000** | **300** |
| Large | 8 | 32 GB | 200 GB | 3,000,000 | 500 |
| Extra large | 16 | 64 GB | 400 GB | 3,000,000 | 900 |

- **Base** was measured (2026-11-27): 1M contacts, 200k companies, 300k deals and 1.6M associations on a Google Cloud e2-standard-2 (2 vCPU, 8 GB), shared with another CRM install, ERPNext and n8n. At the activity of about 65 people (4.5 actions a second, edits included), pages answered in 190 ms (median) and 2 s at worst for 95% of them, with no errors (v0.2.44); the slow ones were filters on associated records' properties and the sidebar search. The test simulated fewer, much faster users, so the 50 is worked out from the number of actions a second, not measured with 50 people. Every row other than Base, Base plus and Medium is an estimate scaled from those tests. Large and Extra large scale Medium's 300 users by the CPU count, assuming each doubling adds about 75% rather than 100% (Postgres does not scale perfectly across cores), and they hold twice the records, which costs some of that gain.
- **Medium** was measured (2026-11-28, v0.2.57): the same data on an e2-standard-4 (4 vCPU, 16 GB) as the only CRM on the server, with users paced like real people (an action about every 15 seconds). Pages stayed at about 140 ms (median) and under 375 ms for 95% of them up to 300 users, and under 2 s for 95% at 400; at 500 the 95% mark reached 5 s. No request failed. The database's CPU is what runs out. The table says 300 to leave room for background work such as list refreshes and campaign sends, which the test did not include.
- **Base plus** was measured (2026-12-27, v0.4.1) on hosting.com's Linux VPS 8GB (4 vCPU, 8 GB, 160 GB), with the same 1.5M records plus 500,000 emails, 250,000 texts, 250,000 calls and meetings, 200,000 tasks and 1M page views. With Medium's test (tables, searches, record pages, edits) it stayed under 0.81 s for 95% of actions up to 500 users. With the whole CRM in use (activities, home page, lists, reports, custom views) it stayed under 1.7 s for 95% of actions at 150 and 200 users, and reached 5.2 s at 300; again the CPU ran out, not memory. That result leaves out ten pages with a slow associated-record lookup (the built-in Prospecting page and nine custom views): at this record count eight of them pass the 10 second limit even with one user, and with the other two included the test stopped at 150 users. That is a fault in the CRM, not a limit of the server; see `scripts/stress/RESULTS.md`, round 6. Medium was not tested with the whole CRM in use, so expect fewer than its 300 users when activities and reports are used heavily.
- **Total records** counts every record (contacts, companies, deals, tickets and so on). The work behind searching and opening tables grows with the number of records, so more records means fewer users on the same hardware.
- **Concurrent users** means people actively working at the same moment, each opening a page or running a search every 15 seconds or so. The number of people with accounts can be several times higher.
- **Memory** is mostly database cache. Once the database is larger than memory, tables and searches slow down sharply.
- **Disk:** plan on about 4.5 GB per million records (record history is most of it), plus room for backups and file uploads. The tested 1.5M records (1M contacts, 200k companies, 300k deals, with 1.6M associations) take 7.0 GB of database (measured 2026-11-28): 4.4 GB record history, 1.0 GB contacts, 0.7 GB associations, 0.4 GB companies and deals, 0.3 GB unique-value lookups, the rest smaller tables. Each figure includes the table's indexes. With 1.2M activities, 1M page views and 3.05M associations added, the database takes 14 GB (measured 2026-12-27), 8.2 GB of it record history.
- **Sharing a server** with other apps means sizing for all of them together.

**Google Cloud cost estimates** (as of 2026-11-28, supplied by ProfitPad; prices change, so check the Google Cloud pricing calculator before buying):

| Type | vCPU | Memory (GB) | Storage (GB) | Cost (CA$ per month) | Concurrent users at 1.5M records |
|---|---|---|---|---|---|
| e2-medium | 2 | 4 | 50 | $30 | Not recommended (see Minimum: 250,000 records) |
| **e2-standard-2** | **2** | **8** | **50** | **$54** | **50 (tested)** |
| custom (4/8) | 4 | 8 | 50 | $90 | About 150 (estimate; tested on a hosting.com server of this size) |
| **e2-standard-4** | **4** | **16** | **50** | **$103** | **300 (tested)** |
| custom (8/16) | 8 | 16 | 50 | $175 | About 500 (estimate) |
| custom (8/16) | 8 | 16 | 100 | $180 | About 500 (estimate) |
| e2-standard-8 | 8 | 32 | 50 | $201 | About 500 (estimate) |
| e2-standard-8 | 8 | 32 | 100 | $206 | About 500 (estimate) |

Of these, only e2-standard-2 (Base) and e2-standard-4 (Medium) have been load tested; see the notes under the size table. The 4 vCPU custom machine has the size of the Base plus row, which was tested at hosting.com; a Google Cloud CPU may be faster or slower. The 8 vCPU rows scale Medium by about 75% per doubling of CPU; extra memory does not add users at this record count, it leaves room to grow.

**Postgres memory** is worked out each time the database container starts, from the server's memory split evenly between the CRM installs on the server, so after resizing the server a restart (`sudo docker compose up -d`, or rebooting) is all it takes. Each install's database counts itself in with a file named after its container in `/var/lib/profitpad-crm/pg-installs`, and a database only counts when it starts: after adding an install (or updating several from before 2026-11-28, one after another), restart the ones that started earlier (`sudo docker restart pc-db`, say) so they make room; when you take an install off the server, take its file out of that folder too and restart the others. The values chosen are in the database's log (`sudo docker compose logs db | grep "postgres memory"`). To plan on a different amount (other apps on the server, say), put `PCRM_PG_MEMORY_MB=4096` in `.env` (or run the first install with it); to set one value outright, put its key from the table below in `.env`. Updating an install from before 2026-11-28 removes the sizes the installer used to write into `.env`, and keeps any you added yourself.

| Memory for this install | `PCRM_PG_SHARED_BUFFERS` | `PCRM_PG_EFFECTIVE_CACHE_SIZE` | `PCRM_PG_WORK_MEM` | `PCRM_PG_MAINTENANCE_WORK_MEM` |
|---|---|---|---|---|
| 4 GB | 1GB | 3GB | 16MB | 256MB |
| 8 GB | 2GB | 6GB | 32MB | 512MB |
| 16 GB | 4GB | 12GB | 32MB | 1GB |
| 32 GB | 8GB | 24GB | 64MB | 1GB |
| 64 GB | 16GB | 48GB | 64MB | 1GB |

Two installs on one 8 GB server each use the 4 GB row. `PCRM_PG_RANDOM_PAGE_COST` stays at 1.1, which suits SSD disks.

### Updating

```bash
cd /opt/profitpad-crm && sudo bash install.sh
```

That fetches the release's compose file, pulls the new images, applies database migrations and restarts. Your settings are never overwritten. To stay on a release line, set `PCRM_VERSION=1` (any 1.x) or an exact version such as `1.4.0` in `.env`.

### What's running

| Container | What it does |
|---|---|
| `pc-web` | Caddy: HTTPS, the web app, and every API path on the same address |
| `pc-api` | the API |
| `pc-db` | Postgres 15 |
| `pc-renderer` | headless Chromium for quote PDFs and custom view previews, with no internet access |
| `pc-migrate` | sets up the database and applies new migrations on every start, then exits |

Useful commands, run in `/opt/profitpad-crm`:

```bash
sudo docker compose ps                                              # status
sudo docker compose logs -f api                                     # logs (or web, db, ...)
sudo docker compose run --rm migrate add-admin you@example.com First Last   # another admin
sudo docker compose up -d                                           # apply .env changes
```

[docs/self-hosting.md](docs/self-hosting.md) covers every setting, backups and restores, rolling back, calendars, Stripe payments, Postmark email and the rest.

## Using it

**People** sign in with Google or Microsoft when their verified email matches an active user record. There is no self sign-up: admins add users in Settings > Users. What each person sees comes from their roles (Settings > Roles): an admin role gives full access, other roles grant read, create and edit, and delete per object and limit which records are visible. A user with no role can sign in but sees nothing. The database refuses to deactivate, archive or delete the last admin.

**Scripts and integrations** use API keys (`pcrm_...`), made by admins in Settings > API keys. A key acts as one user and never does more than that user may. The API reference is at `https://<your address>/docs`.

**AI assistants** such as Claude connect to the MCP server at `https://<your address>/mcp` (also shown in Settings > Connected apps): add it as a connector and sign in when asked. Connected apps get short-lived OAuth tokens limited to read, or read and write; users see and disconnect them in Settings > Connected apps, and admins can block an app for everyone.

## Development

| Path | What it is |
|---|---|
| `api/` | The API (`npm run dev`, `npm run typecheck`, `npm test`, `npm run create-key`) |
| `web/` | The web app (`npm run dev`, `npm run build`); `Caddyfile` and `Dockerfile` for the web image |
| `db/migrations/` | Schema, in order, applied by `db/migrate.sh` and tracked in `meta.migrations`. `0000_baseline.sql` is the whole schema as of 2026-11-04; new migrations start at `0089`. Applied files are never edited; fixes go in new files. |
| `db/bootstrap/` | Roles and database settings, run as the superuser before the migrations |
| `db/tests/` | SQL assertions, run by `db/test-local.sh` |
| `db/Dockerfile` | The migrate image (`db/entrypoint.sh`) |
| `deploy/install/` | The compose file, installer and nginx template that installs use |
| `deploy/renderer/` | The renderer image |
| `scripts/` | Sample data generator |
| `docs/` | Architecture, rules, property types, hosting |

### Running it locally

You need Node 22.9 or newer and a Postgres database. `./db/test-local.sh` builds a throwaway one with Homebrew Postgres on port 5499, with every migration applied (it also runs the SQL tests).

```bash
cd api && cp -n .env.example .env && npm install
npm run create-key -- --name "Setup" --scopes admin --bootstrap   # 24-hour key for a database with no users yet
npm run create-key -- --name "Me" --scopes admin --user <user id>  # a key acting as an existing user
npm run dev                                                        # http://127.0.0.1:3000/docs
```

In a second terminal:

```bash
cd web && npm install && npm run dev                               # http://localhost:5173
```

Sign in with the API key, or with Google or Microsoft once their client ID and secret are set in `api/.env`. To fill the database with sample records, run `python3 scripts/generate_sample_data.py` and paste an API key when it asks (`PCRM_API_URL` points it at an API other than `http://127.0.0.1:3000`).

### Database changes

Add a new file to `db/migrations/` (the next number), then:

```bash
./db/test-local.sh       # applies every migration to a throwaway database and runs the SQL tests
```

Installs apply new migrations on their own when they update. To apply them to a database by hand: `PGHOST=... PGPORT=... ./db/migrate.sh`.

### Images and releases

`.github/workflows/images.yml` builds four images (`api`, `web`, `migrate`, `renderer`) for amd64 and arm64 and publishes them to `ghcr.io/profitpad-inc/profitpad-crm-*`:

- every push to `main` publishes `:main`
- a version tag publishes `:X.Y.Z`, `:X` and `:latest`, and a GitHub release with `docker-compose.yml` and `install.sh` attached

To cut a release, put its version at the top of `CHANGELOG.md` (`## vX.Y.Z (YYYY-MM-DD)`) and push that to `main`: once CI passes, `.github/workflows/release.yml` makes the tag. Do not create the release by hand (`gh release create`): the workflow's release job fails if one already exists.

To try local changes in the full setup, build the images yourself (`docker build -t ghcr.io/profitpad-inc/profitpad-crm-api:dev api`, likewise `web`, `db` as `-migrate` and `deploy/renderer` as `-renderer`) and set `PCRM_VERSION=dev` in an install's `.env`.

## Documentation

- [docs/self-hosting.md](docs/self-hosting.md): installing, settings, updates, backups, optional features
- [docs/architecture.md](docs/architecture.md): schemas, base columns, object codes, associations, database roles, API layout, sign-in, OAuth and MCP
- [docs/RULES.md](docs/RULES.md): rules for changing a tenant (naming, codes, calculations, reporting, destructive actions)
- [docs/property-types.md](docs/property-types.md): property types and their options
- [CHANGELOG.md](CHANGELOG.md): what changed in each release
- [docs/history.md](docs/history.md): dated log of releases and decisions, to search rather than read
- [HANDOFF.md](HANDOFF.md): current state and what's next, written for whoever picks up the work next, human or AI
- [CREDITS.md](CREDITS.md): the people (and the AI) who helped build ProfitPad CRM

## License

[MIT](LICENSE)

## Thanks

- **Chris Becher**, for leading the development and testing of ProfitPad's technical builds
- **Matthew Parsons**, for the Base44 app the Defense CRM package is modeled on
- **Vitaly Kan**, for founding ProfitPad and providing insight on the AI tooling that the CRM needs
- **Matthew Becher**, for being a beta tester and providing insight on many of the core features that the CRM would need
- **Claude**, for building everything 💯

More in [CREDITS.md](CREDITS.md).
