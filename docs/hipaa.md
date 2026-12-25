# Running ProfitPad with health data (PHI)

A checklist for a client who will store protected health information (PHI) in their own ProfitPad CRM. The client hosts it on a server they own and pay for, from the published install kit ([self-hosting.md](self-hosting.md)). ProfitPad may install and manage it for them.

No piece of software is "HIPAA compliant" on its own, and this guide never says ProfitPad is. Whether an install meets HIPAA depends on the whole setup: the cloud account and its agreements, the server, who can sign in and how, which outside services the CRM talks to, backups, logs and the client's own policies. ProfitPad provides the parts below; the client, with their compliance advisor, decides whether the whole meets their obligations. Nothing here is legal advice.

Vendor statements below were read on the vendors' own pages on 2026-11-30 and are marked with that date. Vendors change their terms, covered-service lists and plan requirements, so confirm each one with the vendor before relying on it. Statements marked **unverified** could not be confirmed at all.

## 1. Cloud account

- [ ] **A BAA with the cloud provider, signed before any PHI goes in.** Per their pages (2026-11-30):
  - AWS: PHI may only go into its HIPAA eligible services after "entering into an AWS business associate agreement" ([HIPAA eligible services](https://aws.amazon.com/compliance/hipaa-eligible-services-reference/)). How the BAA is accepted (for example through AWS Artifact) is **unverified** here.
  - Google Cloud: the Google Cloud BAA covers the products on its list ([Google Cloud HIPAA](https://docs.cloud.google.com/docs/security/compliance/hipaa)).
  - Azure: Microsoft offers its HIPAA BAA as part of the Microsoft Product Terms ([Azure HIPAA](https://learn.microsoft.com/en-us/azure/compliance/offerings/offering-hipaa-us)).
  - Any other provider: get their BAA and their list of covered services in writing.
- [ ] **Only covered services.** Everything that touches the CRM's data must be on the provider's covered list under that BAA: the VM, its disks and snapshots, the backup bucket ([Backups](#6-backups)), the log service ([Logs and alerts](#7-logs-and-alerts)), and any load balancer or DNS service in the path. Check the list per product; a provider's BAA does not cover every product it sells.
- [ ] **Region.** Put the VM, the bucket and the log service in a region the client chooses (usually their own country), and keep them there.
- [ ] **Named accounts with MFA** for everyone who can reach the cloud console, no shared logins.

## 2. The server

- [ ] **A dedicated VM** with nothing else on it: no other apps, websites or ProfitPad installs (the kit supports several installs on one server; do not do that here).
- [ ] **Encrypted disks.** The provider's default encryption at rest, or customer-managed keys if the client's policy asks for them. Snapshots and images inherit it; check that they do.
- [ ] **Firewall:** inbound 443 only, plus 80 if Caddy gets its own certificate (Let's Encrypt checks over port 80, and the redirect to HTTPS lives there). Postgres is never published; it is only reachable inside Docker.
- [ ] **SSH by named keys or the provider's identity-aware access** (Google Cloud IAP, AWS Systems Manager Session Manager, Azure Bastion), never passwords or a shared key. Better still, no public SSH port at all.
- [ ] **OS patching:** automatic security updates (on Debian and Ubuntu, `unattended-upgrades`), and a monthly check for kernel updates that need a reboot. Docker updates come through the OS packages.
- [ ] **HTTPS with TLS 1.2 or newer only.** Both ways of serving the CRM ship that way: Caddy doing HTTPS itself (`PCRM_CADDY_TLS=on`, set by the installer) or nginx in front with [`deploy/install/nginx-proxy.conf`](../deploy/install/nginx-proxy.conf). Caddy also sends HSTS. Any other proxy: TLS 1.2+ only, forward-secret AEAD ciphers.
- [ ] **Keep `.env` and `db.env` safe.** They are `chmod 600`. Keep a copy in the client's password manager, never in email or chat.

## 3. Strict mode

Strict mode makes the CRM refuse to send data out until an admin confirms an agreement with each outside service. While it is on (`api/src/strict-mode.ts`):

- nothing is sent to an outside service until an admin confirms a data protection agreement (such as a BAA) with it, in Settings > Security;
- webhooks and automation `fetch` calls (with or without a connection, and every redirect they follow) only reach domains an admin allowed; automation `ai()` calls and AI call summaries need the Anthropic agreement with an Anthropic key, and with an OpenAI or Gemini key that provider's API host must be an allowed domain (`api.openai.com`, `generativelanguage.googleapis.com`); landing pages, images in the CRM and images in document templates only load from the CRM and those domains (upload page assets to the CRM rather than allowing a CDN);
- the CRM will not start if its database login can do more than the API needs (it must be `pc_api_login`, as the install kit sets it);
- the MCP server and campaign tracking are off unless an admin turns them on;
- (how often people sign in is set separately, by Super Admins in Settings > Security > Sign-in; Strict mode does not change it).

It lives in the server's `.env`, so nobody in the CRM can turn it off.

- [ ] **At setup:** answer yes to "Turn on Strict mode?" in `install.sh`. It writes `PCRM_STRICT_MODE=1` to `.env`.
- [ ] **Later**, on an install that already runs:
  1. Set `PCRM_STRICT_MODE=1` in `.env`.
  2. `cd /opt/profitpad-crm && sudo docker compose up -d --force-recreate`. Plain `docker compose restart` does not read `.env` again; `up -d` does. `--force-recreate` recreates every container, which also deletes their old Docker logs, written before Strict mode was on (Docker removes a container's log file with the container).
  3. If those logs were already shipped to a log service, delete or expire them there too, or treat them as PHI.
- [ ] Turning it off is the same with `PCRM_STRICT_MODE=` (empty). Do not, while PHI is in the CRM.

## 4. Sign-in and MFA

The CRM has no passwords: people sign in with Google or Microsoft, so **MFA is enforced at the client's identity provider**, not in the CRM.

- [ ] **Google Workspace:** enforce 2-Step Verification for everyone who uses the CRM: Admin console, Security > Authentication > 2-step verification, Enforcement on. Google's guide: [Deploy 2-Step Verification](https://knowledge.workspace.google.com/admin/security/deploy-2-step-verification) (a super administrator sets it).
- [ ] **Microsoft 365 / Entra ID:** either [security defaults](https://learn.microsoft.com/en-us/entra/fundamentals/security-defaults) (requires every user to register for MFA) or a Conditional Access policy that [requires MFA for all users](https://learn.microsoft.com/en-us/entra/identity/conditional-access/policy-all-users-mfa-strength). Conditional Access is a licensed Entra ID feature; which plans include it is **unverified** here, so check the client's licenses.
- [ ] **Only the client's own accounts:** set `GOOGLE_ALLOWED_DOMAINS` or `MICROSOFT_ALLOWED_DOMAINS` (and `MICROSOFT_TENANT` to the client's tenant) in `.env`. For Google, make the OAuth consent screen "Internal".
- [ ] **Roles:** give each user the narrowest role that works (Settings > Roles). Keep Super Admins to a few named people.
- [ ] **Files already in the CRM:** Settings > Security > Strict mode shows how many files are not marked as PHI; "Mark all as PHI", then unmark the ones that hold none.
- [ ] **Reporting login:** if a reporting tool reads the database as `reporting_reader`, pick in Settings > Security > Reporting login the person whose access it should have (nobody picked: it reads no records). Leave the login off (`NOLOGIN`, the default) unless it is needed.
- [ ] **Leavers:** suspend them at the identity provider and deactivate them in Settings > Users on the same day.

## 5. Integrations

Each of these sends CRM data to another company. With PHI in the CRM, each needs its own BAA (or the client's advisor's decision that none is needed), and with Strict mode on, an admin must confirm it in Settings > Security before the CRM will use it. If there is no agreement, leave the feature off.

| Integration | What it receives | Agreement (vendor pages, 2026-11-30) |
|---|---|---|
| Postmark (email) | recipients, email content, opens and clicks | **unverified**: no BAA information found on Postmark's site. Ask Postmark; without a BAA, do not send email about patients through it |
| Google Workspace (Gmail, Google Calendar, Meet recordings) | mailboxes, calendar events, recordings | Google offers a Business Associate Amendment, accepted in the Admin console; it covers only the services on Google's HIPAA included functionality list ([Google](https://knowledge.workspace.google.com/admin/compliance/hipaa-compliance-with-google-workspace-and-cloud-identity)) |
| Microsoft 365 (Outlook, Calendar, Teams recordings) | mailboxes, calendar events, recordings | Microsoft says its HIPAA BAA is part of the Microsoft Product Terms ([Azure HIPAA page](https://learn.microsoft.com/en-us/azure/compliance/offerings/offering-hipaa-us)); which Microsoft 365 services it covers is **unverified** here, check Microsoft's covered list |
| Zoom (meetings, recordings) | meetings, recordings | Zoom says it executes BAAs ([Zoom](https://www.zoom.com/en/trust/legal-compliance/hipaa-ready/)); which plans qualify is **unverified** |
| Anthropic (card scanner with Claude, automation `ai()` and call summaries with an Anthropic key) | photos of business cards, whatever an automation puts in its prompts, the transcripts of calls and voicemails when AI summaries are on (off to begin with) | Anthropic offers a BAA for its API with conditions: signed by the organization's Primary Owner, enabled through Anthropic sales, and not covering every API feature ([Anthropic](https://privacy.claude.com/en/articles/8114513-business-associate-agreements-baa-for-commercial-customers)). Without it, use the built-in Tesseract scanner |
| Google Maps Platform (address autocomplete) | addresses as they are typed | Maps Platform and the Places API are not on the Google Cloud BAA's product list as read on 2026-11-30; not listed is not the same as not covered, so ask Google. Without confirmation, leave it off |
| Stripe (payments) | payer names, amounts, what was bought | **unverified**: no HIPAA or BAA information found on Stripe's pages. Ask Stripe and the client's advisor |
| Twilio (text messages, phone calls) | phone numbers, everything written in a text, pictures contacts send, everything said on a call, recordings and voicemails | **unverified**: Twilio's BAA position has not been checked here. Ask Twilio; without a BAA, do not text or call about patients. Carriers can read text messages, which are not encrypted end to end |
| Webhooks | whatever the subscription sends | the client's agreement with whoever runs the receiving service; Strict mode only lets them reach allowed domains |
| Automations calling outside services | whatever the automation sends | the client's agreement with each service an automation reaches; Strict mode only lets `fetch` calls and their redirects reach allowed domains, and `ai()` with an OpenAI or Gemini key only when that provider's API host is allowed (allow it only once an agreement with that provider is in place) |
| MCP server (AI assistants) | whatever the assistant asks for, in the user's name | the agreement with the AI vendor the user connects (for Claude, the Anthropic BAA above and its conditions). Off in Strict mode until an admin turns it on |

## 6. Backups

- [ ] **Nightly encrypted backups** to a bucket under the same BAA, in the same region: `PCRM_BACKUP_TARGET` in `.env` ([self-hosting.md, Backups](self-hosting.md#backups)). The installer asks where backups go.
- [ ] **A copy of `.env` and `db.env`** is in the client's password manager, away from the server, and is updated whenever either file changes. Backups hold only the database and stored files, not these settings. `.env` holds the backup passphrase (`PCRM_BACKUP_PASSPHRASE`), without which no backup can be restored, and the keys (`MASTER_ENCRYPTION_KEY`, `FILES_URL_KEY`), without which a restored CRM cannot read its saved secrets or keep shared file links working. Check the copy at each quarterly restore test: the test restores with it.
- [ ] **The bucket:** private, versioning or object lock on if the client's policy asks for it, and the server's credentials can write but not change bucket settings.
- [ ] **Or Google Drive or OneDrive** ([self-hosting.md, Google Drive or OneDrive](self-hosting.md#google-drive-or-onedrive)), only if all of these hold:
  - a BAA covers that service. Whether the Google Workspace BAA covers Google Drive, and which Microsoft 365 services Microsoft's BAA covers, is **unverified** here: check the provider's covered list. A personal Google or Microsoft account is never covered;
  - the account is the client's business account, and the backups sit in a shared drive, a SharePoint site or an account used only for backups, never one employee's own drive;
  - that account has MFA and as few people as possible can sign in to it: there is no object lock, so anyone signed in can delete the backups, and the server's sign-in can read every file the account can reach;
  - the client's compliance advisor has agreed to it. The backups are encrypted with the passphrase before upload; whether that changes what the BAA needs to cover is their call.
- [ ] **A restore test every quarter**, written down (date, backup used, who checked, result): [self-hosting.md, Quarterly restore test](self-hosting.md#quarterly-restore-test).

## 7. Logs and alerts

- [ ] **Container logs** stay on the server (Docker's json-file driver, 30 MB per container at most) and are shipped to a log service under the BAA: [self-hosting.md, Logs](self-hosting.md#logs-and-alerts).
- [ ] **Alerts** for repeated failed sign-ins (`sign_in.failed`), exports (`export`) and Sign in as (`sign_in_as.started`): same section.
- [ ] **The security log** (Settings > Security log) is reviewed on a schedule the client sets.

## 8. When ProfitPad manages the install

- [ ] A BAA between the client and ProfitPad, if ProfitPad staff can reach the server or the data.
- [ ] ProfitPad staff use named SSH keys or the provider's identity-aware access, under the client's cloud account, removable by the client.
- [ ] Super Admins can also update from inside the CRM. Each update keeps an unencrypted copy of the database on the server (`update-backups/`, root only, the last 3), so the server's disk must be encrypted; or turn it off with `PCRM_REMOTE_UPDATE=off` in `.env`.
- [ ] Weekly maintenance (Settings > ProfitPad) is off in Strict mode until a Super Admin turns it on. If the client wants it, agree on it in writing: it installs server updates and stable releases by itself at night and can restart the server.
- [ ] Updates (`sudo bash install.sh`) are scheduled with the client, and each one is noted with the version.

## 9. Leaving ProfitPad

When the client stops using the CRM, or ends a contract under which ProfitPad manages it, follow [offboarding.md](offboarding.md):

- [ ] **A full export first**, handed to the client and confirmed received and readable: a CSV per object, associations, the stored files with an index, and a `pg_dump` of the whole database, in one archive encrypted with a passphrase (`docker compose run --rm export --encrypt`).
- [ ] **Then destruction of everything the install holds:** the containers, volumes and `.env` files on the server (`sudo bash install.sh --destroy`, which asks for the install's address to be typed), the backup bucket with every version, logs shipped to a log service, the server's disks and snapshots, and ProfitPad's access to the cloud account.
- [ ] **A certificate of destruction** ([certificate-of-destruction.md](certificate-of-destruction.md)) recording what was destroyed, how, when, by whom and who witnessed it. The client's advisor reviews the procedure and the template against the BAA and their obligations before the first step.
