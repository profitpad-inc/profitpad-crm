# Self-hosting ProfitPad

How to run your own copy of ProfitPad on one Linux server, from published images: nothing to clone or build. Any server with Docker works (a Google Cloud, AWS or other VM, or your own machine).

Rather be walked through it? [SETUP_WITH_AI.md](../SETUP_WITH_AI.md) is a file to give an AI assistant: it guides you through all of this, step by step, and once the CRM is connected to the assistant it checks each step through the MCP's setup checklist.

Storing health records (PHI)? Work through [hipaa.md](hipaa.md) as well: it is the checklist for the cloud account, the server, sign-in, Strict mode and integrations.

Taking an install down for good (a client leaving)? [offboarding.md](offboarding.md): a full export for the client, `install.sh --destroy` on the server, the bucket, logs, disks and snapshots, and a certificate of destruction.

## What runs where

Everything runs in Docker, from `docker-compose.yml`:

| Service | What it is |
|---|---|
| `web` | Caddy: the UI and every API path, all on one address such as `https://crm.example.com`, on `127.0.0.1:8080` behind your reverse proxy (or on 80 and 443 with its own HTTPS certificate, see [HTTPS and ports](#https-and-ports)) |
| `api` | the API (Node) |
| `migrate` | sets up the database and applies new migrations on every start, then exits; the API waits for it |
| `db` | Postgres 18, or 15 on an older install that has not [moved](#postgres-version), reachable only inside Docker |
| `renderer` | headless Chromium; prints quote PDFs and renders custom views, with no internet access |
| `backup`, `backup-bucket`, `restore` | nightly encrypted backups to your bucket (or Google Drive or OneDrive), and restoring them ([Backups](#backups)); never started by `up`, the backup timer runs them |
| `export` | one archive of everything (CSV per object, associations, the stored files, a `pg_dump`, a README) for a client who leaves ([offboarding.md](offboarding.md)); never started by `up` |

Images come from `ghcr.io/profitpad-inc/profitpad-crm-*`. Data lives in Docker volumes: `pcrm_db_data` (the database), `pcrm_files` (uploads), `pcrm_models` (the speech model for call transcripts, about 700 MB, downloaded by itself from our GitHub releases in a quiet moment after the install unless transcripts are off in Settings > Calling), `pcrm_caddy_data` (certificates), `pcrm_backup` (backups on their way to or from your bucket), `pcrm_backup_status` (the last backup's result), and `pcrm_update` and `pcrm_update_status` (updates asked for from inside the CRM).

There is no password sign-in. People sign in with Google or Microsoft, and only people who already have a user record with that email get in. The installer creates the first one; after that, admins add users in the app.

## 1. Before you start

- A Linux server with a public IP address, ports 80 and 443 open, and at least 2 CPU cores, 4 GB of memory and 50 GB of storage (the renderer is capped at 1 GB; the API and Postgres need room beside it).
- A reverse proxy on the server that does HTTPS for your address, such as nginx with certbot ([HTTPS and ports](#https-and-ports)). Without one, install with `PCRM_BEHIND_PROXY=off` and the CRM takes ports 80 and 443 itself. [Server size](../README.md#server-size) lists what larger installs need.
- Docker with the compose plugin: `curl -fsSL https://get.docker.com | sudo sh`
- One DNS record (an A record) pointing your address, e.g. `crm.example.com`, at the server. Use your own name throughout.
- A Google Cloud project or a Microsoft Entra tenant for sign-in (step 2).

## 2. Sign-in apps

Set up at least one of these. The installer asks for the IDs and secrets; you can also leave them blank and fill in `.env` later.

**Google:** in Google Cloud, configure the OAuth consent screen (scopes `openid`, `email`, `profile`; "Internal" limits sign-in to your Google Workspace) and create an OAuth client ID of type Web application with both redirect URIs: `https://crm.example.com/v1/auth/google/callback` (signing in) and `https://crm.example.com/v1/calendar/google/callback` (calendars). In the same project, turn on every Google API the CRM uses at once, with [this link](https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com,meet.googleapis.com,places.googleapis.com,geocoding-backend.googleapis.com,maps-backend.googleapis.com): Gmail, Google Calendar, Google Meet, Places (New), Geocoding and Maps JavaScript.

**Microsoft:** in the Microsoft Entra admin center, App registrations, New registration, with both Web redirect URIs: `https://crm.example.com/v1/auth/microsoft/callback` (signing in) and `https://crm.example.com/v1/calendar/microsoft/callback` (calendars). Under Certificates & secrets, create a client secret. Keep the application (client) ID and the secret.

Calendar connections for the meeting booker use the same apps with extra scopes and redirect URIs; see [Optional features](#optional-features).

## 3. Install

```bash
sudo mkdir -p /opt/profitpad-crm && cd /opt/profitpad-crm
sudo curl -fsSLO --retry 6 --retry-delay 5 https://github.com/profitpad-inc/profitpad-crm/releases/latest/download/install.sh
sudo bash install.sh
```

The installer:

1. downloads the release's `docker-compose.yml`;
2. asks for your address, sign-in keys, whether to turn on [Strict mode](hipaa.md#3-strict-mode) and a bucket for [backups](#backups) (blank to set them up later), and writes `.env` and `db.env` with new random passwords and keys (both `chmod 600`);
3. pulls the images and starts everything on `127.0.0.1:8080` (or the next free port; it says which); the database is set up on first start;
4. installs the nightly backup timer, if you gave a bucket;
5. asks for the first admin's email and name.

Point your reverse proxy at that port ([HTTPS and ports](#https-and-ports)), open `https://crm.example.com` and sign in with the Google or Microsoft account that uses the admin's email. Add everyone else under Settings > Users, and give each a role (Settings > Roles); a user with no role can sign in but sees nothing.

**Back up `.env` and `db.env` somewhere safe.** The database password, the two keys and the backup passphrase in `.env` cannot be recovered from the server's data. Changing `FILES_URL_KEY` breaks file links already shared; changing `MASTER_ENCRYPTION_KEY` makes every stored secret unreadable (calendar connections, integration and webhook secrets, API keys saved in Settings).

More admins later:

```bash
cd /opt/profitpad-crm
sudo docker compose run --rm migrate add-admin you@example.com Your Name
```

## Settings

`.env` holds the settings. The installer writes the required ones:

| Setting | What it does |
|---|---|
| `PCRM_URL` | the address people open, e.g. `https://crm.example.com` |
| `PCRM_SITE_ADDRESS` | what Caddy listens on: the address without `https://` (Caddy handles HTTPS), or `:80` behind your own proxy (see below) |
| `PCRM_VERSION` | release to run: `latest`, a major version such as `1`, or an exact one such as `1.4.0` |
| `PGPASSWORD` | the API's database password |
| `FILES_URL_KEY`, `MASTER_ENCRYPTION_KEY` | keys; never change them |
| `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `MICROSOFT_CLIENT_ID`, `MICROSOFT_CLIENT_SECRET` | sign-in |
| `PCRM_CADDY_TLS` | `on` when Caddy does HTTPS itself: TLS 1.2 and 1.3 only, strong ciphers. Always `off` with `PCRM_SITE_ADDRESS=:80` (Caddy would not start) |
| `PCRM_STRICT_MODE` | `1` turns on Strict mode, for health records and other sensitive data ([hipaa.md](hipaa.md#3-strict-mode)); empty is off |
| `PCRM_BACKUP_PASSPHRASE` | encrypts every backup; keep a copy away from the server |

Optional:

| Setting | What it does |
|---|---|
| `GOOGLE_ALLOWED_DOMAINS` | comma-separated Google Workspace domains allowed to sign in |
| `MICROSOFT_ALLOWED_DOMAINS` | the same for Microsoft; also limits calendar connections |
| `MICROSOFT_TENANT` | Entra tenant (default `common`) |
| `CALENDAR_GOOGLE_DOMAINS` | Google domains allowed to connect calendars (unset: any) |
| `DOCS_PUBLIC` | `true` makes `/docs` and `/v1/openapi.json` readable without an API key |
| `STRIPE_SECRET_KEY`, `STRIPE_WEBHOOK_SECRET` | online invoice payments (Stripe Connect) |
| `MCP_ALLOWED_ORIGINS` | browser-based MCP clients allowed to call `/mcp` |
| `MCP_SERVER_NAME`, `MCP_SERVER_ABOUT` | what the MCP server calls itself (default ProfitPad CRM) and one sentence on what it holds, for AI clients connected to more than one CRM |
| `FILES_MAX_BYTES` | largest upload (default 5 GB) |
| `PCRM_FILES_DIR` | a host folder for uploads instead of the `pcrm_files` volume (owned by uid 1000) |
| `PGPOOL_MAX` | database connections the API keeps (default 20). It keeps 4 more for short lookups during a save |
| `PGPOOL_WAIT_MS` | how long a request waits for a database connection before it gives up (default 120000, 2 minutes) |
| `PGPOOL_IDLE_MS` | how long an unused database connection stays open (default 120000, or 30000 on servers with less than 3.5 GB of memory) |
| `PCRM_VIEW_QUERIES` | how many custom view queries run at once (default 12); the others wait their turn |
| `COMPOSE_PROFILES`, `PCRM_SIGNAL_URL`, `PCRM_SIGNAL_VERSION` | messaging contacts on Signal ([sms.md](sms.md#signal)) |
| `LOG_LEVEL` | API log level (default `info`) |
| `PCRM_PG_SHARED_BUFFERS`, `PCRM_PG_EFFECTIVE_CACHE_SIZE`, `PCRM_PG_WORK_MEM`, `PCRM_PG_MAINTENANCE_WORK_MEM`, `PCRM_PG_RANDOM_PAGE_COST` | Postgres memory and planner settings, each set outright. Leave them out and the database works them out at every start from the server's memory, split evenly between the ProfitPad installs on it ([the table](../README.md#server-size) lists them per memory size); `PCRM_PG_RANDOM_PAGE_COST` defaults to `1.1` |
| `PCRM_PG_MEMORY_MB` | memory (MB) Postgres plans on instead of its share of the server's, e.g. when other apps run on the server |
| `PCRM_BACKUP_TARGET` and the other `PCRM_BACKUP_*` settings | nightly backups, see [Backups](#backups) |

After changing `.env`: `sudo docker compose up -d` (not `docker compose restart`, which keeps the old settings). After changing a `PCRM_BACKUP_*` setting: `sudo bash install.sh`, which also updates the backup timer.

## Updating

```bash
cd /opt/profitpad-crm
sudo bash install.sh
```

That fetches the release's `docker-compose.yml` (which can change between releases), pulls the new images and tries whether the new version can start. The database changes that are safe while people work are made next, and only then does the new version take over, which takes a few seconds. A release with other changes (every one up to v0.4.4) stops the CRM while those run: pages then show "Back in a minute". If anything fails before the switch, the version from before keeps running, and you can run it again.

If the compose file has not changed, this also updates, but always with the CRM stopped for all of it:

```bash
sudo docker compose pull && sudo docker compose up -d
```

Always update through compose (or the installer), never by restarting single containers: that is what runs the migrations first. To update automatically, run `sudo bash install.sh` from cron, e.g. nightly.

**From inside the CRM.** A Super Admin can install the newest release in Settings > ProfitPad, or by asking a connected AI assistant (`restart_and_update_crm`, then `get_update_status`). Nobody else can: not other admins, API keys or automations. The first install or update with v0.3.57 or later, run on the server as above, sets this up (it needs systemd and root). How it works:

- The CRM runs in Docker and cannot touch the server. It leaves an empty note on the `pcrm_update` volume; the systemd unit `profitpad-crm-update.path` sees it at once (it does not poll) and starts `profitpad-crm-update.service`, which runs as root and ignores what is in the note.
- The service only installs ProfitPad's newest published release. It copies the database to `update-backups/` in the install folder first (the last 3 copies are kept) and changes nothing if that fails or the disk is too full. When the newest release is already installed, nothing restarts.
- Those copies are not encrypted and stay on the server, readable by root only. They are for undoing an update, not a replacement for [Backups](#backups).
- The result is shown in Settings > ProfitPad; the full output is in `sudo journalctl -u profitpad-crm-update`. Each request is in Settings > Security log.
- A server pinned to an exact version is left alone. `PCRM_REMOTE_UPDATE=off` in `.env`, then `sudo bash install.sh`, turns the feature off.

**Weekly maintenance.** On the night after Sunday (1:00 to 5:00 in the time zone most users have on their record, else the one of the first Super Admin who opened the CRM), once nobody has used the CRM for 15 minutes and no call, automation, bulk change, campaign sending or backup is under way, the CRM asks the same service to:

1. install the server's own updates (`apt-get upgrade`), only on Debian or Ubuntu and only when this server runs nothing but this install: no other containers, and no reverse proxy of its own in front. `PCRM_SERVER_UPDATES=on` or `off` in `.env` decides it instead;
2. install the release ProfitPad marked **stable**, if it is newer than the one here (it never goes back, and leaves a pinned install or `main` alone), after a copy of the database;
3. restart the server, only if its own updates need that.

A night that never gets quiet moves it to the next one. Super Admins get an email when something was installed or went wrong (through [notification emails](#optional-features), if set up), and it is in Settings > Security log. It is on unless a Super Admin turns it off in Settings > ProfitPad or `.env` has `PCRM_WEEKLY_MAINTENANCE=off`. In Strict mode it is off until a Super Admin turns it on.

**Stable and newest.** Weekly maintenance and new installs use the stable release (`deploy/install/stable.txt` on `main`). `sudo bash install.sh`, the Update button and the AI assistant install the newest. An install that got the stable release has `PCRM_IMAGE_TAG` in `.env`, so `docker compose pull` stays on it; running the installer takes it out again. `sudo PCRM_INSTALL_RELEASE=1.4.0 bash install.sh` installs one release without pinning it.

**Pinning a release.** `PCRM_VERSION=1` follows every 1.x release but never jumps to 2.0; `PCRM_VERSION=1.4.0` stays put. `sudo PCRM_VERSION=1.4.0 bash install.sh` sets it and updates.

**Rolling back.** The installer keeps the images of the version before the last update, named `before-pc` (`before-pc-<name>` for a named install), and removes older ones. Migrations only go forward. Going back to an older release is safe only if the newer one added no migrations (the release notes say). Otherwise restore the backup taken before the update.

## Backups

The database and the stored files are backed up together, every night, encrypted, to a bucket you own, or to a Google Drive or OneDrive account you own ([Google Drive or OneDrive](#google-drive-or-onedrive)). Backups hold only the data, not the install's settings: keep a copy of `.env` and `db.env` in a password manager, away from the server, and update it whenever they change. A backup cannot be restored without `PCRM_BACKUP_PASSPHRASE`, and without the old `MASTER_ENCRYPTION_KEY` and `FILES_URL_KEY` a restored CRM cannot read its saved secrets or keep shared file links working. The installer reminds you at the end of the first setup.

### How it works

`install.sh` installs a systemd timer, `profitpad-crm-backup.timer` (`profitpad-crm-<name>-backup.timer` for a [named install](#several-installs-on-one-server)), while `PCRM_BACKUP_TARGET` is set in `.env`. Every night at 00:15 in the CRM's time zone, or at `PCRM_BACKUP_TIME` (UTC) when that is set (within 10 minutes after it), and on the next boot if the server was off then, it runs two services from `docker-compose.yml`:

1. `backup`: `pg_dump -Fc` of the database (the `pg_dump` of the install's own Postgres version) and a tar of the `pcrm_files` volume, each encrypted with gpg (AES-256, the passphrase in `.env`), staged on the `pcrm_backup` volume. Nothing unencrypted is written there.
2. `backup-bucket`: uploads both with rclone, deletes backups in the bucket older than `PCRM_BACKUP_RETENTION_DAYS`, and empties the staging folder.

Each night makes two files, named by the time it started (UTC): `profitpad_crm_db_20261130T023000Z.dump.gpg` and `profitpad_crm_files_20261130T023000Z.tar.gpg`. Only files named like that are ever deleted from the bucket, so the bucket folder can hold other things.

The staging volume needs free disk space about the size of one backup.

### Setting up

The installer asks where backups go on first setup. Later, set these in `.env` and run `sudo bash install.sh`:

| Setting | What it does |
|---|---|
| `PCRM_BACKUP_TARGET` | `s3://bucket/folder` (AWS S3 or S3-compatible storage), `gs://bucket/folder` (Google Cloud Storage), `drive://folder` (Google Drive) or `onedrive://folder` (OneDrive or SharePoint). Empty turns backups off and removes the timer |
| `PCRM_BACKUP_PASSPHRASE` | encrypts the backups; the installer makes one. Keep a copy in a password manager, away from the server. Changing it does not re-encrypt older backups: keep the old one for as long as they are kept |
| `PCRM_BACKUP_RETENTION_DAYS` | days to keep backups there (default 30; `0` keeps everything) |
| `PCRM_BACKUP_TIME` | when the backup runs: empty is 00:15 in the CRM's time zone (02:30 UTC while that is not known), or a time in UTC such as `02:30` |
| `PCRM_BACKUP_S3_ENDPOINT` | S3-compatible storage only: its endpoint, e.g. `https://s3.example.com`. Empty is AWS |
| `PCRM_BACKUP_S3_REGION` | the bucket's region, e.g. `us-east-1` |
| `PCRM_BACKUP_S3_ACCESS_KEY_ID`, `PCRM_BACKUP_S3_SECRET_ACCESS_KEY` | keys for the bucket. Empty uses the server's own role (an EC2 instance profile) |
| `PCRM_BACKUP_S3_PROVIDER` | rclone's S3 provider name, if the guess (`AWS` without an endpoint, `Other` with one) is wrong |
| `PCRM_BACKUP_GCS_KEY_FILE` | Google Cloud Storage: a service account key file in the install folder, e.g. `./gcs-backup-key.json` (`chmod 600`). Keep the `./` or give the full path: Docker Compose refuses a bare file name (`install.sh` adds a missing `./`). Empty uses the VM's own service account |

The bucket:

- private, in the same cloud account and region as the server, and for health data under the same BAA ([hipaa.md](hipaa.md#6-backups));
- the credentials (or the server's role or service account) can list, read, write and delete objects in that bucket only. On Google Cloud that means a role on the bucket that can create and delete objects (Storage Object Admin, for example), and VM access scopes that allow writing to Cloud Storage; the narrowest role that works is untested here;
- the backup does not create the bucket; create it first;
- with object lock or a retention policy on the bucket, deleting old backups fails: the backup still succeeds, with a warning in its status, and the bucket's own rules decide what is kept.

Without systemd (rare on a server), `install.sh` prints the line to run from cron instead.

### Google Drive or OneDrive

For a client with no cloud account of their own, backups can go to a folder in Google Drive, OneDrive or a SharePoint site instead of a bucket. For health data, only with an agreement (BAA) that covers that service: [hipaa.md](hipaa.md#6-backups).

1. Set `PCRM_BACKUP_TARGET=drive://CRM backups` (or `onedrive://CRM backups`; any folder path) in `.env` and run `sudo bash install.sh`. On a terminal it offers to sign in to the account right away. Later, or to switch accounts: `sudo docker compose run --rm backup-bucket connect`.
2. `connect` asks rclone's own setup questions. The first is a line such as `rclone authorize "drive" "..."`: install rclone on your own computer ([rclone.org/install](https://rclone.org/install/); the server uses 1.68.2, and rclone recommends the same version), run that line there, sign in in the browser with the account that will hold the backups, and paste the line it prints (it starts with `{`).
3. Then Google Drive asks whether to use a shared drive (answer `true`, then pick it), and OneDrive asks for the type (OneDrive, or a SharePoint site) and which drive.
4. `connect` creates the folder and says where backups will go. Run a backup now to check: `sudo systemctl start profitpad-crm-backup`.

Things to know:

- **Use an account the client owns that no one person depends on:** a shared drive, a SharePoint site, or an account kept only for backups. The sign-in belongs to that account: if it is disabled, its password is reset or rclone's access is removed, backups stop. The failed night shows in Settings > Security > Backups.
- **The sign-in can read and change every file that account can reach**, not only the backup folder (rclone asks Google for full Drive access, and Microsoft for read and write access to all files plus reading SharePoint sites). Another reason for a dedicated account or shared drive.
- **It is kept on the server**, in the `pcrm_backup_remote` volume, not in `.env`. rclone saves each refreshed sign-in there. A new server (a restore, the quarterly test) needs `connect` again.
- **rclone signs in through its own app** at Google and Microsoft. An organization that only allows approved apps may have to allow rclone first; how depends on the client's Google Workspace or Microsoft admin settings.
- **Nothing like object lock:** anyone signed in to that account can delete the backups. Keep the account's own sign-in strict (MFA, few people).
- **Old backups go to the trash** (Google Drive) or **recycle bin** (OneDrive), where the provider keeps them for a while, and they may count toward the account's storage until then.

### Running and checking

```bash
cd /opt/profitpad-crm
sudo systemctl start profitpad-crm-backup        # a backup now
sudo systemctl list-timers 'profitpad-crm*'      # when the next one runs
sudo journalctl -u profitpad-crm-backup          # what happened
sudo docker compose run --rm backup-bucket list  # what is in the bucket
```

The same by hand: `sudo docker compose run --rm -T backup && sudo docker compose run --rm -T backup-bucket`.

Each run writes its result to `status.json` on the `pcrm_backup_status` volume, which the API sees (read-only) at `/data/backup-status/status.json`:

```json
{
  "state": "ok",
  "started_at": "2026-11-30T02:30:04Z",
  "finished_at": "2026-11-30T02:31:12Z",
  "last_success_at": "2026-11-30T02:31:12Z",
  "target": "s3://example-backups/crm",
  "retention_days": 30,
  "database": {"file": "profitpad_crm_db_20261130T023004Z.dump.gpg", "bytes": 1497225},
  "files": {"file": "profitpad_crm_files_20261130T023004Z.tar.gpg", "bytes": 10315},
  "warning": null,
  "error": null
}
```

`state` is `ok`, `error` (with `error` saying why) or `running`. `last_success_at` carries over from the last good run, so a failed night still shows when the last good backup was. A run that cannot start at all (Docker down, an image that cannot be pulled) writes nothing, so treat a `started_at` older than a day as a missed backup. To read it on the server: `sudo docker run --rm -v pcrm_backup_status:/s alpine cat /s/status.json`. Settings > Security > Backups shows the same, and flags a last good backup older than 36 hours.

Database on another host: the API normally reaches Postgres over the install's private Docker network. If you point it at a database elsewhere, set `PCRM_DB_SSL=verify-full` (and `PCRM_DB_SSL_CA=/path/to/ca.pem` if the server's certificate is not from a public CA) or `PCRM_DB_SSL=require` in `.env`.

### Restoring

Restore onto the same release as the backup or a newer one (migrations only go forward). On a new server, run the installer first, with the same `PCRM_INSTANCE` and the old `.env` values for the keys and the backup settings (copy the old `.env` over the new one, then `sudo bash install.sh`).

```bash
cd /opt/profitpad-crm
sudo docker compose run --rm backup-bucket list            # pick one, or use latest
sudo docker compose run --rm backup-bucket fetch latest    # or fetch 20261130T023004Z
sudo docker compose stop api web
sudo docker compose run --rm restore latest                # asks you to type the database name
sudo docker compose up -d
```

`restore` loads the backup into a new database, with several jobs at once, and only if all of that works swaps it in; the current database is kept, renamed `profitpad_crm_db_before_restore_<time>`. Then it unpacks the stored files over the files volume (files added after the backup stay). `up -d` then applies any migrations newer than the backup. Once the CRM looks right, drop the old database (the restore prints the exact line):

```bash
sudo docker compose run --rm migrate psql -d postgres -c 'drop database "profitpad_crm_db_before_restore_20261130091500"'
```

and empty the staging folder: `sudo docker run --rm -v pcrm_backup:/b alpine sh -c 'rm -f /b/restore/*'`.

`restore` also takes a file of your own: `sudo docker compose run --rm -v "$PWD/old:/old:ro" restore /old/profitpad_crm_db_20261130T023004Z.dump.gpg /old/profitpad_crm_files_20261130T023004Z.tar.gpg` (unencrypted `.dump` and `.tar` files work too).

Decrypting a backup by hand, anywhere with gpg: `gpg --decrypt profitpad_crm_db_20261130T023004Z.dump.gpg > db.dump` (it asks for the passphrase). Restore a dump with the `pg_restore` of the Postgres version the install ran when it was made, or a newer one into a newer Postgres: an older one cannot read it. The `restore` command picks the right one by itself. A backup made on 18 cannot go back into 15.

### Quarterly restore test

A backup counts once it has been restored. Every quarter, restore the latest one somewhere other than the live CRM and check it, and write down the date, the backup used, who checked and what they found.

1. Start a throwaway VM in the same account and region (for health data, under the same BAA), with Docker.
2. Install there with the `.env` settings from the password manager copy (not copied from the live server, so the test also proves that copy works), but its own address, and `PCRM_BACKUP_TARGET` pointing at the live bucket. Remove the backup timer right away so it never writes to the live bucket: `sudo systemctl disable --now profitpad-crm-backup.timer`. Better, give it read-only bucket credentials. For Google Drive or OneDrive, sign in with `sudo docker compose run --rm backup-bucket connect`.
3. `fetch latest`, stop `api` and `web`, `restore latest`, `up -d`, as above.
4. Sign in (add the throwaway address to the sign-in app's redirect URIs first, or check through `sudo docker compose run --rm migrate psql`): record counts look right, a few recent records and their files open, and the newest change is from the night before.
5. Delete the VM and its disks.

## Postgres version

New installs run on Postgres 18. Installs from before that stay on 15 until someone moves them; an update never does. The version is `PCRM_PG_VERSION` in `.env`, or 15 when that is not there. **Never change it by hand**: a newer Postgres cannot open the data of an older one (`install.sh` sets it back to what the data is from). To move the data:

```bash
cd /opt/profitpad-crm
curl -fsSLO --retry 6 https://github.com/profitpad-inc/profitpad-crm/releases/latest/download/install.sh
sudo PCRM_POSTGRES=18 bash install.sh
```

It updates the CRM as always, then starts the new Postgres beside the old one, stops the API, copies everything into a new volume (`pcrm_db_data_pg18`), compares the two (the rows of every table, every sequence, and how many functions, triggers, policies, constraints and indexes there are) and starts the CRM on the copy. The CRM is offline from the copy on: 20 seconds for a database of 300 MB in a test, longer for larger ones. It needs free disk space of twice the database and 2 GB, and checks that first.

- **When anything fails, or it is stopped halfway**, the CRM goes on with the old Postgres and its data, which the move only reads. After a power cut, run it again.
- **Once the CRM answers on the new version there is no way back by itself**, because people save into it. Going back by hand loses what was saved since the move: `sudo docker compose stop api web`, in `.env` take out `PCRM_PG_VERSION` and set `PCRM_DB_VOLUME` to the value of `PCRM_DB_VOLUME_BEFORE`, then `sudo docker compose up -d`.
- **The old data stays** in its volume (`PCRM_DB_VOLUME_BEFORE` in `.env`) and takes up disk space. Once all is well for some days and a backup was made since: `sudo docker volume rm <that volume>`.
- Other databases someone made in the same Postgres would not move along, so the move stops before it changes anything when there are any. Databases that `restore` kept (`profitpad_crm_db_before_restore_...`) stay behind in the old volume.

## Logs and alerts

Every container logs to Docker's json-file driver, at most 30 MB each (three files of 10 MB), on the server: `sudo docker compose logs api`. Keep that as it is; ship a copy to your log service as well, so the logs outlive the server and someone gets alerts.

**Shipping logs.** Install your cloud's log agent on the server and have it read `/var/lib/docker/containers/*/*-json.log` (each line is JSON with the message in `log`) and the systemd journal (the backup timer, and the alerts below): for example the Google Cloud Ops Agent, the Amazon CloudWatch agent or the Azure Monitor Agent, or Vector or Fluent Bit for any other service. For health data the log service must be under the BAA and in the same region ([hipaa.md](hipaa.md#7-logs-and-alerts)). Treat the logs as sensitive: error messages can quote values from records. Set the log service's retention to the client's policy.

**Alerts.** Sign-ins, exports and Sign in as are recorded in the database's security log (Settings > Security log, table `auth.security_events`), not in the container logs. A small cron job turns the ones worth an alert into syslog lines that the log agent ships, and the log service alerts on those lines. As root, save this as `/usr/local/bin/profitpad-crm-alerts` (`chmod 755`):

```bash
#!/usr/bin/env bash
# Security log events from the last 5 minutes worth an alert, one syslog line
# each: 5 or more failed sign-ins from one address, every export, every Sign in as.
set -euo pipefail
cd /opt/profitpad-crm
docker compose exec -T db psql -U postgres -d profitpad_crm_db -X -At -F ' ' -c "
  select event, coalesce(host(ip), '-'), coalesce(user_id, '-'), count(*)
  from auth.security_events
  where occurred_at > now() - interval '5 minutes'
    and event in ('sign_in.failed', 'export', 'sign_in_as.started')
  group by event, ip, user_id
  having event <> 'sign_in.failed' or count(*) >= 5" |
while read -r event ip user n; do
  logger -t profitpad-crm-alert -p auth.warning "event=$event ip=$ip user=$user count=$n"
done
```

and run it every 5 minutes: `echo '*/5 * * * * root /usr/local/bin/profitpad-crm-alerts' | sudo tee /etc/cron.d/profitpad-crm-alerts`. Then in the log service, alert on:

| Alert | Match |
|---|---|
| repeated failed sign-ins | `profitpad-crm-alert` and `event=sign_in.failed` |
| exports | `profitpad-crm-alert` and `event=export` |
| Sign in as | `profitpad-crm-alert` and `event=sign_in_as.started` |
| a missed or failed backup | no `backup-bucket: uploaded` line from the `profitpad-crm-backup` unit in 26 hours, or any `backup: ` / `backup-bucket: ` error line |

The lines carry the event, the address, the user's id and a count, never names or emails. Look the user up in Settings > Users, and the details in Settings > Security log.

## HTTPS and ports

By default the installer leaves ports 80 and 443 free for anything else on the server: your own reverse proxy (nginx, Traefik, Caddy) does HTTPS and forwards to the CRM over plain HTTP. It sets `PCRM_SITE_ADDRESS=:80` in `.env` and writes a `docker-compose.override.yml` that publishes the web container on `127.0.0.1:8080` (or the next free port, if something already uses 8080; the installer says which). To start from another port, install with `sudo PCRM_BEHIND_PROXY=8090 bash install.sh`. Then forward your address to that port. For nginx, `deploy/install/nginx-proxy.conf` in the repo is a ready site with TLS 1.2+ only and strong ciphers (get the certificate with `certbot certonly --nginx`, as the file says). For any other proxy: TLS 1.2 or newer only, set `X-Forwarded-For` to the visitor's address (replace what the visitor sent, never add to it, or they can get around the rate limits) and `X-Forwarded-Proto`, no request buffering for uploads, no response buffering for `/v1/live/` and `/mcp` (Server-Sent Events), a body limit of at least 40 MB, and HTTP/2 on (each open record page holds a live-update connection, and HTTP/1.1 allows only 6 per browser).

Caddy sends `Strict-Transport-Security` (one year, subdomains included) in both setups, so browsers only ever use HTTPS for the address.

**No reverse proxy?** On a server with nothing else on ports 80 and 443, the CRM can take them and get and renew its own HTTPS certificate, with TLS 1.2 and 1.3 only (`PCRM_CADDY_TLS=on`, which the installer sets). Point the DNS record at the server first, then install with:

```bash
sudo PCRM_BEHIND_PROXY=off bash install.sh
```

To move an existing install that holds ports 80 and 443 behind a proxy, set `PCRM_SITE_ADDRESS=:80` and `PCRM_CADDY_TLS=off` in `.env`, write the override by hand:

```yaml
services:
  web:
    ports: !override
      - "127.0.0.1:8080:80"
```

and run `sudo docker compose up -d`.

## Several installs on one server

A second copy (a demo, a staging copy) runs beside the first, in its own folder, with its own database, files, keys and admin. Give it a name when you install it; the name goes into its container names (`pc-demo-api`) and volumes (`pcrm_demo_db_data`), so nothing is shared with the first install:

```bash
sudo mkdir -p /opt/profitpad-crm-demo && cd /opt/profitpad-crm-demo
sudo curl -fsSLO --retry 6 --retry-delay 5 https://github.com/profitpad-inc/profitpad-crm/releases/latest/download/install.sh
sudo PCRM_INSTANCE=demo bash install.sh
```

It gets the next free port after the first install's (8081, say) and runs behind your reverse proxy like the first, on its own address with its own DNS record and sign-in redirect URIs. The name is saved in `.env` as `PCRM_INSTANCE` and can never change afterwards. Each install updates on its own: run `install.sh` in its folder. Each can follow its own release (`PCRM_VERSION`), but they share the server's memory: plan on about 4 GB per install.

The installer refuses to start a new install whose names are already used on the server, so a second install run without a name cannot take over the first one's data.

## Database access from your computer

```bash
sudo docker compose run --rm migrate psql
```

opens a superuser shell on the server. To reach the database from your own computer, publish `db` on a local port (`127.0.0.1:<port>`) with an override like the one above and tunnel to it over SSH.

## Optional features

- **Calendars (meeting booker).** Google: with the Calendar API on (it is in the list under [Sign-in apps](#2-sign-in-apps)), add the scopes `https://www.googleapis.com/auth/calendar.freebusy`, `.../calendar.events` and `.../calendar.calendarlist.readonly` to the consent screen, and the redirect URI `https://crm.example.com/v1/calendar/google/callback`. Microsoft: add the delegated Graph permissions `Calendars.ReadWrite` and `offline_access` and the redirect URI `https://crm.example.com/v1/calendar/microsoft/callback`. Set `CALENDAR_GOOGLE_DOMAINS` to your Google domain.
- **Payments.** A Stripe account with Connect turned on, a webhook for connected accounts to `https://crm.example.com/v1/stripe/webhook` (events `checkout.session.completed`, `checkout.session.async_payment_succeeded`, `checkout.session.async_payment_failed`, `checkout.session.expired`, `charge.refunded`, `charge.dispute.created`, `charge.dispute.closed`), then `STRIPE_SECRET_KEY` and `STRIPE_WEBHOOK_SECRET` in `.env`.
- **AI assistants (MCP).** Nothing to install: connect a client to `https://crm.example.com/mcp`; the address is also on Settings > Connected apps. An admin's connection also gets `get_setup_status`, the setup checklist (what is done, what is missing and the Settings page for each, never any secrets), and `send_setup_test_email`.
- **Business card scanning** works out of the box with Tesseract; an admin can add an Anthropic API key in Settings > Card scanner, for better results.
- **Address autocomplete**: an admin adds a Google Maps key (Places API (New)) in Settings > Google Maps.
- **Email (Postmark)**: marketing campaigns and one-to-one email go out through a Postmark server with a transactional and a broadcast stream, and your sending domain confirmed there (DKIM, Return-Path). An admin pastes the server token, senders and mailing address in Settings > Email, then copies the webhook address shown there into Postmark. Replies coming back into the CRM are optional (off by default, since Postmark bills each received email like a sent one): they need an inbound stream whose domain (e.g. `reply.example.com`) has an MX record to `inbound.postmarkapp.com`. Ask Postmark to let you manage unsubscribes yourself, or every campaign shows two unsubscribe links: see [Postmark and unsubscribes](#postmark-and-unsubscribes).
- **Integrations and webhooks** (n8n, Zapier, your own services) are called over the internet: their addresses must be https on a public address, even when the service runs on the same server.
- **Forms and booking on other websites**: add the website under Settings > Embed domains and paste the snippet shown there; it loads `https://crm.example.com/p/embed.js`.

### Postmark and unsubscribes

The CRM handles unsubscribes itself: every campaign has a visible link to its own preference page (all marketing email, or one subscription type at a time) and the one-click `List-Unsubscribe` and `List-Unsubscribe-Post` headers. Postmark, by default, also adds its own unsubscribe link and headers to everything on a broadcast stream, so recipients see two links and Postmark keeps a suppression list the CRM's preference page cannot change.

Only Postmark support can turn theirs off. Send a request when you set up Postmark (Postmark's contact form, topic message streams; a title such as "Apply to manage unsubscribes on your own"). Once approved, open the broadcast stream's **Settings** tab and pick **Manage unsubscribes on your own**. Nothing changes in the CRM. Until then campaigns still work; someone who uses Postmark's link is opted out in the CRM too, through the webhook.

A sample request (fill in the parts in brackets):

> Hi, we run our own CRM (ProfitPad CRM) and send our newsletter and some transactional email through Postmark. We'd like to manage unsubscribes on our own for our broadcast stream, because right now each campaign shows two unsubscribe links: ours and Postmark's.
>
> How we handle unsubscribes:
> - Our list is opt-in only: people join through our sign-up form ([link to your form]). We don't send cold email or use bought lists.
> - Every marketing email includes a visible unsubscribe link to our own preference page, where people can leave all marketing email or individual subscription types.
> - Every marketing email carries `List-Unsubscribe` (an https link) and `List-Unsubscribe-Post: List-Unsubscribe=One-Click` headers.
> - Unsubscribes take effect immediately: those contacts are left out of every later send. Hard bounces and spam complaints are suppressed the same way.
>
> Our Postmark username is [username]. Please let us know if you need anything else.

## Running from a clone (development)

The repo builds the same images: `docker build -t ghcr.io/profitpad-inc/profitpad-crm-api:dev api` (likewise `web`, `db` as `-migrate`, `deploy/renderer` as `-renderer`), then `PCRM_VERSION=dev` in `.env`. Releases are cut by pushing a tag (`git tag v1.4.0 && git push origin v1.4.0`); `.github/workflows/images.yml` publishes the images and the release.
