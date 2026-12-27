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
- **Screens change.** Hosting panels and cloud consoles rename and move things. Describe what to look for, not only exact button names, and when they say the screen looks different, ask them to describe it (or share a screenshot) and adapt. Never invent a menu you have not been told about.
- **Do not make up prices or features.** Do not quote costs from memory: for the server, Postmark, Google Maps, backup storage and domain names, send them to the provider's pricing page. The cost table in the README is for Google Cloud servers, not hosting.com. If you are not sure something works a certain way, say so and check the docs linked here.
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
9. Notification emails (through Google)
10. Calendars
11. Address autocomplete
12. Teach the CRM about the business
13. Optional extras

---

### Phase 1: Questions

Ask these together, in one short message, then summarise the plan you will follow:

1. **The address.** Do they own a domain? Which address should the CRM have (`crm.theircompany.com` is typical)? Where is the domain's DNS managed (GoDaddy, Cloudflare, Google, Namecheap, their IT person)? No domain yet: they need to buy one first, from any registrar.
2. **Email and accounts.** Does the team use Google Workspace or Microsoft 365? This guide uses Google for sign-in. For Microsoft, follow the Microsoft steps in [docs/self-hosting.md](docs/self-hosting.md#2-sign-in-apps) at phase 4 instead.
3. **Health records.** Will the CRM hold health information (PHI) or other sensitive data under a law like HIPAA? If yes, they turn on Strict mode at install, and they work through [docs/hipaa.md](docs/hipaa.md) as well (a BAA with the server's provider before any health data goes in, among other things). This guide's server, hosting.com, has not been checked for a BAA: use a provider that signs one, such as Google Cloud, unless hosting.com confirms in writing that it will. Say so now, and do not skip it later.
4. **Size.** Roughly how many records (contacts, companies, deals) and how many people working in it at once? Pick the row from the README's [Server size](README.md#server-size) table, then the smallest hosting.com plan that meets it (phase 2). Most small businesses fit **Base**, which is the **Linux VPS 8GB** plan. That plan was load tested on 2026-12-27 (the table's **Base plus** row: up to 150 people at once with 1.5 million records and 1.2 million activities; a few pages that look up associated records are too slow at that size, see the notes under the table). The other hosting.com plans have not been tested, so treat their limits as estimates.
5. **A server already?** If they already have a Linux server with Docker that has 4 GB of memory free, skip phase 2. If that server already runs a website on ports 80 and 443, the install needs a reverse proxy (see [HTTPS and ports](docs/self-hosting.md#https-and-ports)); this guide assumes a new, dedicated server.

### Phase 2: Buy the server

This guide uses an unmanaged Linux VPS from hosting.com. Any Linux server with a public IP address works; adapt the steps if they prefer another provider.

1. **The plan.** Go to `https://hosting.com/hosting/vps-hosting/unmanaged/linux/`. It must be an **unmanaged** plan: the managed ones do not give full root access, which the install needs. Plans as listed on 2026-12-25 (check that they still match):

   | Plan | CPU cores | Memory | Disk | README row it covers |
   |---|---|---|---|---|
   | Linux VPS 4GB | 2 | 4 GB | 80 GB | Minimum |
   | **Linux VPS 8GB** | **4** | **8 GB** | **160 GB** | **Base**, **Base plus** |
   | Linux VPS 16GB | 8 | 16 GB | 320 GB | Medium |
   | Linux VPS 32GB | 16 | 32 GB | 640 GB | Large |

   The Linux VPS 2GB plan is too small.
2. **The billing term.** The page shows prices for monthly, yearly and three-year terms. The low prices are for paying a long term up front, and the plan renews at a higher one. Have them read both the amount due today and the renewal price before they pay.
3. **The options at checkout:**
   - **Operating system:** Debian 13, or Debian 12 if 13 is not offered (ProfitPad's own CRMs run on Debian 12). Ubuntu LTS should work with the same commands, but is not what ProfitPad runs.
   - **Location:** the one closest to where the team works.
   - **Control panel** (cPanel, Webuzo) and other paid add-ons: none. The CRM does not need them, and a control panel can take ports 80 and 443, which the CRM uses.
   - They choose any password themselves and keep it in their password manager, not in this chat.
4. **The IP address.** After the welcome email arrives, log in at `https://my.hosting.com` > Hosting & Servers > Manage next to the VPS. The Overview tab shows the server's status and **IP address**. Ask them for that address: it is `SERVER_IP` from now on. The plan includes one dedicated IPv4 address (hosting.com's support confirmed this for the 8GB plan). IPv6 and extra addresses are not offered.

Unmanaged means hosting.com runs the hardware and network, and the customer looks after everything on the server: updates, firewall and backups. hosting.com does not back up unmanaged servers, so do not let them skip phase 8.

### Phase 3: Point the address at the server

1. In their DNS provider, add an **A record**: name `crm` (or whatever they chose; some providers want the full `crm.theircompany.com`), value `SERVER_IP`, and the lowest TTL offered. On Cloudflare, set it to **DNS only** (grey cloud), at least during install, so the CRM can get its HTTPS certificate.
2. Check it: `dig +short crm.example.com` (or `nslookup crm.example.com`) should print `SERVER_IP`. It can take from a minute to an hour. If you have a shell, run it yourself. Without one, ask them to run it, or to check with an online DNS lookup.

Carry on with phase 4 while DNS spreads. Do not start phase 5 until the address answers with `SERVER_IP`: the install requests the certificate on its first start.

### Phase 4: Create the Google sign-in app

People sign in to the CRM with Google; there are no passwords. The sign-in app lives in Google Cloud, separate from the server at hosting.com.

1. **A project.** Go to `https://console.cloud.google.com`, sign in with the company Google account, and create a project named after the CRM (for example "ProfitPad CRM"). Phases 8 to 11 use the same project.
2. **Turn on every Google API the CRM uses**, all at once, so no later phase has to. With the new project selected, open this link and click through to enable them:

   ```
   https://console.cloud.google.com/flows/enableapi?apiid=gmail.googleapis.com,calendar-json.googleapis.com,meet.googleapis.com,places.googleapis.com,geocoding-backend.googleapis.com,maps-backend.googleapis.com
   ```

   If the link does not work, or to check: APIs & Services > Library, search for each one and click Enable:
   - **Gmail API** (notification emails, phase 9)
   - **Google Calendar API** (calendars, phase 10)
   - **Google Meet API** (meeting recordings and transcripts)
   - **Places API (New)** (address autocomplete, phase 11; the older "Places API" is a different one)
   - **Geocoding API** and **Maps JavaScript API** (the territory map, phase 11)

   If Google asks for a billing account, set it up now: phases 8 and 11 need it anyway. Google bills for usage; send them to its pricing pages for figures.
3. **Consent screen.** APIs & Services > OAuth consent screen (newer consoles call it Google Auth Platform, with Branding, Audience and Clients pages).
   - App name: the company name plus "CRM". Support email: theirs.
   - **Audience:** **Internal** if everyone who signs in has an account on their Google Workspace (only their organisation can sign in). Internal is only offered when the project belongs to a Workspace organisation; otherwise choose **External**.
   - Scopes: `openid`, `email` and `profile`, nothing else.
   - With External, the app may start in a testing state that lets only listed test users sign in. Ask them what the Audience page shows, and either add the team as test users or publish the app. Check the current rules on that page rather than guessing.
4. **The client.** Credentials (or Clients) > Create credentials > OAuth client ID:
   - Application type: **Web application**. Name: `ProfitPad CRM`.
   - Authorised redirect URIs: add **both** of these, exactly, with their address. The first is for signing in, the second for calendars:

     ```
     https://crm.example.com/v1/auth/google/callback
     https://crm.example.com/v1/calendar/google/callback
     ```

   - Create. Google shows a **client ID** and a **client secret**. Tell them to keep that window open, or download the JSON, until phase 5: they paste both into the installer, not into this chat.

Microsoft 365 instead: the Microsoft steps in [docs/self-hosting.md](docs/self-hosting.md#2-sign-in-apps), with both redirect URIs: `https://crm.example.com/v1/auth/microsoft/callback` and `https://crm.example.com/v1/calendar/microsoft/callback`.

### Phase 5: Install the CRM

1. **Open a terminal on the server.** They connect with SSH from their own computer: Terminal on a Mac, PowerShell on Windows.

   ```bash
   ssh root@SERVER_IP
   ```

   The username and password come from the welcome email or the server's page in the hosting.com panel (the password is under **Product Secrets**); if the username there is not `root`, use that one. Nothing shows while the password is typed. The first time, SSH asks whether to trust the server: answer `yes`. If the connection is refused, check the welcome email for another SSH port (hosting.com uses 7822 on some accounts) and add it: `ssh -p 7822 root@SERVER_IP`.
2. **Secure and update the server.**
   - If the password was sent by email, change it now with `passwd`, and save the new one in their password manager.
   - Check that the server can look up website names. A new hosting.com Debian 13 server has come without this working, and then every download fails with "Temporary failure resolving":

     ```bash
     getent hosts deb.debian.org
     ```

     If it prints an address, carry on. If it prints nothing, look at the server's DNS settings (this only reads them):

     ```bash
     ls -l /etc/resolv.conf; cat /etc/resolv.conf; grep -rn dns-nameservers /etc/network/
     ```

     If `/etc/resolv.conf` is an ordinary file with no `nameserver` line, fill it in, with the addresses the last command lists if they differ from these two (with a username other than `root`, put `sudo` in front of `tee`):

     ```bash
     printf 'nameserver 1.1.1.1\nnameserver 8.8.8.8\n' | tee /etc/resolv.conf
     ```

     Then run the first check again; it must print an address. If the file is a link to another file (`->`) or already lists nameservers, the cause is something else: work it out from the output before changing anything.
   - Install the updates and a few tools. Logged in as `root`, run it as written: a new Debian server may not have `sudo` yet, and this installs it. With any other username, put `sudo` in front of each `apt-get`.

     ```bash
     apt-get update && apt-get -y upgrade && apt-get install -y sudo curl ufw nano unattended-upgrades
     ```

   - Turn on automatic security updates:

     ```bash
     printf 'APT::Periodic::Update-Package-Lists "1";\nAPT::Periodic::Unattended-Upgrade "1";\n' | sudo tee /etc/apt/apt.conf.d/20auto-upgrades
     ```

   - Turn on the firewall, leaving open only SSH and the CRM's two ports. The first line opens the SSH port this connection is using, so they are not locked out. It must answer "Rules updated" or "Rule added" before they go on:

     ```bash
     sudo ufw allow "$(echo $SSH_CONNECTION | awk '{print $4}')/tcp"
     ```

     ```bash
     sudo ufw allow 80/tcp && sudo ufw allow 443/tcp && sudo ufw --force enable
     ```

     Before they close this window, have them open a second one and check that SSH still connects. If they do get locked out, the server's panel has a VNC console: my.hosting.com > Hosting & Servers > Manage > Login (Virtualizor).
   - Restart once so the updates take effect: `sudo reboot`, wait a minute, and connect again.

   After the restart, give them this as **one command**, not separate steps. It checks that DNS still works, installs Docker, and prints the versions:

   ```bash
   getent hosts deb.debian.org && curl -fsSL https://get.docker.com | sudo sh && sudo docker --version && sudo docker compose version
   ```

   It takes a few minutes and should end with two version numbers, Docker and Docker Compose. If it stops at once and prints nothing, DNS did not survive the restart: look at `/etc/resolv.conf` again and find out what empties it before carrying on.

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
   - **Google client ID** and **client secret:** paste from phase 4. Paste with Cmd+V in Terminal on a Mac, or right-click in PowerShell.
   - **Strict mode:** `y` only for health records or other sensitive data (phase 1), otherwise press Enter.
   - **Backup bucket:** press Enter to leave it blank. Phase 8 sets it up.
   - It then downloads and starts everything. The first start takes a few minutes.
   - **Admin email, first name, last name:** the Google account they will sign in with. That person becomes the first admin.
   - It then waits until the CRM answers at its address, certificate included, before it says "Done". This can take a few minutes: have them leave it running and tell you when it says "Done". If you can open web pages or have a shell, check `https://crm.example.com/health` yourself as well, and keep checking until it answers `{"ok":true}` before you reply that the CRM is ready. Do not send them to a page that is not up yet.
5. **Save the keys.** The installer wrote `/opt/profitpad-crm/.env` and `db.env`. The keys in them cannot be recovered from anywhere else: lose `.env` and a backup cannot be restored, and stored secrets cannot be read. Have them view each with `sudo cat /opt/profitpad-crm/.env` (then `db.env`) and copy the contents into their password manager as a secure note. Remind them not to paste it into this chat.

If the installer says port 80 or 443 is already in use, something else on the server is a web server (often a control panel or Apache that came with the system image). Find out what it is with `sudo ss -ltnp | grep -E ':(80|443) '` before removing anything.

If the installer stops with another error, ask for the last lines it printed. Running `sudo bash install.sh` again is safe: it picks up where it stopped and never overwrites the keys.

### Phase 6: Sign in, and connect your AI assistant to the CRM

1. **Sign in.** Once the installer has said "Done", open `https://crm.example.com` and sign in with Google, using the admin's account. Not working? Check that DNS answers (phase 3), that both redirect URIs in phase 4 match the address exactly, and that the Google client is the one whose ID went into the installer.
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

People sign in at `https://crm.example.com` with that email. Invite emails go out once notification emails work (phase 9); until then, they tell people themselves.

### Phase 8: Nightly backups

The database and uploaded files are backed up every night, encrypted, to a private bucket. Full reference: [Backups](docs/self-hosting.md#backups).

hosting.com does not back up unmanaged servers, so this is the only copy. This guide uses a Google Cloud Storage bucket in the phase 4 project. An S3 or S3-compatible bucket, Google Drive or OneDrive also work: follow the backup docs for those instead of steps 1 to 3.

1. **Create the bucket.** In the phase 4 project, set up billing if it is not on yet (storage is billed by Google; send them to its pricing page). Then Cloud Storage > Buckets > Create. A name such as `theircompany-crm-backups`, location type Region, a region near the team, public access prevention on, and no retention policy or object lock (the backup deletes copies older than 30 days itself).
2. **Make a key for the server.**
   - IAM & Admin > Service Accounts > Create service account, named `crm-backups`. Give it no project roles.
   - In the bucket's Permissions tab, grant that service account's email address the role **Storage Object Admin**. It can then reach this bucket only.
   - Back in the service account: Keys > Add key > Create new key > JSON. A file downloads. It is a secret: it never goes in this chat.
   - If Google says key creation is disabled, the organisation has a policy against it. Use Google Drive instead ([Google Drive or OneDrive](docs/self-hosting.md#google-drive-or-onedrive)) rather than loosening the policy.
3. **Tell the CRM.** Copy the key file to the server. From a **new** terminal window on their own computer, not the one connected to the server, with the real path of the downloaded file (add `-P` and the port after `scp` if SSH uses another port):

   ```bash
   scp ~/Downloads/KEY_FILE.json root@SERVER_IP:/opt/profitpad-crm/gcs-backup-key.json
   ```

   Then in the server's window:

   ```bash
   cd /opt/profitpad-crm && sudo chmod 600 gcs-backup-key.json && sudo nano .env
   ```

   Find these two lines near the end and fill them in. The key file needs its full path, as here; the name alone does not work:

   ```
   PCRM_BACKUP_TARGET=gs://theircompany-crm-backups/crm
   PCRM_BACKUP_GCS_KEY_FILE=/opt/profitpad-crm/gcs-backup-key.json
   ```

   Save (Ctrl+O, Enter, Ctrl+X), then:

   ```bash
   sudo bash install.sh
   ```

   It installs the nightly timer. **The backup passphrase must be in the password manager too** (`sudo grep PCRM_BACKUP_PASSPHRASE .env`): it is in the `.env` they saved in phase 5, so check that it is there and matches. Without it no backup can be restored. Once the first backup works, have them delete the key file from their Downloads folder.
4. **Take the first backup now and check it:**

   ```bash
   sudo systemctl start profitpad-crm-backup && sudo journalctl -u profitpad-crm-backup --no-pager | tail -20
   ```

   Then `get_setup_status`: the backups item should be done. If it shows an error, the journal lines say why (usually the bucket permission or the key file's path).

### Phase 9: Notification emails

Invites, @mentions and task assignments are emailed to the team. Send them **through Google Workspace by default**: no Postmark account and no DNS records are needed. Do not offer Postmark for this unless Google cannot be used:

- **Microsoft 365** instead of Google Workspace: use the Microsoft 365 tab of Settings > Mailboxes, which lists its own steps, then continue from step 4.
- **Neither** (personal `@gmail.com` accounts cannot do this): set up Postmark first (its section is in phase 13), then choose Postmark under "Send through" in step 4.

Steps 1 and 2 need a Google Workspace **super admin**. Tell them what they are allowing before they start: this access lets the CRM's service account send email as anyone in their Workspace, so its key must be kept as safe as a password.

1. **Make a service account.** In the phase 4 Google Cloud project: IAM & Admin > Service Accounts > Create service account, named `crm-mail`, with no project roles. Keep it separate from the phase 8 backup one. Then Keys > Add key > Create new key > JSON. A file downloads. It is a secret: it never goes in this chat. If Google says key creation is disabled, the organisation has a policy against it: use Postmark (in phase 13) rather than loosening the policy.
2. **Connect it.** In the CRM, Settings > Mailboxes > Google Workspace:
   - Paste the whole contents of the JSON file under **Service account key** and save. The page then shows a **Client ID for Google Admin** and the **Scopes for Google Admin**, each with a copy button.
   - In Google Admin (`https://admin.google.com`): Security > API controls > Domain-wide delegation > Add new. Paste that client ID and those scopes, and authorise.
   - Back in the CRM, fill in **Sends for these domains** (their email domain) and save, then turn on **Sending**. This also lets people send email to contacts from their own Gmail in the CRM.
3. **Check connection**, on the same page. If it fails right after step 2, the change in Google Admin may not have taken effect yet: wait a while and try again before changing anything. An error saying an API is disabled or has not been used means step 2 of phase 4 was missed. Once it works, have them delete the key file from their Downloads folder.
4. **Choose the sender.** Settings > Notification emails: leave **Send through** on "Google or Microsoft (Mailboxes)". **Mailbox** is a real user in their Workspace; the admin's own address works. Leave **From address** empty to send from that mailbox, or use an address such as `noreply@` that is already set up as an alias under that user's Gmail settings (Accounts > Send mail as). Save, then turn on **Sending**. Turn on **Invite new users** if new people should get an invite by email.
5. **Check.** Click **Send test email** on that page and ask whether it arrived (and not in spam). Then `get_setup_status`: the notification emails item should be done. (`send_setup_test_email` tests Postmark, not this.)

Strict mode: the provider these emails go through must have a confirmed agreement in Settings > Security first.

### Phase 10: Calendars

Connects the whole team's calendars at once, through the service account from phase 9, so nobody has to connect their own. The CRM can then offer free times on booking pages, put booked meetings on calendars, and mark meetings with contacts on their records. Settings page: Settings > Meetings (`settings_url` of the `calendars` item).

Before they start, tell them what they are allowing: the CRM's service account can read and change calendar events for anyone in their Workspace.

1. **Allow the calendar scopes.** In the CRM, Settings > Meetings > Calendars for everyone > **Setup steps for Google Workspace**: copy the **Extra scopes for Google Admin**. In Google Admin (`https://admin.google.com`): Security > API controls > Domain-wide delegation, **edit** the client ID added in phase 9 and add these scopes next to the mail ones. Keep the mail scopes, or notification emails stop.
2. **Turn it on.** Back in Settings > Meetings, under Calendars for everyone, turn on **Google Workspace**. The CRM tries it with Google first: if it stays off, the message under the switch says what is missing (the scopes from step 1, or the Calendar API from phase 4). A change in Google Admin can take a while to work, so try again later before changing anything. Everyone who signs in with an address in the domain gets their calendar connected within a minute.
3. **Mark meetings.** On the same page, turn on **Marking**, so meetings with contacts show on those contacts and their companies. Meetings among colleagues only are never marked.
4. **Check.** The Connected calendars table at the bottom of that page should list each person's calendar as **Working** after a few minutes. "Needs permission" means the scopes in step 1 are missing or have not taken effect yet: wait a while before changing anything. Then `get_setup_status`: the calendars item should be done.

Other cases:

- **Microsoft 365:** the same page, with the Microsoft 365 switch and its own setup steps.
- **Neither** (personal Google accounts): each person connects their own calendar in Settings > Calendars, once the sign-in app has the calendar scopes from [Optional features](docs/self-hosting.md#optional-features).

Strict mode: the provider must have a confirmed agreement in Settings > Security first.

### Phase 11: Address autocomplete

Street address boxes can suggest addresses as people type, from Google Maps. Usage is billed by Google to their Cloud account; send them to Google Maps Platform pricing for figures.

1. In the phase 4 Google Cloud project, with billing set up: APIs & Services > Credentials > Create credentials > API key. Edit the key: under API restrictions, restrict it to **Places API (New)**. Do not restrict it by website: the CRM's server calls Google, not the browser.
2. They paste the key in Settings > Google Maps (the CRM checks it with Google before saving), pick the countries addresses come from, and save.
3. `get_setup_status` confirms it. Then have them open any contact, start typing a street address, and see suggestions.

Only if they route leads by zip code and want the territory map (Settings > Territories > Map); territories work without it:

4. Add **Geocoding API** to the API restrictions of the key from step 1.
5. Create a second API key for the browser: restrict it to Maps JavaScript API, and under Application restrictions choose Websites and add the CRM's address (`https://<their domain>/*`).
6. Google Maps Platform > Map Management > Create Map ID: type JavaScript, Vector. Then Map Styles: create a style, switch on the boundary layers **Postal code** and **Administrative area level 2**, and associate the style with the Map ID.
7. They paste the browser key and the Map ID under Territory map in Settings > Google Maps and save.

### Phase 12: Teach the CRM about the business

The CRM's knowledge base tells AI (you included, in future conversations) about the business: ideal customer, products, sales process, competitors and so on. `get_setup_status` lists the standard topics still missing. Interview them one topic at a time, in a relaxed way, and save each answer with `create_knowledge_article` after showing them what you will save. Skip any topic they would rather leave.

### Phase 13: Optional extras

Offer these as a short menu. Do only the ones they want; each `settings_url` is in `get_setup_status`.

- **Theme:** the company colours (`get_theme`, `update_theme`; show them before saving).
- **Card scanner:** works out of the box. An Anthropic API key in Settings > Card scanner reads cards better.
- **Email to contacts through Postmark:** campaigns, and one-to-one email from a company address. The steps are at the end of this phase.
- **Zoom links and meeting recordings:** Settings > Meetings, once calendars work.
- **Gmail or Outlook mailboxes** (send and log email from people's own inboxes): sending is already set up if phase 9 used Google or Microsoft. Logging email automatically needs one more permission, shown in Settings > Mailboxes.
- **Forms and booking on their website:** Settings > Embed domains.
- **Card payments:** Stripe, in [Optional features](docs/self-hosting.md#optional-features).
- **Logs and alerts** for a business that needs them: [Logs and alerts](docs/self-hosting.md#logs-and-alerts).
- **Health data:** the rest of [docs/hipaa.md](docs/hipaa.md), item by item.

#### Email to contacts through Postmark

Only needed for email campaigns and one-to-one email to contacts from a company address. Notification emails do not need it once phase 9 is done. This is the longest of the extras: there is DNS to add and Postmark reviews new accounts. Settings page: Settings > Postmark Email (`settings_url` of the `email` item).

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

### Finishing

Call `get_setup_status` one last time and give them a short summary: what is set up, anything left (and why it is fine to leave it), and these reminders:

- `.env`, `db.env` and the backup passphrase are in their password manager.
- **Updating** the CRM later: a Super Admin asks you (`restart_and_update_crm`, after a yes to a minute or so of downtime; then `get_update_status` until it is done), or uses Settings > ProfitPad. On the server, `cd /opt/profitpad-crm && sudo bash install.sh` does the same.
- **Weekly maintenance** does the routine by itself: on the night after Sunday, when nobody is using the CRM, it installs the server's own updates and ProfitPad's newest stable release, and restarts the server if needed. It is on by default (off in Strict mode). Check it with `get_update_status` (`weekly_maintenance`), and have them look at Settings > ProfitPad.
- **Updating the server by hand** is only needed when weekly maintenance is off, about once a month: `sudo apt-get update && sudo apt-get -y upgrade`, then `sudo reboot`, at a quiet time. Security updates install themselves in between, but some only take effect after a restart. The CRM starts again by itself.
- **Another admin** can be added in Settings > Users (give them an admin role).
- Their AI assistant is connected: they can ask it to add records, build views, set up automations, or check `get_setup_status` again any time.
