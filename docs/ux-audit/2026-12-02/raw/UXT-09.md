# UXT-09 Access and integrations admin

Tester: UXT-09. Date: 2026-12-02. Target: https://crm.profitpad.com. Viewport: 1440 by 900 (desktop), light theme. Look-only pass: nothing was saved, every form and dialog opened was cancelled.

Pages visited: Settings > Account (landing only), Users, Roles, Owner rotations (People, Log, Report, Settings tabs), Connections, Postmark Email, Notification emails, Mailboxes (both provider tabs), Meetings, Payments, Embed domains, Webhooks, Inbound webhooks, Card scanner, Address autocomplete, Security, API keys, Security log, Connected apps, Calendars.

Forms and dialogs opened, then cancelled: Create user (modal), row actions menu on a user, New rotation, New endpoint (Webhooks), New connection, New source (Inbound webhooks), New API key, Add shared mailbox (modal), sent notification email detail (modal), Security log event filter menu.

## 1. Scores

Metrics that applied to this brief: 1 Orientation, 3 Plain language, 4 Visual hierarchy, 5 Consistency, 7 Forgiveness. Extra columns where I had evidence: 6 Feedback, 9 Craft.

| Page or flow | 1 Orient. | 3 Plain lang. | 4 Hierarchy | 5 Consist. | 7 Forgive. | One-line reason |
|---|---|---|---|---|---|---|
| Settings shell (side nav, grouping) | 4 | 4 | 4 | 4 | n/a | Clear groups and active state; browser tab title never names the sub-page; admin-only tables sit under "Your account" |
| Users | 4 | 4 | 3 | 3 | 2 | Good intro and status pills; table scrolls sideways at 1440 and loses the name column; one-click role removal and "Send invite" sit in the table and menu |
| Create user modal | 4 | 3 | 4 | 3 | 3 | Button says "Add a user", title says "Create user"; does not say an invite email will go out |
| Roles | 4 | 3 | 3 | 4 | 3 | Thorough explanations and a sticky matrix header; 252 switches on a 3,915px page with Save only at the very bottom; "PHI" never explained |
| Owner rotations | 4 | 3 | 4 | 3 | 3 | Tidy status card and tabs kept in the URL; two different Pause buttons, a tab named Settings inside Settings, jargon-heavy intro |
| Connections | 4 | 3 | 4 | 3 | 4 | Clear safety advice ("never in a chat with an AI"); built-in services table clips its last column |
| Postmark Email | 4 | 3 | 4 | 3 | 2 | The setup checklist is excellent; the webhook address shows its password in plain text; "Send me a test", "Remove" and "New password" are one click with no danger styling |
| Notification emails | 4 | 2 | 3 | 3 | 3 | Intro paragraph reads like an Exchange admin manual; sent log is useful but needs sideways scrolling |
| Mailboxes | 3 | 2 | 3 | 2 | 3 | Very long, very technical, four separate Save buttons; provider tab is not kept in the URL |
| Meetings | 3 | 2 | 3 | 3 | n/a | Scope strings and permission names dominate the page; state per provider is clear |
| Payments | 4 | 3 | 4 | 4 | n/a | Short and calm; "Stripe is not set up on the server yet." gives no next step |
| Embed domains | 4 | 4 | 4 | 3 | n/a | Good plain explanation of consent; empty state has no button while others do |
| Webhooks | 4 | 3 | 4 | 3 | 4 | Helpful "How deliveries work" list; two "New endpoint" buttons on the empty page |
| Inbound webhooks | 4 | 3 | 4 | 3 | 3 | Four names for one thing; disabled Add gives no hint of what is missing |
| Card scanner | 4 | 4 | 4 | 4 | 3 | Cost per card stated, which is rare and good; "Remove" key is plain grey text |
| Address autocomplete | 4 | 3 | 4 | 4 | 3 | Dense intro; property API names shown under each picker are useful |
| Security | 3 | 2 | 2 | 3 | 2 | The most important state on the page ("nothing is backed up here") is a grey line near the bottom; env variable names and SQL in body copy |
| API keys | 4 | 3 | 4 | 3 | 4 | Clean; the four scope switches ("read", "write", "schema", "admin") have no label or explanation |
| Security log | 4 | 2 | 3 | 3 | n/a | Raw JSON and dotted event codes; table is 2,359px wide in a 1,062px box; no search or date range |
| Connected apps | 4 | 4 | 4 | 3 | 2 | Clear consequences in the copy; "Disconnect" and "Block" are quiet grey text; same row shown twice |
| Calendars | 4 | 4 | 4 | 4 | n/a | Simple and readable; the best small page in the set |

Additional metrics, whole area:

| Metric | Score | Reason |
|---|---|---|
| 6 Feedback | 4 | In-app navigation between settings pages settles in 13 to 20 ms; disabled create buttons usually come with a hint line ("Needs a name and a URL.") |
| 9 Craft | 4 | Calm type, even spacing, consistent pills and key cards; let down by clipped tables and floating status pills |
| 11 Accessibility | 3 | Body and muted text pass comfortably; disabled button text measures 3.53; Tab left the Add shared mailbox modal |

## 2. Measurements

Navigation and speed
- First load (Settings > Mailboxes, warm cache): `responseStart` 10 ms, `domContentLoadedEventEnd` 22 ms, `loadEventEnd` 23 ms, `transferSize` 300 bytes.
- In-app navigation, click on a side-nav item to the new page heading being present: Users 14 ms, Roles 13 ms, Security 16 ms, Security log 20 ms.

Clicks versus shortest path (from any settings page)
- Open the create form for a user, rotation, connection, webhook endpoint, inbound source, API key: 2 clicks each (nav item, then the top-right button). Shortest possible: 2.
- See who holds a role: 2 clicks (Roles, then the role). Shortest: 2.
- Find out whether backups are running: 1 click (Security) plus scrolling roughly 2,000px on a 2,847px page. No shortcut exists.
- Read the Details of a role change in the Security log: 1 click plus a sideways scroll of the table.

Console and network
- Console errors: 28 of "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set." They were tagged as coming from an earlier page load in the session. I did not isolate which page produced them (Postmark Email with its two footer previews is my guess, unverified).
- Failed network requests (4xx or 5xx): none in the last 60 requests inspected (Inbound webhooks, Mailboxes, Notification emails loads). The buffer had dropped older requests, so earlier pages are not covered.

Horizontal overflow at 1440px
- Page-level overflow (`documentElement.scrollWidth > clientWidth`): false on all 20 pages.
- Tables that scroll sideways inside their own box (content width / box width): Users 1395 / 1062 (measured twice); Connections built-in services 1091 / 1062; Security log 2359 / 1062; Postmark Email footer code editors 968 / 767 and 1207 / 767.

Contrast (computed from on-page colors)
- Body text rgb(11, 18, 32) on white: 18.72
- Muted and description text rgb(71, 84, 103) on white: 7.69; on the side nav background rgb(238, 241, 245): 6.79
- Placeholder text rgb(117, 117, 117) on white: 4.61
- Disabled button text ("Save domains", body color at 0.5 opacity on white): 3.53, below 4.5

House rules, mechanical checks on the pages above
- Rule 1: every checkbox found outside tables measured 28 by 16px (switch shape). Roles: 252 switches, all 252 have an accessible name (for example "Users: Edit own records").
- Rule 2: native `select` count was 0 on every page and in every form opened.
- Rule 3: no browser `confirm` or `alert` seen (I did not trigger any destructive action).
- Rule 5: every Save-type button seen was disabled on a pristine page: "Save role", "Save", "Save sender", "Save domains", "Save app", "Save payment settings", plus "Discard".
- Rule 6: menu paths are written with " > " everywhere I saw them ("Settings > Mailboxes", "Settings > API keys", "Settings > Postmark Email").
- Rule 8: the Security log event filter does not reach the URL (see finding).
- Rule 10: Create user inputs carry `autocomplete="off"`.

Keyboard
- In the Add shared mailbox modal, 7 presses of Tab moved focus to a link outside the dialog. The dialog has an accessible name but no `aria-modal` attribute. Escape closed every modal and menu I tried.

Sizes
- Roles page height 3,915px; Postmark Email 3,490px; Security 2,847px.
- The viewport emulation was dropped once mid-run, so three pages (Notification emails, Mailboxes, Meetings) were first seen at the pane's narrow width, then re-checked at 1440 (Notification emails and Mailboxes) or judged from page text only (Meetings).

## 3. Findings

### Postmark webhook address shows its password in plain text
- Where: https://crm.profitpad.com/settings/email
- Steps: 1. Open Settings > Postmark Email. 2. Scroll to the bottom section "Webhooks".
- Saw: The "Events webhook" box shows the full address in the form `https://postmark:<password>@crm.profitpad.com/v1/postmark/webhook` with the password readable, next to "Copy". The text above it says "It includes a password, so treat it as a secret." Every other secret in this area is masked ("Token saved ••••••••56fc", "Key saved ••••••••HAAA", "It is never shown again, only its last four characters.").
- Expected: A secret is masked by default, with Copy working without revealing it and an explicit Reveal control, the same as the key cards elsewhere. Screen shares and screenshots of this page should not leak a credential.
- Metric: 7 Forgiveness (also 5 Consistency)
- Severity: major
- Fix: Mask the password part (`https://postmark:••••••••@crm...`), keep Copy copying the full value, add a Reveal eye button. Reuse the "Key saved" card pattern.
- Effort: S
- Confidence: saw it myself twice

### "No backups" is a quiet grey line near the bottom of Security
- Where: https://crm.profitpad.com/settings/security
- Steps: 1. Open Settings > Security. 2. Scroll down past Strict mode, Outside services, Allowed domains, Apps and tracking, Sign-in and Reporting login to "Backups".
- Saw: A plain bordered box in normal text: "No backups reported. The server admin sets them up with PCRM_BACKUP_TARGET in the install settings (.env). Until then nothing is backed up here." No warning color, no icon, nothing at the top of the page. Likewise "Strict mode" Status is a neutral grey "Off" pill.
- Expected: The single most dangerous state an admin can be in (no backups at all) is impossible to miss: a warning banner at the top of Security, or a health summary, with a link to instructions.
- Metric: 4 Visual hierarchy
- Severity: major
- Fix: Add a status summary strip at the top of Security (Backups, Strict mode, Agreements, Sign-in policy) with green, amber and red pills, and style the Backups box as a warning while nothing is reported. Move the env variable name behind a "How to set this up" link.
- Effort: M
- Confidence: saw it myself once

### Users table scrolls sideways at 1440px and loses the name column
- Where: https://crm.profitpad.com/settings/users
- Steps: 1. Open Settings > Users at 1440px wide. 2. Look at the right edge of the table. 3. Scroll the table right to reach the three-dot menu.
- Saw: The table is 1,395px wide inside a 1,062px box. The Roles column and the row menu are cut off on load. The cause appears to be the Automations row, whose Roles cell holds one unwrapped sentence: "No roles: each automation acts only with its own scopes. It cannot sign in or be changed." After scrolling right, the Name column is gone (it is not pinned), so the row menu is used without seeing whose row it is.
- Expected: The user list fits a 1440px desktop with no sideways scroll, and the name stays visible whenever the row actions are.
- Metric: 4 Visual hierarchy
- Severity: major
- Fix: Let the Automations note wrap or move it to a tooltip or a sub-line under the name; pin the Name column and the actions column; let the Roles chips wrap.
- Effort: S
- Confidence: saw it myself twice

### Risky one-click actions look like ordinary ones
- Where: https://crm.profitpad.com/settings/users, /settings/email, /settings/connected-apps, /settings/security, /settings/card-scanner, /settings/address-autocomplete, /settings/mailboxes, /settings/owner-rotations
- Steps: 1. Open each page. 2. Look at the controls listed below.
- Saw: Only "Deactivate" (user row menu) is red. These are drawn as neutral buttons, plain grey text or tiny icons: the "x" on each role chip (accessible name "Remove Super Admin"), "Send invite" and "Sign in as Chris MS" in the same menu directly above "Deactivate", "Remove" beside "Replace" on every saved key, "New password" (Postmark webhooks), "Send me a test" and "Send test", "Disconnect" and "Block" (Connected apps), "Mark all as PHI" (acts on 26 files), "Confirm agreement" (seven of them), "Delete role" (offered even on Super Admin), "Pause" and the bin icons on rotation members. Because my brief is look-only I did not click any of them, so I cannot say which ones confirm first.
- Expected: Destructive or outward-facing actions are visually distinct (red text or a danger variant), sit apart from safe neighbours, and state their consequence on the control or in a confirmation ("Remove key, the scanner falls back to Tesseract").
- Metric: 7 Forgiveness
- Severity: major
- Fix: Introduce one danger style and apply it to remove, revoke, block, disconnect, delete and regenerate. Separate "Send invite" from "Deactivate" with a divider and give email-sending actions a mail icon. Make role chips removable only from the row menu or with an undo toast. Verify every one of these has the app's confirm modal.
- Effort: M
- Confidence: saw it myself once (styling); inferred (whether each confirms)

### Four different create patterns and five different verbs in one settings area
- Where: /settings/users, /settings/owner-rotations, /settings/webhooks, /settings/api-keys, /settings/connections, /settings/inbound-webhooks, /settings/mailboxes
- Steps: 1. On each page press the top-right create button. 2. Compare what opens.
- Saw: (a) Users: a centered modal, button "Add a user", title "Create user", action "Create". (b) Owner rotations, Webhooks, API keys: an inline card with a grey footer, hint on the left, "Cancel" then primary on the right ("Create", "Add endpoint", "Create key"). (c) Connections, Inbound webhooks: a full-width settings-row form with primary first on the left, "Add" then "Cancel", and no card. (d) Mailboxes: a modal whose action is "Save". Opener and title disagree in several: "Add a user" / "Create user", "New endpoint" / "Add endpoint", "Add source" / "New source", "Add connection" / "New connection".
- Expected: One create pattern across settings, one button order, and the same words on the opener, the title and the confirm button.
- Metric: 5 Consistency
- Severity: major
- Fix: Pick the inline card (b) or the modal for every create in settings. Standardize on "New <thing>" for the opener and title and "Create <thing>" for the action, with Cancel left of the primary, right-aligned.
- Effort: M
- Confidence: saw it myself twice

### Saving works three different ways, sometimes on the same page
- Where: /settings/mailboxes, /settings/roles, /settings/email, /settings/security, /settings/owner-rotations, /settings/notification-emails
- Steps: 1. Open each page. 2. Count the Save buttons and the switches that have none.
- Saw: Mailboxes has four section saves on one provider tab ("Save domains", "Save", "Save app" on the Microsoft tab, plus "Save" in the modal) alongside switches ("Sending", "Logging") with no Save near them. Roles, Postmark Email, Security, Card scanner and Address autocomplete have one page-level "Discard" and "Save" pair, yet Security also contains switches ("Connected AI apps (MCP)", "Campaign open and click tracking") and row buttons ("Confirm agreement", "Add domain") in the same page. Owner rotations People tab has no Save at all, while its Settings tab has a "Save" under the first two fields only. Notification emails has "Save sender" for some fields and bare switches for others. Nothing on screen says which controls apply at once.
- Expected: An admin can tell before touching a control whether it takes effect immediately or waits for Save.
- Metric: 5 Consistency
- Severity: major
- Fix: Choose one rule, for example "switches and list actions apply at once and show a Saved tick; text fields and pickers wait for the page Save bar", and say so in a short line near the Save bar. Collapse section saves into one sticky bar per page.
- Effort: L
- Confidence: saw it myself once (the layout); inferred (which switches apply at once, not tested)

### Save bar is not sticky on very long settings pages
- Where: https://crm.profitpad.com/settings/roles (also /settings/email, /settings/security)
- Steps: 1. Open Settings > Roles and pick "Standard". 2. Scroll through Details, Permissions, Members and the Object access matrix.
- Saw: The page is 3,915px tall. "Discard" and "Save role" sit in the normal flow under the content (computed position static), so they are off screen while editing the 35-row matrix. Postmark Email (3,490px) and Security (2,847px) place "Discard" and "Save" only at the very bottom too.
- Expected: After a change, the Save bar stays in view with a "You have unsaved changes" note.
- Metric: 6 Feedback
- Severity: minor
- Fix: Make the Save bar sticky at the bottom of the content column on every page-level form, and show an unsaved-changes count.
- Effort: S
- Confidence: saw it myself once

### Security log is written for developers
- Where: https://crm.profitpad.com/settings/security-log
- Steps: 1. Open Settings > Security log. 2. Read the Event and Details columns. 3. Open the "All events" menu.
- Saw: Events mix friendly names ("Signed in", "Settings changed", "Role given") with codes ("automation.state_changed", "automation.published", "notification_email.settings_c…"). Details are raw: `{"email":"chris.becher@profitpad.com","provider":"google"}`, `setting theme_dark`, `role 3 {"edit":false,"read":true,"create":false,…}`. The table is 2,359px wide in a 1,062px box, so Details is mostly off screen. Two columns are titled "By" and "User" with no explanation of the difference. Dates read "12/2/2026, 1:28:11 AM" while Notification emails and Account use "Dec 2, 2026, 1:41 AM". There is no search, no date range, no person filter and no export; only an event-type menu and "Load more". The menu has no entry for the automation events that appear in the list.
- Expected: Each entry is a sentence a non-developer can read ("Chris Becher turned automation Example qualified deal task on"), names instead of ids ("role 3"), a details drawer for the raw data, and filters by person and date.
- Metric: 3 Plain language
- Severity: major
- Fix: Give every event code a human label and a one-line summary built from the JSON; resolve role, user and automation ids to linked names; rename the columns "Done by" and "Affected user"; move raw JSON into a row detail panel; add person and date filters and CSV export; use one date format app-wide.
- Effort: M
- Confidence: saw it myself twice

### Security log filter is not kept in the URL
- Where: https://crm.profitpad.com/settings/security-log
- Steps: 1. Open Settings > Security log. 2. Open "All events" and choose "Roles". 3. Look at the address bar.
- Saw: The list filtered to role events, and the URL stayed `https://crm.profitpad.com/settings/security-log`. A reload or a shared link would lose the filter. The same is true of the Active / Deactivated switch on Users and the Google Workspace / Microsoft 365 tabs on Mailboxes, while Owner rotations does keep its tab (`?tab=settings`).
- Expected: House rule 8: table filters live in the URL.
- Metric: 5 Consistency (house rule 8)
- Severity: minor
- Fix: Write the event filter, the Users status tab and the Mailboxes provider tab to the query string, the way Owner rotations does.
- Effort: S
- Confidence: saw it myself once

### Integration pages read like install notes
- Where: /settings/notification-emails, /settings/mailboxes, /settings/meetings, /settings/security, /settings/owner-rotations
- Steps: 1. Open each page. 2. Read the first paragraph under each heading.
- Saw: Notification emails > System sender: "On Microsoft, add it as an email alias of the user and turn on Send from aliases in Mailboxes (Exchange must allow SendFromAliasesEnabled)." Security: "To turn it on, the server admin adds PCRM_STRICT_MODE=1 to the install settings (.env) and restarts the CRM." and "The server admin turns it on with ALTER ROLE reporting_reader LOGIN PASSWORD." Meetings: "Microsoft Graph, Application type, with admin consent." Owner rotations: "n8n, the API and AI (Claude, ChatGPT, Gemini, etc.) use one for records from anywhere else." "PHI" appears on Roles and Security ("Open any PHI file", "Mark all as PHI") and is never spelled out. Security > Outside services says "Confirm an agreement only when your organization has signed one with that company." without ever naming what kind of agreement.
- Expected: The first sentence says what the setting does for the business in plain words; provider-specific steps sit behind a "Setup steps" disclosure or a numbered checklist like the one on Postmark Email.
- Metric: 3 Plain language
- Severity: major
- Fix: Lead each section with one plain sentence and a status. Move scopes, env variables and SQL into collapsible "Setup steps" blocks. Spell out "protected health information (PHI)" on first use per page and name the agreement (for example "data processing or business associate agreement").
- Effort: M
- Confidence: saw it myself once

### Create user does not say an invite email will be sent
- Where: https://crm.profitpad.com/settings/users
- Steps: 1. Open Settings > Users. 2. Press "Add a user". 3. Read the modal.
- Saw: Fields "First name *", "Last name *", "Email *", "Phone", "Role *" and the footer "Needs a first name, a last name, an email and a role." Nothing mentions email. Separately, Settings > Notification emails says "Invite new users: Emails each new user an invite to sign in when their user is created with an email address." and that switch is On. The Email field also carries contact-style extras that make little sense for a sign-in address: a "No label" picker, a Primary star, a bin, and "Add email".
- Expected: The modal says what will happen on Create ("They will get an invite email at this address") and the sign-in email is one plain field.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Add a line under Email reflecting the current invite setting, with a "Send invite now" switch. Use a single email input for the sign-in address.
- Effort: S
- Confidence: saw it myself once (modal), inferred (that the invite is sent, from the settings text)

### API key scopes have no label or explanation
- Where: https://crm.profitpad.com/settings/api-keys
- Steps: 1. Open Settings > API keys. 2. Press "New key".
- Saw: Under Name, User and Expires after there is a bare row of four switches labelled "read", "write", "schema", "admin" in lowercase, with no group label and no description. The page intro mentions only "the admin scope".
- Expected: A "Scopes" label and one line per scope saying what it allows, with admin visibly marked as the powerful one.
- Metric: 3 Plain language
- Severity: minor
- Fix: Add a "What this key can do" group with "Read records", "Create and change records", "Change objects and properties", "Admin settings", each with a short description; show admin with a warning tint.
- Effort: S
- Confidence: saw it myself once

### Admin-wide controls live under "Your account"
- Where: https://crm.profitpad.com/settings/connected-apps
- Steps: 1. Open Settings and look at the side nav group "Your account". 2. Open "Connected apps".
- Saw: The page sits in the personal group, yet contains "Everyone's connections" (with "Disconnect" on other people's rows) and "Apps" with "Block", described as "Blocking an app stops it for everyone". With one connection the same row appears twice, once under "Your connections" and again under "Everyone's connections". The master switch for this feature is on a different page, Security > "Connected AI apps (MCP)".
- Expected: Personal connections stay under Your account; the organization-wide list, Block and the master switch live together under Integrations or Security.
- Metric: 1 Orientation
- Severity: minor
- Fix: Split into "Your account > Connected apps" (mine only) and "Security > Connected apps" (everyone, Block, on/off). Hide your own row from the "everyone" list or mark it "You".
- Effort: M
- Confidence: saw it myself once

### Browser tab title never names the settings page
- Where: every /settings/... page
- Steps: 1. Open Settings > Users, then Roles, then Security log. 2. Read the browser tab title each time.
- Saw: The title is always "Settings · ProfitPad CRM" (and briefly "ProfitPad CRM" while loading).
- Expected: "Users · Settings · ProfitPad CRM", so several open settings tabs and browser history are tellable apart.
- Metric: 1 Orientation
- Severity: minor
- Fix: Put the page heading first in the document title.
- Effort: S
- Confidence: saw it myself twice

### Admin role is named three ways
- Where: /settings (Account), /settings/users, /settings/roles, /settings/api-keys
- Steps: 1. Open Account and read "Access". 2. Open Users and read the Roles column. 3. Open API keys.
- Saw: Account shows an "Admin" badge with "Admins can change every setting here." Users and Roles call the same role "Super Admin". API keys says "only users with an admin role can hold the admin scope". Security says "Only Super Admins can change it." and "7 days for admins".
- Expected: One term per thing.
- Metric: 3 Plain language
- Severity: minor
- Fix: Use "Super Admin" wherever the role is meant, and reserve "admin" for nothing, or define it once.
- Effort: S
- Confidence: saw it myself once

### Three labels for sending a test email, two names for one page
- Where: /settings/email, /settings/notification-emails, /settings/mailboxes, /settings/connections
- Steps: 1. Compare the test buttons on the three email pages. 2. Compare the nav label with the Connections table.
- Saw: "Send me a test" (Postmark Email, top right), "Send test" under the heading "Send a test" (Notification emails), "Test" under the heading "Test" (Mailboxes, which says "Nothing is sent."). The nav item and heading are "Postmark Email" while the built-in services table calls the service "Postmark". Owner rotations says "AI (Claude, ChatGPT, Gemini, etc.)" in the intro and "or Claude" in the Log empty state.
- Expected: The same action has the same label; a button that sends real email says so, and one that sends nothing has a different verb.
- Metric: 5 Consistency
- Severity: polish
- Fix: "Send test email to me" for the two that send, "Check connection" for the Mailboxes one.
- Effort: S
- Confidence: saw it myself once

### "Connect a Outlook calendar for them"
- Where: https://crm.profitpad.com/settings/users
- Steps: 1. Open Settings > Users. 2. Open the three-dot menu on a user without a calendar (for example Chris MS).
- Saw: Menu items "Connect a Google Calendar for them" and "Connect a Outlook calendar for them".
- Expected: "Connect an Outlook calendar for them", and matching capitalization ("Google Calendar" versus "Outlook calendar").
- Metric: 3 Plain language
- Severity: polish
- Fix: Correct the article; consider "Connect Google Calendar" and "Connect Outlook Calendar", matching the buttons on Calendars ("Connect Google Calendar", "Connect Microsoft Outlook").
- Effort: S
- Confidence: saw it myself once

### Connections table clips its last column
- Where: https://crm.profitpad.com/settings/connections
- Steps: 1. Open Settings > Connections at 1440px. 2. Read the "Managed in" column of Built-in services.
- Saw: The table is 1,091px wide in a 1,062px box; the last link reads "Settings > Address autocomple" and is cut by the box edge.
- Expected: A four-row table fits its container.
- Metric: 9 Craft
- Severity: minor
- Fix: Let the "Used for" and "Managed in" cells wrap, or drop "Settings > " from the link text.
- Effort: S
- Confidence: saw it myself once

### Empty states are inconsistent about offering the action
- Where: /settings/webhooks, /settings/api-keys, /settings/connections, /settings/inbound-webhooks, /settings/embed-domains
- Steps: 1. Open each page with no items.
- Saw: Webhooks and API keys repeat the create button inside the empty state ("New endpoint", "New key"), so the page shows the same button twice. Connections ("No connections yet"), Inbound webhooks ("No inbound webhooks yet") and Embed domains ("No websites yet") have no button in the empty state. Users > Deactivated says "No deactivated users" then "Nothing matches this filter.", which reads like an error for a normal state.
- Expected: One rule: an empty state always carries the primary action (and the header button can hide while it does), with a friendly line.
- Metric: 5 Consistency
- Severity: polish
- Fix: Put the create button in every empty state; replace "Nothing matches this filter." with "Users you deactivate will appear here."
- Effort: S
- Confidence: saw it myself once

### Inbound webhooks has four names and a silent disabled button
- Where: https://crm.profitpad.com/settings/inbound-webhooks
- Steps: 1. Open Settings > Inbound webhooks. 2. Press "Add source".
- Saw: Nav and heading "Inbound webhooks", button "Add source", form title "New source", empty state "No inbound webhooks yet". The form's "Add" is disabled with no hint, whereas Webhooks shows "Needs a name and a URL.", API keys "Needs a name." and Create user "Needs a first name, a last name, an email and a role." The Key field help reads "Lowercase letters, digits, - and _; triggers name it."
- Expected: One noun, and the same "Needs ..." hint as the sibling forms.
- Metric: 3 Plain language
- Severity: minor
- Fix: Call the thing an "inbound webhook" throughout; add "Needs a name and a key."; rewrite the help as "Automations refer to this webhook by its key."
- Effort: S
- Confidence: saw it myself once

### Status pill floats at the far right of the intro paragraph
- Where: /settings/mailboxes, /settings/notification-emails
- Steps: 1. Open Settings > Mailboxes. 2. Look at the right edge of the "Google Workspace (Gmail)" section intro.
- Saw: The "Working" pill (and "Off" on the Microsoft tab, "On" on Notification emails > System sender) sits alone at the far right, aligned with the last line of a five-line paragraph, more than 250px from the heading it describes.
- Expected: Status sits next to the section heading, as on Owner rotations ("Sales" then "Running") and Calendars.
- Metric: 4 Visual hierarchy
- Severity: polish
- Fix: Place the pill inline after the heading.
- Effort: S
- Confidence: saw it myself twice

### Tab key leaves the Add shared mailbox modal
- Where: https://crm.profitpad.com/settings/mailboxes
- Steps: 1. Open Settings > Mailboxes. 2. Press "Add shared mailbox". 3. Press Tab seven times.
- Saw: Focus landed on a link outside the dialog while the dialog was still open. The dialog element has no `aria-modal`.
- Expected: Focus cycles inside an open modal.
- Metric: 11 Accessibility
- Severity: minor
- Fix: Trap focus in the shared modal component and set `aria-modal="true"`.
- Effort: S
- Confidence: saw it myself once

### "Stripe is not set up on the server yet." is a dead end
- Where: https://crm.profitpad.com/settings/payments
- Steps: 1. Open Settings > Payments.
- Saw: Under Stripe, a grey box with only "Stripe is not set up on the server yet." Connections repeats it as "Not set up on the server". No link, no who-to-ask, no steps.
- Expected: The message says who does what next.
- Metric: 3 Plain language
- Severity: minor
- Fix: "Online payments are off. Whoever runs your server needs to add Stripe keys to the install settings. Setup guide", with a link.
- Effort: S
- Confidence: saw it myself once

### Odd example copy on Card scanner
- Where: https://crm.profitpad.com/settings/card-scanner
- Steps: 1. Open Settings > Card scanner. 2. Read "Extra fields".
- Saw: "Contact properties the scanner reads off a card too, after its own fields: a military branch, a command or unit, a rank."
- Expected: Examples that fit any business, or examples drawn from this workspace's own properties.
- Metric: 3 Plain language
- Severity: polish
- Fix: "for example a department, a license number or a second phone".
- Effort: S
- Confidence: saw it myself once

## 4. Already great

- The setup checklist on Postmark Email ("Setup 5 of 6 done", each line a status sentence, "Recommended" tags, "Still to do: add it to the transactional stream."). This is the best single element in the area and should be the template for Mailboxes, Meetings and Security.
- Saved-key cards: "Key saved ••••••••HAAA", "Stored encrypted. It is never shown again, only its last four characters.", with Replace and Remove. Clear, consistent across four pages.
- Honest cost and consequence notes: "about US$0.0007 per card", the "Why this is off" box on Postmark replies, "Blocking an app stops it for everyone: its tokens stop working and nobody can connect it.", "Turning it off stops every connected app right away."
- Every Save and Discard button was disabled until a change (house rule 5 held on every page), and disabled create buttons mostly explain themselves ("Needs a name and a URL.").
- No native selects and no un-switched checkboxes anywhere in this area; the 252 role switches all have accessible names.
- Roles: the Object access matrix keeps its header pinned while scrolling, and the Own versus All explanation above it is short and correct.
- Owner rotations: the status card ("Running", "Next up: Chris Personal", "Assigned in the last day: 0") and the tabs kept in the URL.
- Users: Status and Connected pills ("No email", "No calendar") make each person's state readable at a glance; the "You" and "Automation" tags are a nice touch.
- Notification emails sent log, including the honest skip reason "reserved example or test domain, which cannot receive mail".
- Speed: settings pages swap in 13 to 20 ms.
- Side nav grouping (Your account, Workspace, People and access, Integrations, Security) matched my first guess for every page in the brief.

## 5. Big ideas

1. A "Workspace health" page at the top of Settings: one row per system (sign-in, backups, Strict mode, Postmark, mailboxes, calendars, payments, scanner, autocomplete, webhooks) with a green, amber or red pill and a link. Today an admin must open eleven pages and scroll to learn that backups are off and Stripe is missing.
2. Make the Postmark checklist the standard header of every integration page, and fold provider-specific instructions (scopes, tenant ids, env variables) into numbered "Setup steps" that collapse once the status is Working.
3. One settings form contract: a sticky Save bar with unsaved-changes count, a visible rule for what applies instantly, one create pattern, one danger style, and status pills next to headings.
4. A readable audit trail: sentence-style entries with linked names, filters by person and date in the URL, a detail drawer for raw data, and export.
5. A role preview: "View as this role" or a plain-language summary at the top of each role ("Can read everything, cannot delete, cannot see Payments, no settings access") so an admin does not have to read 252 switches to know what a role does.

## 6. Not covered

- Any action that changes state: saving, toggling switches, removing role chips, "Remove" or "Replace" on keys, "New password", "Pause", "Archive rotation", "Mark all as PHI", "Confirm agreement", "Disconnect", "Block", "Deactivate", "Send invite", "Sign in as", "Send me a test", "Send test", "Send again", "Test". Because of that I could not check whether these confirm first, what their confirmations say, or what success feedback looks like.
- Validation messages inside the create forms (nothing was typed).
- "Connect Google Calendar" and "Connect Microsoft Outlook" (they start an outside sign-in).
- The "Archived (2)" rotations list, "View poll log", per-mailbox "Log", "Add field" (Card scanner), "Add address group", "Add sharing rule", "New role", "New type" and "Add a person" forms were seen as buttons only.
- The "View table" link on Users (/objects/users) and individual user record pages.
- Dark mode, phone and tablet layouts (other testers' briefs). I did see the narrow layout by accident on three pages: the settings nav becomes a horizontally scrolling strip; I did not judge it.
- Meetings was read at narrow width and from page text only, not re-screenshotted at 1440.
- Console errors were not traced to a specific page, and network requests from the first half of the run had left the buffer.
- Whether house rule 10 (no autofill) holds in practice; I only read the `autocomplete` attributes in the Create user modal.

## 7. Cleanup

Nothing was created, changed or deleted. Every form and dialog was cancelled or closed with Escape. The only state touched was view-only (list filter on the Security log, tab switches). My browser tab was reset to the default viewport and closed.
