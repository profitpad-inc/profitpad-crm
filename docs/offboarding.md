# Leaving ProfitPad: export and destruction

What happens when a client stops using their ProfitPad CRM, or ends a contract under which ProfitPad manages it: the client gets a full export of their data that they can use elsewhere, and everything the install holds is destroyed, step by step, with a written record ([certificate-of-destruction.md](certificate-of-destruction.md)).

This is a procedure, not legal advice. If the client and ProfitPad have a business associate agreement (BAA) or another contract, it may say what has to happen to the data at the end and by when; follow it, and have the client's compliance advisor confirm the procedure and the certificate fit their obligations before the first step.

Run the steps in order. Do not start destroying anything (step 4 onwards) until step 3 is signed off.

| Step | Who | Done when |
|---|---|---|
| 1. Agree the scope and dates | client and ProfitPad | the list below is filled in and both have it in writing |
| 2. Final export | ProfitPad (or the client's admin) | the archive and its `.sha256` exist |
| 3. Hand over and confirm | client | the client confirms in writing that the export arrived, its checksum matches and it opens |
| 4. Stop the install and run `install.sh --destroy` | ProfitPad | the script ends with `Done` and its output is saved |
| 5. Backup bucket | ProfitPad or the client | no object or version from the install is left |
| 6. Logs shipped elsewhere | ProfitPad or the client | the log service holds nothing from the install |
| 7. Server disks, snapshots and images | ProfitPad or the client | the VM, its disks and every snapshot and image are deleted |
| 8. Access | ProfitPad and the client | no ProfitPad key or account can reach the client's cloud account |
| 9. ProfitPad's own devices and accounts | ProfitPad | each person has checked and found nothing (or deleted what they found) |
| 10. Certificate | both | signed by whoever did the work and a witness |

## 1. Agree the scope and dates

Write down, and share with the client:

- the install: its address (`PCRM_URL`), server (cloud account, project, region, VM name), install folder (usually `/opt/profitpad-crm`) and `PCRM_INSTANCE` if it has one;
- the backup bucket (`PCRM_BACKUP_TARGET` in `.env`) and whether it has versioning, object lock, a retention policy or soft delete;
- the log service the logs are shipped to, if any;
- who on the client's side receives the export, and how it is delivered (see step 3);
- the date the CRM stops being used (from then on nobody adds data);
- who does each cloud step (5 to 8). On a client-owned cloud account the client may prefer to delete the bucket, disks and snapshots themselves; the certificate then names them for those steps;
- whether the client wants to keep the server or the bucket for something else (then steps 5 and 7 delete only the install's data, and say so).

## 2. Final export

On the server, after the date the CRM stops being used. The install needs a release with the export (an `export` service in its `docker-compose.yml`); if it has none, update first with `sudo bash install.sh`, which also starts everything again. Then stop the API and the web container, so nobody changes anything while the export runs and the CSVs, the database dump and the files all match:

```bash
cd /opt/profitpad-crm
sudo docker compose stop api web
sudo mkdir -m 700 /srv/handover
sudo PCRM_EXPORT_DIR=/srv/handover docker compose run --rm export --encrypt
```

`--encrypt` asks for a passphrase (12 characters or more) twice. Make it with a password manager and keep it there; it goes to the client separately from the archive. `--no-encrypt` writes a plain `.tar.gz`; use it only when the archive travels over an encrypted channel and lands somewhere encrypted. Without a terminal, give the passphrase as `PCRM_EXPORT_PASSPHRASE` instead.

The export service is the migrate image run as root, with the database reachable, the files volume mounted read-only and `PCRM_EXPORT_DIR` mounted at `/export`. The folder must exist (an unset or missing `PCRM_EXPORT_DIR` stops it before it starts); the export writes nowhere else on the host. If the API is still running it says so and goes on: the CSVs still come from one snapshot, but the dump and the files are read after them.

It writes two files, readable by root only:

- `profitpad_crm_export[_<instance>]_<time>.tar.gz.gpg` (or `.tar.gz`), one folder inside:

  | Path | What it is |
  |---|---|
  | `README.txt` | what everything is and how to open it, the CRM address, export time, last migration, and a count per object |
  | `objects.csv` | every object (native and custom), its CSV file and how many records went in |
  | `properties.csv` | every property: name in the CSVs, label, type, description, status |
  | `csv/<object>.csv` | active and archived records of each object, read through the `crm.<object>` views: dropdowns as the stored value plus `<property>__label`, several values separated by `; `, times in UTC |
  | `csv/associations.csv` | every association between two exported records, both ids and names, the label from each side |
  | `files_index.csv` | each stored file: id, name, type, size, its path in the archive, and the records it belongs to (associated or in a file property) |
  | `files/` | the files volume as it is (`files/blobs/<last 2 of id>/<id>`) |
  | `database/profitpad_crm_db.dump` | `pg_dump -Fc` of the whole database (every record state, history, settings, users, roles, views, automations, the security log) |
  | `database/roles.sql` | the roles the row-level security policies name, to run before `pg_restore` into another Postgres |
  | `SHA256SUMS` | a checksum of every file above |

- the same name plus `.sha256`, the archive's own checksum.

Merged and deleted records are not in the CSVs; they are in the database dump. Secrets the CRM stored for connected apps are in the dump, encrypted with `MASTER_ENCRYPTION_KEY` from `.env`, which is not in the export.

The database dump opens in the Postgres version the install runs (15 or 18) or newer, as `README.txt` in the archive explains (`createdb`, `psql -f database/roles.sql`, then `pg_restore --no-owner --no-privileges`). Into a new ProfitPad install, the `restore` command takes it directly: [self-hosting.md, Restoring](self-hosting.md#restoring).

The export is staged inside the container (under `/tmp`) while it is built, and that copy goes away when the container is removed, which `--rm` does.

## 3. Hand over and confirm

1. Deliver the archive and its `.sha256` the way agreed in step 1: for example, upload it to a bucket or SFTP server the client owns, or let the client copy it off the server themselves. Do not send it by email or chat, and do not copy it to a ProfitPad laptop on the way.
2. Send the passphrase by a different channel than the archive (for example a password manager share, or read it out on a call).
3. The client checks, and confirms in writing (email is fine) with the date:
   - the checksum matches: `sha256sum -c <archive>.sha256` (on a Mac, `shasum -a 256 -c <archive>.sha256`);
   - it opens: `gpg --decrypt <archive> | tar -xzf -`, then `sha256sum -c SHA256SUMS` inside the folder;
   - the counts in `README.txt` look right, and a few records, associations and files they know are there.
4. Write the archive's name, size and SHA-256 and the client's confirmation date on the certificate.
5. Delete the server's copy: `sudo shred -u /srv/handover/profitpad_crm_export_*` (or `rm -f`). `install.sh --destroy` deletes export archives only when they are in the install folder.

## 4. Stop the install and destroy it on the server

```bash
cd /opt/profitpad-crm
sudo bash install.sh --destroy 2>&1 | tee ~/profitpad-destroy-$(date -u +%Y%m%d).txt
```

Use the `install.sh` of a release that has `--destroy` (download it as in [self-hosting.md](self-hosting.md), into the same folder). It reads `.env`, lists what it will delete and asks for the install's address (the host in `PCRM_URL`, such as `crm.example.com`) to be typed on the terminal. It has no option that skips the question, and without a terminal it stops. Anything else typed stops it with nothing removed.

It removes, and prints a line for each:

- the backup timer and service (`profitpad-crm[-<instance>]-backup`) and the update service (`profitpad-crm[-<instance>]-update`, with its script), stopped first;
- every container of the install (`pc[-<instance>]-db`, `-api`, `-web`, `-migrate`, `-renderer`, and any compose made from this folder), with their Docker logs;
- the volumes: database (`pcrm[_<instance>]_db_data`, or `PCRM_DB_VOLUME`, and the one from before a move to a newer Postgres, `PCRM_DB_VOLUME_BEFORE`), stored files (`_files`), the speech model (`_models`), backup staging (`_backup`), backup status (`_backup_status`), update requests and results (`_update`, `_update_status`), and Caddy's certificates and config (`_caddy_data`, `_caddy_config`);
- a `PCRM_FILES_DIR` folder, if the install keeps its files on a host folder (it refuses system folders such as `/` or `/var`);
- the install's Docker networks;
- the install's file in `/var/lib/profitpad-crm/pg-installs` (other installs on the server keep theirs; restart them so Postgres plans its memory again);
- `.env`, `db.env`, `.env.bak`, the GCS key file (`PCRM_BACKUP_GCS_KEY_FILE`) any `profitpad_crm_export_*` file and the database copies in `update-backups/` in the install folder, overwritten with `shred` before deleting where `shred` exists.

Then it checks that every container, volume and secret file it listed is gone, and exits with an error and a `FAILED` line for anything that is not. Fix those by hand and note them on the certificate.

It leaves, on purpose: `docker-compose.yml`, `install.sh` and `docker-compose.override.yml` (no client data), the published images (no client data), and everything off the server (steps 5 to 8). Then:

- remove the alert job if it was set up: `sudo rm -f /etc/cron.d/profitpad-crm-alerts /usr/local/bin/profitpad-crm-alerts`;
- behind nginx, remove the site (`/etc/nginx/sites-enabled/` and `sites-available/`), its certificate (`sudo certbot delete --cert-name <address>`) and reload nginx; nginx's access logs in `/var/log/nginx` hold addresses and paths;
- the install folder itself: `sudo rm -rf /opt/profitpad-crm`.

Deleting a volume or a file removes it from the filesystem; it does not wipe the disk blocks underneath, and on SSDs and cloud disks overwriting (`shred`) is not reliable either. That is why step 7 deletes the disks themselves. If the server is shared with other ProfitPad installs or other apps and is not being deleted, say so on the certificate: the install's data was deleted from the filesystem, and the disk lives on.

Save the script's output (the `tee` file above) somewhere the certificate can point to, then delete it from the server.

## 5. Backup bucket (or Google Drive or OneDrive)

The backups are in `PCRM_BACKUP_TARGET` (write it down before step 4 deletes `.env`), named `profitpad_crm_db_<time>.dump.gpg` and `profitpad_crm_files_<time>.tar.gpg`. They are encrypted with `PCRM_BACKUP_PASSPHRASE`, but encrypted copies of the data are still copies: delete them.

1. **Look at the bucket's protection settings first.** Each of these keeps data after a plain delete:
   - **Versioning** (S3 and Cloud Storage): deleting an object only hides it behind a delete marker or makes it noncurrent; every version has to be deleted.
   - **S3 Object Lock**: in compliance mode, nobody can delete a locked version until its retention date passes; in governance mode, someone with the `s3:BypassGovernanceRetention` permission can, with `--bypass-governance-retention`. Legal holds have to be removed first.
   - **Cloud Storage retention policy or object holds**: objects cannot be deleted until they are old enough, and a locked policy cannot be removed. Holds have to be released first.
   - **Cloud Storage soft delete**: deleted objects are kept for the bucket's soft delete period. Whether they can be purged sooner is **unverified** here; check Google's documentation for the bucket's settings, and record the date the period ends.
   - **Lifecycle rules, replication to another bucket, cross-region copies, or a backup service** (AWS Backup, Google Cloud Backup and DR) that copies the bucket: each copy has to be found and deleted too.
2. **Delete every version.** Examples (check the bucket and prefix twice; these cannot be undone):
   - AWS S3, versioned bucket: list with `aws s3api list-object-versions --bucket <bucket> --prefix <folder>/`, and delete each version and delete marker with `aws s3api delete-object --bucket <bucket> --key <key> --version-id <id>` (add `--bypass-governance-retention` under governance mode). Unversioned: `aws s3 rm s3://<bucket>/<folder>/ --recursive`.
   - Google Cloud Storage: `gcloud storage rm --all-versions "gs://<bucket>/<folder>/**"`.
   - S3-compatible storage: the provider's own tools; ask them how versions and locks behave.
3. **Delete the bucket** if it was only for this install, and the credentials the server used for it (the access key, or the role or service account binding).
4. **Check**: list again with versions (`list-object-versions`, or `gcloud storage ls --all-versions`) and record that nothing from the install is left. Where a lock or retention date stops deletion, record which objects and the date they can be deleted, delete them on that date, and add that to the certificate.

**Google Drive or OneDrive** (`drive://` or `onedrive://`), signed in as the account that held the backups:

1. Delete the backup folder, then empty it from the trash (Google Drive) or the recycle bin (OneDrive, and for SharePoint also the site collection's second-stage recycle bin). Old backups the CRM removed over time are in there too.
2. Check the account for file version history, retention policies or legal holds set by the client's admins (Google Vault, Microsoft Purview), which can keep deleted files. Whether those can be cleared, and when, is the client admin's call; record what remains and when it goes.
3. Remove rclone's access to the account (Google: the account's third-party connections; Microsoft: the account's app permissions, or the admin center for the organization), and delete the account if it was only for these backups. `install.sh --destroy` already deletes the server's copy of the sign-in (the `pcrm_backup_remote` volume).
4. **Check**: the folder, trash and recycle bin hold nothing from the install, and record that.

## 6. Logs shipped elsewhere

If container logs or the journal were shipped to a log service ([self-hosting.md, Logs and alerts](self-hosting.md#logs-and-alerts)), the copies there outlive the server. Error messages can quote values from records, so treat them as the client's data.

- Stop the agent on the server (it goes with the server in step 7 anyway).
- Delete the install's logs in the service, or the whole log group or bucket if it held only this install: for example `aws logs delete-log-group --log-group-name <group>` on CloudWatch, or `gcloud logging logs delete <log name>` on Google Cloud Logging. Check whether the service keeps deleted logs for a while, or routes copies elsewhere (sinks, exports to storage, a SIEM), and delete those too.
- Where the service cannot delete early, record its retention period and the date the logs expire.
- Delete the alerts and dashboards built on those logs.

## 7. Server disks, snapshots and images

The last step on the server itself, after 4 to 6:

- Delete the VM and its disks: boot disk and any data disk. Make sure the disks are deleted with the VM, not detached and kept (on AWS, check each EBS volume's "delete on termination"; on Google Cloud, `gcloud compute instances delete <vm> --delete-disks=all`; on Azure, the OS and data disks are separate resources: delete them with `az disk delete`).
- Find and delete every snapshot and machine image made from those disks, including scheduled snapshot policies and their snapshots (`aws ec2 describe-snapshots --owner-ids self`, `gcloud compute snapshots list`, `az snapshot list`), and any backup service copies of the VM.
- Check the provider's recycle bin or soft delete features (for example, AWS Recycle Bin rules for snapshots and images), which keep deleted snapshots for a while.
- If the disks were encrypted with a customer-managed key used only for this install, schedule the key's deletion as well. Providers wait before destroying a key (the waiting period is set by the provider and the key's settings); record the date.
- Release the static IP address and remove the DNS record for the CRM's address, so the name no longer points anywhere.

Deleting the disk is the destruction method for the data on it: the provider's own process takes over, and the client's advisor may want the provider's description of it for their records. If the client's policy names a standard (for example NIST SP 800-88, Guidelines for Media Sanitization), the advisor decides whether the provider's process meets it.

## 8. Access

Remove every way ProfitPad staff could reach the client's cloud account or the data, whether or not the server is gone:

- SSH: named keys in `~/.ssh/authorized_keys` on any server that stays, project-wide or instance SSH keys in the cloud's metadata (Google Cloud), OS Login and IAP roles, AWS Systems Manager access, Azure Bastion access.
- Cloud accounts: ProfitPad staff users, roles, groups, service accounts and access keys in the client's cloud account (IAM), and any cross-account role ProfitPad used.
- The CRM's sign-in apps: the client deletes the Google OAuth client and the Microsoft Entra app registration if nothing else uses them.
- Outside services the CRM was connected to (Postmark, Google Workspace, Microsoft 365, Zoom, Anthropic, Stripe, webhooks): their copies of messages, recordings or payments live with those vendors, under the client's accounts and agreements. The client decides what to delete there and does it with each vendor; ProfitPad lists which ones were connected (Settings > Security in Strict mode, Settings > Connected apps) before step 4.

## 9. ProfitPad's own devices and accounts

There should be nothing: ProfitPad works on the client's server and never copies client data to its own machines. Each person at ProfitPad who worked on the install checks, and says so in writing:

- no export, backup or dump of the install on their laptop: Downloads, Desktop, the repo's `backups/` folder and any scratch folders (search for `profitpad_crm_export_`, `profitpad_crm_db_`, `.dump`, `.gpg`);
- no copy of the install's `.env`, `db.env`, `PCRM_BACKUP_PASSPHRASE` or export passphrase in notes or a password manager (delete ProfitPad's entries; the client keeps theirs);
- no SSH config entry, tunnel alias or key for the install that still works, no CRM API key or MCP connection left in an AI assistant's settings;
- nothing in ProfitPad's email, chat or ticket system that holds the client's records (attachments, screenshots). Where there is, delete it, and note it on the certificate.

## 10. Certificate

Fill in [certificate-of-destruction.md](certificate-of-destruction.md): each step, how it was done, when, by whom, and who witnessed it, with the script output from step 4 and the checks from steps 5 to 7 attached. Both sides sign. The client keeps the original; ProfitPad keeps a copy with no client data in it (the certificate lists names of volumes and buckets, never records).
