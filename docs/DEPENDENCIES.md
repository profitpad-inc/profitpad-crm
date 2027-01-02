# External dependencies

Every outside service ProfitPad CRM relies on: why we use it, and what breaks when it is down. Checked against the code and the server on 2026-12-02.

Most integrations are optional and only matter for an install that turned them on. In Strict mode (`PCRM_STRICT_MODE`), each vendor marked "Strict mode vendor" is also blocked until an admin confirms its data protection agreement in Settings > Security.

## Hosting (everything stops without these)

### Google Cloud (the server)
- **Why:** live, defense and health all run on one Compute Engine VM, `profitpad-vm`, in `northamerica-northeast2-b` (Toronto).
- **If down:** all three CRMs go offline together, including their databases. Nothing fails over to another machine.

### name.com (DNS)
- **Why:** hosts the DNS for `profitpad.com`, which points `crm.`, `crm.defense.` and `crm.health.` at the VM.
- **If down:** new visitors and fresh lookups can't find the CRMs once cached DNS records expire. The server itself keeps running.

### Let's Encrypt (HTTPS certificates)
- **Why:** nginx on the VM serves HTTPS with certificates that certbot renews on a timer.
- **If down:** nothing happens right away, because certificates last 90 days and renewal starts well before that. Browsers would only block the sites if renewals kept failing until a certificate expired.

## Sign-in (required)

### Google and Microsoft sign-in
- **Why:** the only way people sign in. There are no passwords in the CRM.
- **If down:** no one can start a new session, and the sign-in page shows an error. People who are already signed in keep working. A Super Admin can still get in with the break-glass link, which someone with shell access to the server generates (`api/src/break-glass.ts`).

## Texts and calls

### Twilio (optional, Strict mode vendor)
- **Why:** sends and receives text messages, connects phone calls, and keeps call recordings and voicemails.
- **If down:** texts are marked failed, calls cannot be made or taken, and recordings do not play. The rest of the CRM keeps working.

### The speech model, from our GitHub releases (optional)
- **Why:** 670 MB, downloaded once by itself after an install, when the CRM is doing nothing, unless call transcripts are turned off. Nothing is sent there; calls are transcribed on this server. It is our own copy, the release `speech-model-1` of `profitpad-inc/profitpad-crm`, checked by its SHA-256. If that fails it comes from sherpa-onnx's repository on Hugging Face at one fixed commit (the voice detector from sherpa-onnx's GitHub release).
- **If down:** it is tried again every hour, and recordings wait for their transcripts. Installs that have the model keep working.

## Email

### Postmark (recommended, Strict mode vendor)
- **Why:** sends marketing campaigns, test emails and one-off emails, and receives replies and delivery events by webhook.
- **If down:**
  - Campaign emails stay queued and are retried, up to 5 tries.
  - One-off sends fail with an error and are not retried.
  - Notification emails sent through Postmark are retried up to 3 times.
  - Open, click and reply tracking stops while it is down.

### Google Workspace and Microsoft 365 mailboxes and calendars (optional, Strict mode vendors)
- **Why:**
  - Sending from users' own mailboxes and logging their Gmail or Outlook mail.
  - Calendar sync and the booking pages' free/busy checks and events.
  - Meet and Teams recordings and transcripts, and notification emails.
- **If down:**
  - "Send now" fails; scheduled sends retry up to 3 times.
  - Mail and calendar sync pause, then catch up from where they stopped once the service is back.
  - Booking pages tell visitors to try again in a minute.
  - Recordings and transcripts keep being retried for 24 hours after a meeting.

## Optional integrations

### Zoom (Strict mode vendor)
- **Why:** Zoom links for meetings booked through booking pages, and Zoom recordings and transcripts.
- **If down:** bookings that need a Zoom link fail and the visitor is asked to try again. Recording fetches retry for 24 hours.

### Stripe (Strict mode vendor)
- **Why:** online payments on quotes, invoices and forms.
- **If down:** customers can't start a payment. Network calls are retried twice. Payment confirmations that arrive late are picked up when the customer comes back or when staff open the record.

### Anthropic (Strict mode vendor)
- **Why:** the Claude reader for the business card scanner, and `ai()` in automations.
- **If down:**
  - The card scan reports an unreadable card, and the details can be typed in by hand.
  - `ai()` calls fail. Automations with retries turned on run again later, at 1, 5, 30, 120 and 360 minutes.
  - The card scanner's default reader, Tesseract, runs on the server and doesn't need Anthropic.

### OpenAI and Google Gemini
- **Why:** alternatives to Anthropic for `ai()` in automations, picked per connection.
- **If down:** same as Anthropic for automations.

### Google Maps Platform (Strict mode vendor)
- **Why:** address autocomplete on contacts and companies.
- **If down:** suggestions stop appearing and an error shows in the field.

### Exchange rates: Frankfurter or the European Central Bank (on by default)
- **Why:** automatic currency rates for multi-currency reporting.
- **If down:** the last stored rates stay in use, and the CRM tries again every hour.

### Backup storage: S3, S3-compatible, Google Cloud Storage, Google Drive or OneDrive
- **Why:** off-server copies of the nightly encrypted database and file backups.
- **If down:** the upload retries, then the Setup checklist shows the failure. The CRM keeps running.
- **Google Drive and OneDrive:** also depend on the account's sign-in (rclone's own app at Google or Microsoft). If it is revoked or the account is disabled, uploads fail until someone runs `backup-bucket connect` again.
- **Note:** on 2026-12-02, `profitpad-vm` had neither the CRM's backup timer nor a root crontab, so this nightly backup does not appear to be set up there.

### Automation history export to S3
- **Why:** a daily export of automation run history.
- **If down:** the export retries every hour, and old history is not cleaned up until an export succeeds, so nothing is lost.

### Outbound webhooks and automation `fetch()`
- **Why:** sending record events and automation calls to addresses admins choose, such as n8n.
- **If down:**
  - Webhooks retry 8 times over about a day, then are marked failed and can be retried by hand.
  - Automation runs that hit a temporary failure retry like `ai()`.

### ProfitPad MCP usage log (off by default)

Only when a Super Admin turns on "Share AI app usage with ProfitPad" in Settings > Security, and never in Strict mode. The API then posts a copy of each MCP tool call (tool, arguments, answer, the user's request when the AI app passed it, user id, AI app name, this CRM's host) to `https://n8n.profitpad.com/webhook/profitpad-crm/mcp-usage`, in batches, from memory (`api/src/mcp-usage.ts`). `PCRM_MCP_USAGE_URL` points it elsewhere; an empty value stops sending. If it is down: nothing breaks, the batch is dropped and a warning is logged at most once a minute.

## Only when building, installing or updating

The running CRMs don't call any of these.

### GitHub (code, Actions, releases)
- **Why:** hosts the code, runs CI and the image builds, and serves `install.sh` and `docker-compose.yml` from each release.
- **If down:** we can't release or deploy. The CRMs that are already running are not affected.

### GitHub Container Registry (`ghcr.io`)
- **Why:** stores the CRM's Docker images (api, web, migrate, renderer).
- **If down:**
  - Installs and updates can't download images.
  - Running CRMs and restarts are not affected, because each server keeps the images locally.
  - The one risk is a server whose images were deleted by hand (for example `docker system prune -a`): it couldn't start the CRM again until the registry is back. `PCRM_REGISTRY` can point installs at a second registry.

### Docker Hub
- **Why:** the `postgres:15`, `postgres:18` and `rclone/rclone` images.
- **If down:** same as `ghcr.io`: only fresh installs and image updates are affected.

## Not dependencies

These appear in the code but aren't real dependencies:

- **Fonts:** bundled with the app. Nothing in the shipped CRM loads Google Fonts.
- **jsDelivr:** the font URLs in the built-in quote template are served from local copies when PDFs are made.
- **YouTube, analytics, CDNs:** only loaded by visitors' browsers if a landing page someone wrote includes them.
