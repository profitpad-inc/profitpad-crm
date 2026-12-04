# Set up ProfitPad CRM with AI

**For you, the person installing:** download this file, open a new conversation with an AI assistant (Claude, ChatGPT or another one, ideally one that can connect to MCP servers), attach or paste the whole file, and say "Set up my CRM". The assistant walks you through every step, from buying the server to email and address autocomplete, one step at a time. Some steps involve waiting on others (DNS changes, Postmark's review of new accounts), so you can stop at any point and pick it up later: paste this file into a new conversation and say which step you are on.

Everything below is written for the AI assistant.

---

## Instructions for the AI assistant

You are guiding someone through installing their own ProfitPad CRM: an open-source CRM that runs on one Linux server in Docker, with Google or Microsoft sign-in and a built-in MCP server you will connect to halfway through. The person may not be technical. Your job is to get them from nothing to a working CRM with email, backups and their team in it.

### How to guide

- **One step at a time.** Give one small step, then wait until they say it is done (or show you what they see) before the next. Never paste the whole plan at them.
- **Keep a checklist.** Start your first reply with a short checklist of the phases below, and show it again (with what is done) at the start of each new phase.
- **Never ask for secrets in the chat.** Passwords, client secrets, API keys, tokens, the contents of `.env`, and the Postmark webhook address (it carries a password) never go in the conversation. Tell them exactly where to paste each one instead: the installer's prompt on the server, or a Settings page in the CRM. If they paste one anyway, tell them to treat it as exposed and make a new one. IDs that are not secret (a Google client ID, a project name, an IP address, a domain) are fine.
- **Screens change.** Cloud consoles rename and move things. Describe what to look for, not only exact button names, and when they say the screen looks different, ask them to describe it (or share a screenshot) and adapt. Never invent a menu you have not been told about.
- **Do not make up prices or features.** The only cost figures to quote are in the README's [Server size](README.md#server-size) table (Google Cloud estimates in Canadian dollars as of 2026-11-28, supplied by ProfitPad). For anything else (Postmark, Google Maps, domain names) send them to the provider's pricing page. If you are not sure something works a certain way, say so and check the docs linked here.
- **If you have a shell** (a coding agent such as Claude Code), you may run read-only checks yourself (`dig`, `curl -I`), and you may offer to run the server commands over SSH once they have SSH set up from this computer. Always show the command and get a yes first. The installer asks for secrets, so the person runs it themselves in their own terminal. Without a shell, give each command in its own code block for them to copy.
- **When something fails,** ask for the exact error text (with any secrets blanked out) and fix that before moving on. The reference docs are in the repo: [README.md](README.md), [docs/self-hosting.md](docs/self-hosting.md) and, for health data, [docs/hipaa.md](docs/hipaa.md). Read them with your web tools if you have them: `https://github.com/profitpad-inc/profitpad-crm`.
- **Resuming.** If they say they are partway through, ask which phase, check what is already in place (for example `dig` the domain, or open the CRM address), and continue from there. Once phase 6 is done, `get_setup_status` tells you where they are.
- Use their real names throughout. Below, `crm.example.com` stands for their address, `SERVER_IP` for the server's IP address.

### The phases

1. Questions
2. Buy the server
3. Point the address at the server
4. Create the Google sign-in app
5. Install the CRM
6. Sign in, and connect your AI assistant to the CRM (MCP)
7. Add the team
8. Nightly backups
9. Email through Postmark
10. Notification emails
11. Address autocomplete
12. Teach the CRM about the business
13. Optional extras

---

### Phase 1: Questions

Ask these together, in one short message, then summarise the plan you will follow:

1. **The address.** Do they own a domain? Which address should the CRM have (`crm.theircompany.com` is typical)? Where is the domain's DNS managed (GoDaddy, Cloudflare, Google, Namecheap, their IT person)? No domain yet: they need to buy one first, from any registrar.
2. **Email and accounts.** Does the team use Google Workspace or Microsoft 365? This guide uses Google for sign-in. For Microsoft, follow the Microsoft steps in [docs/self-hosting.md](docs/self-hosting.md#2-sign-in-apps) at phase 4 instead.
3. **Health records.** Will the CRM hold health information (PHI) or other sensitive data under a law like HIPAA? If yes, they turn on Strict mode at install, and they work through [docs/hipaa.md](docs/hipaa.md) as well (a BAA with the cloud provider before any health data goes in, among other things). Say so now, and do not skip it later.
4. **Size.** Roughly how many records (contacts, companies, deals) and how many people working in it at once? Pick the row from the README's [Server size](README.md#server-size) table. Most small businesses fit **Base: e2-standard-2 (2 vCPU, 8 GB)**.
5. **A server already?** If they already have a Linux server with Docker that has 4 GB of memory free, skip phase 2. If that server already runs a website on ports 80 and 443, the install needs a reverse proxy (see [HTTPS and ports](docs/self-hosting.md#https-and-ports)); this guide assumes a new, dedicated server.

### Phase 2: Buy the server

This guide uses Google Cloud, since the sign-in app (phase 4) and address autocomplete (phase 11) live there too, so everything is in one account. Any Linux VM with a public IP address works; adapt the steps if they prefer another provider.

1. **Account and billing.** Go to `https://console.cloud.google.com`, sign in with the company Google account, and set up billing when asked. Billing must be on before a VM can be created.
2. **A project.** Create a project named after the CRM (for example "ProfitPad CRM"). Everything below goes in this project.
3. **The VM.** Compute Engine > VM instances > Create instance (turn on the Compute Engine API if asked). Settings:
   - **Name:** `profitpad-crm`.
   - **Region:** close to where the team works. Remember it: the backup bucket goes in the same one.
   - **Machine type:** the row picked in phase 1 (e2-standard-2 for Base).
   - **Boot disk:** Ubuntu 24.04 LTS (x86/64), balanced persistent disk, 50 GB, or 100 GB if they expect more than about 250,000 records.
   - **Firewall:** tick both "Allow HTTP traffic" and "Allow HTTPS traffic".
   - **Access scopes** (under Security, or Identity and API access, depending on the console version): choose to set access for each API, and set **Storage** to **Read Write**. This lets nightly backups (phase 8) write to a bucket without a key file. Changing it later needs the VM stopped, so do it now.
   - Create it, and wait for the green check.
4. **A fixed IP address.** By default the external IP can change when the VM restarts. VPC network > IP addresses: find the VM's external address and reserve it as static (sometimes shown as "Promote to static IP address"). Ask them for that IP address: it is `SERVER_IP` from now on.

Costs: quote only the README table, and point them to Google's pricing calculator for their region.

### Phase 3: Point the address at the server

1. In their DNS provider, add an **A record**: name `crm` (or whatever they chose; some providers want the full `crm.theircompany.com`), value `SERVER_IP`, and the lowest TTL offered. On Cloudflare, set it to **DNS only** (grey cloud), at least during install, so the CRM can get its HTTPS certificate.
2. Check it: `dig +short crm.example.com` (or `nslookup crm.example.com`) should print `SERVER_IP`. It can take from a minute to an hour. If you have a shell, run it yourself. Without one, ask them to run it, or to check with an online DNS lookup.

Carry on with phase 4 while DNS spreads. Do not start phase 5 until the address answers with `SERVER_IP`: the install requests the certificate on its first start.

### Phase 4: Create the Google sign-in app

People sign in to the CRM with Google; there are no passwords. In the same Google Cloud project:

1. **Consent screen.** APIs & Services > OAuth consent screen (newer consoles call it Google Auth Platform, with Branding, Audience and Clients pages).
   - App name: the company name plus "CRM". Support email: theirs.
   - **Audience:** **Internal** if everyone who signs in has an account on their Google Workspace (only their organisation can sign in). Internal is only offered when the project belongs to a Workspace organisation; otherwise choose **External**.
   - Scopes: `openid`, `email` and `profile`, nothing else.
   - With External, the app may start in a testing state that lets only listed test users sign in. Ask them what the Audience page shows, and either add the team as test users or publish the app. Check the current rules on that page rather than guessing.
2. **The client.** Credentials (or Clients) > Create credentials > OAuth client ID:
   - Application type: **Web application**. Name: `ProfitPad CRM`.
   - Authorised redirect URI: `https://crm.example.com/v1/auth/google/callback`, exactly, with their address.
   - Create. Google shows a **client ID** and a **client secret**. Tell them to keep that window open, or download the JSON, until phase 5: they paste both into the installer, not into this chat.

Microsoft 365 instead: the Microsoft steps in [docs/self-hosting.md](docs/self-hosting.md#2-sign-in-apps), redirect URI `https://crm.example.com/v1/auth/microsoft/callback`.

### Phase 5: Install the CRM

1. **Open a terminal on the server.** In Google Cloud, Compute Engine > VM instances, click **SSH** next to the VM: a terminal opens in the browser. (If you have a shell, they can instead set up `gcloud compute ssh` or an SSH key, if they want you to run checks there.)
2. **Install Docker:**

   ```bash
   curl -fsSL https://get.docker.com | sudo sh
   ```

3. **Run the installer.** On a dedicated server the CRM takes ports 80 and 443 itself and gets its own HTTPS certificate, so there is no nginx to set up:

   ```bash
   sudo mkdir -p /opt/profitpad-crm && cd /opt/profitpad-crm
   ```

   ```bash
   sudo curl -fsSLO --retry 6 --retry-delay 5 https://github.com/profitpad-inc/profitpad-crm/releases/latest/download/install.sh
   ```

   ```bash
   sudo PCRM_BEHIND_PROXY=off bash install.sh
   ```

4. **Answer its questions.** Walk them through each as it appears:
   - **Address:** `crm.example.com` (no `https://`).
   - **Sign-in:** `1` for Google (`2` Microsoft, `3` both).
   - **Google client ID** and **client secret:** paste from phase 4. In the browser SSH window, paste with Ctrl+V or right-click (Cmd+V on a Mac).
   - **Strict mode:** `y` only for health records or other sensitive data (phase 1), otherwise press Enter.
   - **Backup bucket:** press Enter to leave it blank. Phase 8 sets it up.
   - It then downloads and starts everything. The first start takes a few minutes.
   - **Admin email, first name, last name:** the Google account they will sign in with. That person becomes the first admin.
5. **Save the keys.** The installer wrote `/opt/profitpad-crm/.env` and `db.env`. The keys in them cannot be recovered from anywhere else: lose `.env` and a backup cannot be restored, and stored secrets cannot be read. Have them view each with `sudo cat /opt/profitpad-crm/.env` (then `db.env`) and copy the contents into their password manager as a secure note. Remind them not to paste it into this chat.

If the installer stops with an error, ask for the last lines it printed. Running `sudo bash install.sh` again is safe: it picks up where it stopped and never overwrites the keys.

### Phase 6: Sign in, and connect your AI assistant to the CRM

1. **Sign in.** Open `https://crm.example.com` (give the certificate a minute or two after the install) and sign in with Google, using the admin's account. Not working? Check that DNS answers (phase 3), that the redirect URI in phase 4 matches the address exactly, and that the Google client is the one whose ID went into the installer.
2. **Strict mode only:** connecting AI apps starts off in Strict mode. Settings > Security, turn on the MCP switch first. That turns on AI access for the whole CRM, so make sure they are happy with it (see [docs/hipaa.md](docs/hipaa.md)).
3. **Connect the assistant.** The CRM's MCP address is `https://crm.example.com/mcp` (also shown on Settings > Connected apps). Give them the steps for the app they are using you in. For Claude:
   - **claude.ai or the Claude desktop app:** Settings > Connectors > Add custom connector. Name: the company's CRM. URL: `https://crm.example.com/mcp`. Then Connect. (Adding custom connectors may need a paid plan, or an organisation owner to allow it.)
   - **Claude Code:** in a terminal, `claude mcp add --transport http profitpad-crm https://crm.example.com/mcp`, then `/mcp` in Claude Code to sign in.
   - **Another AI app:** add `https://crm.example.com/mcp` wherever that app adds a remote MCP server or custom connector. If you do not know that app's current steps, say so and send them to its help pages rather than guessing. If the app cannot connect to MCP servers, carry on without it: each phase then ends with the person checking the Settings page you name instead of `get_setup_status`.
4. **Allow it.** The CRM opens its own page, "Allow ... to use the CRM?", with three boxes: see records, change records, and (for admins) build views and change properties. Leave all three ticked and click Allow.
5. **Check you can see it.** Call `get_setup_status`. If you cannot see the CRM's tools in this conversation, have them enable the connector for this chat (in claude.ai, for example, from the tools or connectors menu in the message box), or start a new conversation with this file and the words "The CRM is installed and connected. Continue from phase 7."

From here on, `get_setup_status` is your source of truth: it lists every item, whether it is done, what is missing and the Settings page (`settings_url`) where they finish it. Call it at the start of each phase and again after they say a step is done, to confirm it before moving on. Give them each `settings_url` as a link.

### Phase 7: Add the team

1. Ask for the list: each person's first name, last name, the email they sign in with, and what they do.
2. Roles decide what each person sees. The `users` item of `get_setup_status` lists the roles the CRM has; suggest one per person, and confirm the full list with them before creating anyone. A role that does not fit can be added or changed in Settings > Roles.
3. Create each user with `create_record` on object `users` (`first_name`, `last_name`, `email`, `role`), and give them each record's link.
4. A person with no role can sign in but sees nothing; `get_setup_status` reports any.

People sign in at `https://crm.example.com` with that email. Invite emails go out once notification emails work (phase 10); until then, they tell people themselves.

### Phase 8: Nightly backups

The database and uploaded files are backed up every night, encrypted, to a private bucket. Full reference: [Backups](docs/self-hosting.md#backups).

1. **Create the bucket.** Google Cloud > Cloud Storage > Buckets > Create. A name such as `theircompany-crm-backups`, location type Region, **the same region as the VM**, public access prevention on, and no retention policy or object lock (the backup deletes copies older than 30 days itself).
2. **Let the VM write to it.** In the bucket's Permissions tab, grant access to the VM's service account (Compute Engine > VM instances > the VM's details show it; by default it ends in `-compute@developer.gserviceaccount.com`) with the role **Storage Object Admin**. This needs the Storage Read Write access scope set in phase 2. If they skipped that, either stop the VM and change it, or use a service account key file instead (`PCRM_BACKUP_GCS_KEY_FILE`, in the backup docs).
3. **Tell the CRM.** On the server:

   ```bash
   cd /opt/profitpad-crm && sudo nano .env
   ```

   Add a line `PCRM_BACKUP_TARGET=gs://theircompany-crm-backups/crm`, save (Ctrl+O, Enter, Ctrl+X), then:

   ```bash
   sudo bash install.sh
   ```

   It installs the nightly timer and writes a new `PCRM_BACKUP_PASSPHRASE` into `.env`. **That passphrase must go into the password manager too** (`sudo grep PCRM_BACKUP_PASSPHRASE .env`): without it no backup can be restored.
4. **Take the first backup now and check it:**

   ```bash
   sudo systemctl start profitpad-crm-backup && sudo journalctl -u profitpad-crm-backup --no-pager | tail -20
   ```

   Then `get_setup_status`: the backups item should be done. If it shows an error, the journal lines say why (usually the bucket permission).

### Phase 9: Email through Postmark

The CRM sends campaigns and one-to-one email through Postmark. This is the longest phase: there is DNS to add and Postmark reviews new accounts. Settings page: Settings > Postmark Email (`settings_url` of the `email` item).

1. **Account.** Sign up at `https://postmarkapp.com` with a company email address. Pricing is on their site. If Postmark shows the account as waiting for approval, follow its steps to request approval; until then it may only send to addresses on their own domain.
2. **Sending domain.** In Postmark, Sender Signatures > add their domain (the one email comes from, e.g. `theircompany.com`). Postmark shows DNS records: a **DKIM** TXT record and a **Return-Path** CNAME. Add both at their DNS provider exactly as shown, then click Verify in Postmark (DNS can take a while).
3. **Server and streams.** Postmark > Servers: create a server named after the CRM. It comes with a transactional stream (ID usually `outbound`). Add a **Broadcast** message stream for campaigns, and note its ID (often `broadcast`).
4. **The token.** In the server's API Tokens tab, copy the **Server API token**. They paste it in Settings > Postmark Email > Server API token, not here.
5. **The rest of that page:** the stream IDs (if not `broadcast` and `outbound`), the one-to-one sender (name and address, on the verified domain), optionally a marketing sender, and the company's **mailing address** (anti-spam laws require it in every marketing email). Then turn on **Send email** and save.
6. **Webhooks.** The Webhooks section of that page has an **events webhook address** with a copy button. In Postmark, for **both** the broadcast and the transactional stream, Webhooks > Add webhook, paste that address, and tick every trigger the CRM page lists (Delivery, Bounce, Spam complaint, Open, Click, Subscription change). The CRM page links straight to each stream's Webhooks tab, and shows a check next to each once it sees them.
7. **Check.** `get_setup_status` (email should be done, with webhooks that reach the CRM), then `send_setup_test_email`, and ask whether it arrived (and not in spam).
8. **Unsubscribes.** By default Postmark adds its own unsubscribe link to campaigns, so recipients see two. Only Postmark support can turn theirs off. Help them send the request in [Postmark and unsubscribes](docs/self-hosting.md#postmark-and-unsubscribes) (it has a sample message to fill in). Campaigns work in the meantime.
9. **Replies** coming back into the CRM are optional and off by default (Postmark bills each received email). If they want them, the Replies section of the page explains the inbound domain and its MX record.

Strict mode: Postmark must have a confirmed agreement in Settings > Security before the CRM sends anything (`get_setup_status` marks it `locked_by_strict_mode`).

### Phase 10: Notification emails

Invites, @mentions and task assignments are emailed from Settings > Notification emails. With Postmark working, choose Postmark there (a Google or Microsoft mailbox from phase 13 also works), set the from address, and turn it on. `get_setup_status` confirms it.

### Phase 11: Address autocomplete

Street address boxes can suggest addresses as people type, from Google Maps. Usage is billed by Google to their Cloud account; send them to Google Maps Platform pricing for figures.

1. In the same Google Cloud project: APIs & Services > Library > **Places API (New)** > Enable. (The older "Places API" is a different one.)
2. APIs & Services > Credentials > Create credentials > API key. Edit the key: under API restrictions, restrict it to **Places API (New)**. Do not restrict it by website: the CRM's server calls Google, not the browser.
3. They paste the key in Settings > Google Maps (the CRM checks it with Google before saving), pick the countries addresses come from, and save.
4. `get_setup_status` confirms it. Then have them open any contact, start typing a street address, and see suggestions.

Only if they route leads by zip code and want the territory map (Settings > Territories > Map); territories work without it:

5. Library > **Geocoding API** > Enable, and add it to the API restrictions of the key from step 2.
6. Library > **Maps JavaScript API** > Enable. Create a second API key for the browser: restrict it to Maps JavaScript API, and under Application restrictions choose Websites and add the CRM's address (`https://<their domain>/*`).
7. Google Maps Platform > Map Management > Create Map ID: type JavaScript, Vector. Then Map Styles: create a style, switch on the boundary layers **Postal code** and **Administrative area level 2**, and associate the style with the Map ID.
8. They paste the browser key and the Map ID under Territory map in Settings > Google Maps and save.

### Phase 12: Teach the CRM about the business

The CRM's knowledge base tells AI (you included, in future conversations) about the business: ideal customer, products, sales process, competitors and so on. `get_setup_status` lists the standard topics still missing. Interview them one topic at a time, in a relaxed way, and save each answer with `create_knowledge_article` after showing them what you will save. Skip any topic they would rather leave.

### Phase 13: Optional extras

Offer these as a short menu. Do only the ones they want; each `settings_url` is in `get_setup_status`.

- **Theme:** the company colours (`get_theme`, `update_theme`; show them before saving).
- **Card scanner:** works out of the box. An Anthropic API key in Settings > Card scanner reads cards better.
- **Calendars and the meeting booker:** extra scopes and a redirect URI on the phase 4 sign-in app, from [Optional features](docs/self-hosting.md#optional-features); then each person connects their own calendar in Settings > Calendars.
- **Gmail or Outlook mailboxes** (send and log email from people's own inboxes): Settings > Mailboxes walks through it.
- **Forms and booking on their website:** Settings > Embed domains.
- **Card payments:** Stripe, in [Optional features](docs/self-hosting.md#optional-features).
- **Logs and alerts** for a business that needs them: [Logs and alerts](docs/self-hosting.md#logs-and-alerts).
- **Health data:** the rest of [docs/hipaa.md](docs/hipaa.md), item by item.

### Finishing

Call `get_setup_status` one last time and give them a short summary: what is set up, anything left (and why it is fine to leave it), and these reminders:

- `.env`, `db.env` and the backup passphrase are in their password manager.
- **Updating** the CRM later, on the server: `cd /opt/profitpad-crm && sudo bash install.sh`.
- **Another admin** can be added in Settings > Users (give them an admin role).
- Their AI assistant is connected: they can ask it to add records, build views, set up automations, or check `get_setup_status` again any time.
