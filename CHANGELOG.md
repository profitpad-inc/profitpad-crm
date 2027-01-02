# Changelog

What changed in each release, newest first, in plain words. The full list of features is in `FEATURES.md`; the detailed working log is in `docs/history.md`.

Releases up to v0.3.49 were filled in on 2026-12-23 from the git history and the working log.

## Unreleased

- Super Admins get an email when someone becomes a Super Admin, when sign-ins keep being refused for one email or IP address (10 in 15 minutes), and when one person exports more than 300,000 records within a day. Needs Settings > Notification emails
- Super Admins also get an email when audit logging stops: entries of the security log or the record view log that could not be saved, or change history turned off in the database
- You get an email when your account signs in from a new device. Each device you already use counts as new once, except the first one you sign in from after this update
- Exports hold up to 1,000,000 records instead of 10,000, with no size limit for CSV
- **Breaking:** exports through the API with format xlsx give an Excel file instead of JSON rows

## v0.4.10 (2027-01-02)

- New installs run on Postgres 18. Installs that are there already stay on their version until someone moves them

## v0.4.9 (2027-01-02)

- Installs can move to Postgres 18 with one command on the server (`sudo PCRM_POSTGRES=18 bash install.sh`). The CRM is offline while the data is copied and compared, and goes on with the old version when anything fails. Nothing moves by itself
- Records no longer have Calls and Forms tabs: choose the type on the Activity tab instead. With Calls chosen, a second filter picks calls only or meetings only, and logging a call opens on the Activity tab
- Testing a contact import no longer keeps the contacts it has checked locked until the test ends, so others can go on editing them
- When the CRM signs you out after a while, coming back signs you in with the same Google or Microsoft account by itself, without the login page or picking an account. After you choose Sign out yourself, it still asks
- WhatsApp: message contacts on WhatsApp from the same tab as texts, with pictures, voice notes and PDFs, through your Twilio account and a new number (Settings > Text messages). Off until you set it up
- WhatsApp looks after your number's standing with Meta: the first message needs a contact who agreed or wrote first, forms say so under the phone number, templates pause when Meta limits the number, and automations cannot send there
- Booking pages can offer visitors their reminders on WhatsApp instead of by text, once you have an approved template
- On an iPhone, Signal's captcha page opens in Chrome while you register a number, because Safari does not let you copy its link
- The app the CRM uses for Signal keeps itself up to date, without a CRM update or downtime, because Signal stops accepting old versions. Super Admins get an email if Signal ever refuses a message for that
- Signal: message contacts on Signal by hand, through an unofficial app on your own server. Off until you set it up
- The SMS tab is now called Texts
- Texts tab: how a message is sent and the number it goes to are on one slim line over the message box, which leaves more room for the conversation
- Texts tab: a message opened from a link has a soft highlight behind it, instead of an outline that broke at the bubble's tail
- Signal: register a number from Settings > Text messages without a phone (the code is found by itself when it is texted to your CRM's number), and disconnecting an account now deletes its keys from the server
- Adding a Signal ID to a contact brings in the Signal messages with that ID that had no contact
- Contacts have a Preferred message channel and an opt-out for each channel. The message box starts on the channel they wrote on last
- Automations that start from an incoming text message also start for WhatsApp and Signal messages, once those are on. Filter on Channel to keep one to SMS
- Settings > ProfitPad is rewritten: why we built the CRM, why it is free, the ways to run it, and the people behind it

## v0.4.8 (2026-12-31)

- On phones, an opened email fills the screen without the bottom bar, like the SMS tab. The back button returns to the list and the bar. Emails and texts inside custom views do the same while they take up a good part of the screen
- Fixed: some plain emails opened on a white background in dark mode. They now use the CRM's own colors and font. Designed emails, such as campaigns, keep their white background
- Pages your AI builds in the CRM open sooner, and take about half the time to build. Reports filtered by date are faster in the views you already have too

## v0.4.7 (2026-12-29)

- Fixed: since v0.4.6 some reports in custom views took several times longer, such as calls and emails per salesperson over a year. Reports that filter by dropdown values or follow associations are faster too, and AI apps are told what makes a query slow
- Call transcripts no longer slow down for ten seconds each time somebody opens a dashboard, and use at most two processor cores

## v0.4.6 (2026-12-28)

- Prospecting opens sooner in CRMs with a lot of contacts: the leads show as soon as they are there, and the counts on the stage tabs follow
- The first custom view you open after an update opens sooner: what it runs in is downloaded ahead of time
- Fixed: newer versions of Claude and other AI apps were not told who you are when they connect, so they had to guess who "me" is
- Pages and automations built with AI: better instructions for contact searches (the best match first, and always the same list), long lists, reminders that repeat, links in tasks, and contact forms that are also used for booking
- Reports in custom views over a lot of records are faster: records per week or month, and totals that look up the company or the calls of every deal. AI apps are told how to write those
- Fixed: an automation's runs did not list every permission they used, such as reading the company of a deal, so a needed permission could look unused
- Fixed: some opened emails had a small scrollbar inside the message. The whole message now shows, also after the window changes width

## v0.4.5 (2026-12-28)

- Menus near the bottom of the screen, such as the survey menu in the text message box, open upward instead of running off the screen. Long menus scroll
- Call transcripts are ready sooner: they use more of the server when nobody else needs it (at least a quarter of the processor, up to three quarters), and calls you have open go first, then the newest
- Prospecting: Leads qualified and New customers load faster for All owners too, in CRMs with a lot of contacts
- Call transcripts: the speech model downloads again. Its publisher replaced the file on December 25, so CRMs without it could not get it. It now comes from our own copy (670 MB). CRMs that already have it are not affected
- Fixed: the CRM could stop answering until it was restarted when about 20 people saved, signed or booked at the same moment
- Fixed: exporting a filtered table exported every record. The file now holds what the table shows, with its search, filters and sorting. "All archived" exports the archived records, and after "Select all" every match can be exported
- Fixed: Claude and other AI apps saw only the 100 oldest emails, calls and other associated records of a record. They now see how many there are, with the newest first
- The CRM opens faster, most of all on phones, and tables, records and custom views use much less data
- Going back from a record returns to the same rows and place in the table, with its search, filters, sorting and loaded pages
- While the CRM restarts or your connection is down, it says so and opens by itself afterwards, instead of showing the sign-in page. Pages opened meanwhile fill in, and live updates come back by themselves
- Home no longer jumps while it loads, and its Mentions card counts up to 100 unread mentions
- Tables respond much faster when you search, tick rows or select cells, most of all with hundreds of rows showing
- Filtering contacts by email or phone, and sorting by last name, owner, phone, amount or close date, is much faster in CRMs with a lot of records
- Fixed: a text search could be much slower than it should be when the database misjudged how common a word is
- Searches of one or two letters stop counting at 10,000 and show "10,000+". Every other total stays exact
- Saving is faster, and no longer works through calculations that other people's changes left waiting. After a large import, calculations catch up much sooner
- Dashboards and reports over associated records are much faster, most of all for people who see only their own records. Record pages stay quick while many people open reports, and leaving a report stops its work
- Saved report totals show at once while they refresh, so they can be up to twice as old as their set time
- Imports are about twice as fast, and checking a file no longer makes others wait to open or edit records. If an import fails as a whole, the dropdown choices it added stay
- Adding a dropdown choice or a user no longer holds up everyone else. Reordering a long list of choices saves at once
- Exports, merging records and editing many records at once are faster
- Settings > Users shows everyone, not only the first 200, with a search
- AI apps get shorter answers, so they reply sooner and use less of your limits: blank properties are left out and long texts in lists are shortened. They can count records without reading them, and cannot save a shortened text over the full one
- Landing pages, quotes, signing pages and booking pages open faster, most of all on phones. PDFs for customers no longer wait behind previews
- New embed code for forms and booking pages keeps their space free, so your website's text no longer jumps while they load. Copy the code again to get this; the old code keeps working
- Slow address lookups, and many bookings at once, no longer slow down the rest of the CRM
- Lists of files open much faster for people with limited access, and pictures you already opened are not downloaded again
- Automations start within a moment after a large import or bulk edit, and a busy automation no longer holds up the others
- Fixed: a restart or update could lose or repeat automation runs. A run cut off by a database restart goes on from its last finished step. If a step may already have done something outside the CRM, the run stops and says so instead of doing it twice
- Fixed: mailbox logging skipped mail when more than 500 arrived at once. It now goes on where it stopped, and waits when Google or Microsoft asks it to
- Email campaigns pause while Postmark cannot be reached and go on by themselves. An email that may already have gone out is marked as failed instead of being sent again; if it is delivered, opened or clicked after all, that is corrected
- Notification emails go out up to five at a time, and connected calendars are checked with far less work
- Updates interrupt the CRM for a few seconds where a release allows it; it was about 20 seconds in the same test. If an update fails before the switch, the version from before keeps running. During longer updates, pages show "Back in a minute"
- Fixed: the CRM stopped when its database restarted. It now keeps running and says when something was not saved
- After an update, large tables are tidied in the background while you work
- Imports cut off by a restart are shown as failed instead of running for ever
- Nightly backups run at 00:15 in your team's time zone, unless you set a time yourself; it was 02:30 UTC, a working evening in America. Restoring a backup is faster
- Updates remove older versions from the server's disk and keep the previous one
- The blur behind video controls and in text message threads shows in Chrome again
- An API key's "last used" time is updated at most once a minute
- Custom views that Claude and other AI apps build open faster: they now see how long each query takes, get a warning about slow ones, and have a guide to making them fast
- Fixed: when an AI app tested a view, a table sorted by date could show its rows in the wrong order

## v0.4.4 (2026-12-27)

- Every dropdown keeps the dates it was set to each value, such as when a contact became a customer or how long a deal was in each stage. See them with the clock beside a dropdown on a record. Custom views, formulas and Claude can use them, for any dropdown on any object. Existing records are filled in from their history, so this update takes longer in a CRM with a lot of records
- Wrong dates can be corrected, on the record or by Claude. This needs a new role permission, Correct dropdown dates, which only Super Admins have at first. The Changes tab keeps what really happened and shows the correction
- Prospecting: Leads qualified and New customers load faster in CRMs with a lot of contacts

## v0.4.3 (2026-12-27)

- Custom views: when Claude saves a query, its `cache_minutes` setting is kept. It was dropped before
- Prospecting opens faster in CRMs with a lot of contacts, and so do other custom views that go through many records
- Prospecting no longer shows a number of leads beside its title. It stopped at 2,000; the stage tabs show the real numbers

## v0.4.2 (2026-12-27)

- New built-in view, Deals board: your deals as cards by stage, with counts and totals. Drag a deal to change its stage, or click it to edit it in a side panel. New CRMs have it in the sidebar; in existing ones, add it in Settings > Navigation
- Custom views: the page scrolls as a whole, and a table's header freezes when it reaches the top of the screen. It used to lag behind and catch up
- Custom views: clicking a row or card opens the record in a side panel beside the view, where you can edit it; "Open record" goes to its page. Existing views do this too, without changing them
- Custom views: a built-in board (cards in columns, dragged from one to another), beside the built-in table and side panel, for your AI to use. For something very specific it can put its own copy in a view
- Tables in custom views: the frozen header moves exactly with the columns when you scroll sideways, instead of catching up
- Tabs, saved views, deal stages and similar choices keep their size when you pick one, so nothing beside them moves
- Deals board and other boards: while you drag a card, a dashed slot shows where it will land. Let go and the card glides into it, and the others slide to make room
- Prospecting: the SMS tab loads once per lead, like Emails, and the updated date shows at the same moment as the created date
- "Add to menu" on a custom view opens the menu settings with that view already picked, ready to add
- Weekly maintenance is on by default (off in Strict mode), also for CRMs that already exist. Super Admins can turn it off in Settings > ProfitPad
- Weekly maintenance uses the time zone of your team; it used UTC when nobody had a time zone set, which could be in the evening
- Settings > ProfitPad: a tidier progress line while the CRM updates
- Tables you search or filter show their rows first; the total follows once it is counted. Lists do the same, and a list with a lot of members opens much faster
- Prospecting loads in CRMs with a lot of history. Its counts by month, and the totals and charts in Reporting, may be up to 5 minutes old
- Custom views can reuse the result of a slow query for up to an hour (`cache_minutes`)
- Custom views and the Prospecting page that look up associated records (a contact's company, a deal's last call) are much faster in CRMs with a lot of data
- Email campaigns: people with limited access only open, preview, test and edit the campaigns they have access to, including who opened and clicked. Audience counts and example contacts only use lists you can read, and you can only pick email templates you can read
- Lists: filters can only use fields you can read when you preview, save or refresh a list by hand
- The lock on emails already sent, and the reason needed to opt a contact back in to marketing email, now also hold when the API is sent field names in capitals. Sending the same field twice is refused
- Bulk changes in the background stop when the person who started them loses access or is deactivated, or when their API key is revoked
- A second copy of a logged email no longer changes which contacts and companies it is associated with, except the sender's own copy, which adds the people in Bcc
- Error messages no longer show other values of a record. They name the property that needs fixing
- Connecting a calendar has to start and finish in the same signed-in browser session, not from a connected app
- **Breaking:** Landing pages on their own address keep browser storage for embeds only when that address is set as `PAGES_URL` and differs from the CRM's and the API's addresses. Installs with one address are not affected
- **Breaking:** Changing a user's email, status or type, and archiving, restoring or merging users, needs the Users permission and a sign-in within the last 4 hours. Only Super Admins can do it to a Super Admin. Connected apps and automations cannot
- **Breaking:** Adding people to a team, taking them out, or merging teams that have members needs the Roles or Users permission and a recent sign-in; for a team with a Super Admin role, a Super Admin
- **Breaking:** Only Super Admins can create, change, test or remove formulas, or unarchive a calculation
- **Breaking:** Assigning owners through a rotation or routing through a territory map from the API or a connected app needs read and write access, and only works on records and properties you can see. Territory routing also requires permission to edit the record even when the route would leave it unchanged
- **Breaking:** API keys and connected apps need the schema scope to change the theme, logo, shared menus or menu groups, and the write scope to change saved table views or their own menu
- **Breaking:** API keys and connected apps need write access to create, edit, share or delete snippets
- **Breaking:** API keys need write or admin access to disconnect their user's connected apps
- **Breaking:** Read-only API keys and connected apps can no longer call automations that change records
- **Breaking:** Automations can no longer send a Host header other than the address they call
- **Breaking:** Publishing or turning on an automation that starts from records now needs it to have read access to that object. Automations that are already on keep running until you publish them again
- **Breaking:** Email and document templates can no longer load files from the server (the `include`, `render` and `layout` tags). Put that content in the template itself
- **Breaking:** The territory lasso refuses a loop with more than 301 positions, or one with too many zips around it, and asks for a smaller or simpler loop
- **Breaking:** An automation's `fetch()` only follows a redirect to a host it has a fetch scope for, also from example.com to www.example.com. If one stops with "was redirected to", add that host to its scopes
- **Breaking:** Signing templates that show signatures through their own data query must use `signers` or `signer_list`, or later signatures do not show
- **Breaking:** HTML previews inside custom views load images, styles and fonts only from the CRM's own files and the allowed view script domains
- **Breaking:** A query in a custom view, document template or automation that returns more than 20 MB stops with an error
- **Breaking:** A custom view query that reads whole rows (like `to_jsonb(c)`) is refused for people whose roles hide one of that object's properties. List the columns instead
- **Breaking:** API keys and connected apps need the read scope to see sign-in history and the write scope to end sessions, also for their own user
- **Breaking:** Adding dropdown choices through an import with a Super Admin's API key or connected app needs the schema scope, unless the dropdown lets integrations add choices
- **Breaking:** Whoever can edit an email campaign can now also send, schedule and cancel it, signed in to the CRM. The Integrations permission no longer gives this. Check which roles have Edit on Email campaigns in Settings > Roles
- **Breaking:** On an email campaign that is already scheduled or went out, API keys and connected apps such as Claude can no longer add or change a later email that has a send time. They can prepare it without a time
- **Breaking:** People can no longer make a form fill a contact or ticket property their role may not change. Forms already set up keep working
- **Breaking:** On calls, the meeting ID, meeting platform, calendar and booking key fields are read only, also for the API and imports
- Payments only settle the quote or invoice they were started for, also when someone changes what the payment is associated with
- An invoice is marked paid only when the payment covers what it asks for now, in its currency. If it is less, the payment is recorded, the invoice stays open, and the customer is asked to contact you. Confirming such an e-Transfer tells you so
- A payment for an invoice that was merged or deleted meanwhile is recorded
- Cancel and reschedule links always act on the meeting that was booked, also after the host connects their calendar again or the call gets another owner
- Automations, their runs and history now follow the record access of your role (own, team or all)
- When an automation runs as a person, only that person and Super Admins see the details of the run or can replay it
- Run details also check access to the data of other automations it called. Older runs that called others show only a summary, except to Super Admins
- Testing an automation draft that uses a stored connection needs the Integrations permission
- Automation runs started by someone stop when that person can no longer sign in
- Daily history export: a change of bucket or key pauses the export until a Super Admin approves it in Settings > Automations. Exports that are on now continue
- Automations: steps that run side by side no longer lose each other's results, so a retry does not repeat them
- Automations: one run can lead to at most 2,000 others in 24 hours, and very large runs wait their turn instead of slowing the CRM
- Users can no longer be archived, restored or given a new status through "Select all"; pick up to 500 at a time
- New records can only be associated with records you can read, and unnamed calls only use a contact or company name you can see
- Custom views and document templates no longer show the full list of emails or phone numbers when that property is hidden from you
- Quote and document templates only include associated records from objects you can read. The customer's page and PDF always keep the line items
- Territory routing leaves archived address properties alone
- CSV exports put an apostrophe in front of text a spreadsheet would run as a formula (not phone numbers); importing the file takes it off
- Exports list each property once and can be up to 100 MB
- The reporting login loses access when its user is deactivated
- Travel ops (Defense): only a trip's approver or a Super Admin can approve or reject it. Super Admins can add past trips as approved or completed
- Turning on a webhook asks you to review it again if it changed since you opened the page
- Turning off a landing page preview link, or letting it expire, also stops the draft's own HTML address
- Disconnecting a connected app while it renews its access now always works
- Very long phone numbers full of spaces no longer slow down the CRM
- Document signing: once the first person signs, later changes to the deal, company or contact no longer change the document. Everyone after them, and the signed PDF, get the same content. To correct something, void the request and send a new one
- Send for signature only shows records, emails and prefilled values your role lets you see
- Merging is refused when it would change a property your role cannot edit, and only a Super Admin can merge away a completed signing request or a signer who signed
- Filters on a list you cannot open are refused, in tables, charts and lists
- Comments, associations, history, search, card scanner matches, copied line items and call names follow your role's record and property access everywhere
- Only Super Admins can take a role away from a Super Admin, and the last active one can no longer be removed from the team that makes them one
- An erased person's email address stays opted out of marketing email when it comes back through a form or booking, until someone opts them back in with a reason
- Erasing a contact keeps files that another record still uses
- A person's data export leaves out PHI files you may not open, and says how many
- In Strict mode, attachments that come in by text follow the PHI file rules from the moment they arrive, and documents only load images and styles from the CRM and your allowed domains
- Turning off a file's public link, or marking the file as PHI, takes effect at once for new downloads
- The SMS tab, text attachments and task emails leave out fields your role hides
- Deciding on a "may want texts to stop" reply needs permission to change the contact's text message opt-out
- Emails waiting to go out from a shared mailbox are not sent if the sender's access to it was taken away
- Emails waiting to go out are not sent once their sender is deactivated or archived, booking confirmations and reminders from their mailbox included. They show as failed with the reason
- The nginx example no longer passes on an address the visitor made up, which could get around the rate limits. If you run nginx in front, change your own file too: `proxy_set_header X-Forwarded-For $remote_addr;`
- Subscribing again on the email preference page no longer undoes an opt-out that staff made at the same moment
- Moving a booked meeting no longer offers a time that another event in the calendar already takes
- Confirming or rejecting an e-Transfer no longer reveals anything about payments you cannot edit
- A webhook whose address was just changed gets nothing until it is approved, and tests sent by Claude or an API key leave out its saved secret header until then
- A slow webhook receiver can no longer hold up deliveries to the others
- The monthly AI spending cap counts calls that are still running, and cleaning up run history no longer lowers it
- The daily history export includes runs that finished after their day was exported, in extra "late" files, and history is only cleaned up after that
- A record's automation history needs permission to read that kind of record
- Short inbound webhook secrets no longer show their last characters
- Claude can no longer delete an AI key that a published automation may use
- People who edit views without being Super Admins see that a view failed for someone else, but not the text of that error
- Permission for a view to make changes, and its query results, stay with the view that asked, even when you move to another view while it waits
- Custom views no longer show associations with records of an object you cannot read, or with PHI files
- Cloning a document template, view, landing page or automation no longer copies published code that is hidden from you
- Turning off a landing page preview link also stops its draft forms from showing
- Drawing a page or view for an AI stops after a time limit, so a stuck one no longer holds up others or PDFs
- Snippets and email templates: `{{me...}}` fields hidden from your role use their fallback text
- Images in documents can no longer reach private network addresses, and a broken image address no longer stops the CRM
- A custom format on a form question that takes too long to check no longer slows down the CRM or the visitor's page
- The reporting login can no longer run functions that change settings, and error messages no longer show it values from records it may not see
- Lists of import problems are safe to open in a spreadsheet. Imports refuse files with far too many columns, and open nearly empty workbooks quickly
- Imports no longer add choices to a property that is read-only or hidden for you
- Recordings longer than 30 minutes play without the sound wave
- Recently viewed records are kept per account and cleared when you sign out. If signing out does not reach the CRM, it says so and lets you try again
- Server logs no longer contain the secret part of links to meetings, quotes, invoices and documents to sign
- Google and Microsoft sign-in, and signing out, are protected against other websites on the same domain
- Security updates to the packages the CRM uses, including the one that cleans incoming emails
- Settings > Roles: choose object access while creating a role, instead of only after saving it
- Settings > Roles: object access switches now wait for Save role, like the rest of the role, and leaving with unsaved changes asks first
- Settings > Roles: reloading or coming back to the page opens the role you were looking at
- **Breaking:** Settings > Roles: Create and Edit are now one permission, Create and edit. A role that had only one of them gets both, with edit for the records its users own. Check your roles if you kept them apart on purpose. In the API, `can_create` and `can_edit` turn each other on

## v0.4.1 (2026-12-25)

- Email signature: the editor has a prompt to copy, so Claude can write your signature and save it for you
- Weekly maintenance: on the night after Sunday, when nobody is using the CRM, it can install its server's own updates and ProfitPad's newest stable release by itself, and emails Super Admins what changed. On for new installs; turn it on or off in Settings > ProfitPad
- New installs start with the stable release, once one is marked
- Claude and Settings > ProfitPad now know whether a newer version of the CRM is out, and the Update button only shows when there is one. Asked to restart the CRM, Claude either offers that version or says it is already up to date

## v0.4.0 (2026-12-25)

- Set your email signature on Home, and search results for a section of Settings > Account, scroll all the way to that section
- Account menu: Connect Claude is gone once you have connected it. The guide is still in Settings > Connected apps
- **Breaking:** API keys of a Super Admin now need the right scope too: write to manage keys, roles, users and integrations, admin to change security or automation settings. A key can only create or rotate keys with scopes it has itself
- **Breaking:** Signer records and their history no longer show the private signing link key, also in the API and, for anyone but Super Admins, in custom views. People who can edit the signing request still get the links there
- Email attachments and send status need permission to read emails
- Campaign previews, test emails and example addresses only use contacts, companies and fields you can see, with a sample unsubscribe link
- Publishing or turning on an automation, or testing it as the automation user, needs access to every field its scopes reach
- Only Super Admins can live test an automation draft that sends email as another user. Published automations work as before
- Replaying an automation run needs access to that run's details, and the details stay hidden when the version that ran is no longer saved

## v0.3.60 (2026-12-25)

- Settings > Meetings: calendars are always checked every minute; the setting for how often is gone. Several calendars are read at once, so large teams stay up to date
- Installed app on iPhone: your name and photo at the bottom of the menu no longer sit under the home bar

## v0.3.59 (2026-12-25)

- Asking Claude to restart the CRM now installs the newest update, the same as asking it to update

## v0.3.58 (2026-12-25)

- Home: the Get started card leaves out what you have already done (Claude or a calendar connected, email signature set)

## v0.3.57 (2026-12-25)

- Super Admins can update the CRM from Settings > ProfitPad, or by asking Claude. The database is copied first, and each update is in the security log. Update on the server once more to turn this on
- The CRM's version is shown correctly (it said "latest")

## v0.3.56 (2026-12-25)

- Turning on calendars for everyone (Settings > Meetings) first checks that Google or Microsoft allows it. If not, it stays off and says what to add
- The guided setup turns on every Google API the CRM uses in one step, from one link. Settings > Mailboxes and Settings > Meetings now say which APIs Google needs too
- Setting up the sign-in app now asks for both redirect addresses, signing in and calendars, in the guided setup, the self-hosting guide and the installer
- Settings > Calendars no longer shows a Google Calendar link that ends in "Access blocked". CRMs without Google Workspace or Microsoft 365 get the setup steps first, and the others don't see it

## v0.3.55 (2026-12-25)

- Settings > Calendars points admins to Settings > Meetings when calendars are not set up yet, and tells everyone else to ask an admin, instead of showing buttons that would fail
- The guided setup with AI connects everyone's calendar as one of its normal steps, right after notification emails. Postmark moved to the optional extras
- The setup checklist says calendars are done only when a calendar is connected and working
- Settings on phones: section buttons sit under the text instead of squeezing it into a narrow column, and an empty Shared mailboxes list shows one Add button instead of two

## v0.3.54 (2026-12-25)

- The guided setup with AI recommends Debian for the server, and turns on automatic security updates
- The guided setup with AI checks that a new server can look up website names, and fixes it when it cannot
- Installer: waits until the CRM answers at its address before it says it is done, and says what to check if it does not within 5 minutes
- The guided setup with AI sends notification emails (invites, mentions, tasks) through Google Workspace by default. Postmark is now an optional step, only for emailing contacts
- Home: the Get started card now recommends connecting Claude first
- Connecting an AI app: the sign-in page shows only the sign-in options your CRM has set up, Google first, with their logos

## v0.3.53 (2026-12-25)

- Landing pages can keep an open section or tab in their address, so a reload or a shared link opens it again
- The guided setup with AI (SETUP_WITH_AI.md) now sets the CRM up on a hosting.com server instead of a Google Cloud one
- Installer: backups to Google Cloud Storage with a key file work when only the file's name is given; before, the CRM would not start

## v0.3.52 (2026-12-24)

- NPS and CSAT surveys by text: a button in the SMS message box puts the contact's own survey link in the text, and says so when they answered recently. `{{ survey.<form>.url }}` works in texts too, also in ones automations send
- Reminders for documents waiting to be signed, by email, by text or both: each signing flow sets the days and the wording, and Remind on a request sends one right away. Flows you already have start with them off
- Calls, emails, texts, notes, tasks, signing requests and form submissions no longer have an Activity tab on their own pages, and are no longer associated with each other; associations between them made before are removed. A booked meeting and its form answers both stay on the contact and the booking page
- Email link on a signing request's page opens the email again
- The Calls tab has a Call button beside Log call, on records with a phone number
- Clicking a phone number, its call icon or a Call button opens the call box first, with room for notes; nothing rings until you press Call in it
- Cmd+Enter (Ctrl+Enter on Windows) in the call box saves the notes
- The Open button on an opened activity is just an arrow, on computers too
- A call's Outcome and Status can be changed right in the opened call
- In the call box, the name and "Open the call" open the call on the contact's Calls tab
- A call you make that reaches someone's voicemail is marked Voicemail instead of Answered, once its transcript is ready
- AI summaries of phone calls and voicemails: a sentence or two on what was said and who agreed to do what, on the call and in the contact's activity. Off until an admin turns it on in Settings > Calling; it uses the CRM's own Anthropic or Gemini key (the card scanner's works too) and counts toward the monthly AI cap. Earlier calls with a transcript get a Summarize button
- Colored options in the Changes list no longer have a grey box around them
- The Emails tab shows Opened and Clicked at the bottom right of each email, and on threads for the last email sent, also after someone answered
- Call transcripts are on by default, also in CRMs that have calling already; turn them off in Settings > Calling. They still need Record calls on, or a voicemail. The speech model (490 MB) downloads by itself when nobody is using the CRM
- Phone calls made or taken in the CRM say "CRM phone call" in Logged via, and their Recording URL opens the recording in the CRM, also on calls already made
- The sample data's phone calls have transcripts
- The first text to a phone number ends with "Reply STOP to opt out.", unless the text already says it
- A reply that asks to stop without being the word STOP, like "please stop texting me", marks the contact ("May want texts to stop"), and the SMS tab asks whether to opt them out or keep texting. Until someone answers, texts from automations, reminders and scheduled texts to them are paused

## v0.3.51 (2026-12-23)

- NPS surveys view: color legends beside the tabs instead of a sentence, a clearer note on the trend, and no lines between the numbers
- The sample data puts the NPS surveys view in the sidebar, below Reporting

## v0.3.50 (2026-12-23)

- Long email threads fold like Gmail: the middle of a thread of more than four emails sits behind a circle with the number hidden
- The Prospecting view has its own icon, a person with a magnifying glass
- Sample data now includes NPS surveys, and an NPS surveys view: the score with its trend, places and survey sends, and who answered what

## v0.3.49 (2026-12-23)

- Texts can be scheduled, edited and cancelled before they go out
- PDFs in texts are sent as links
- Videos texted in play in the conversation, in our own video player, with black bars cropped off
- Attachments contacts text in are saved to Files
- Sound files show their wave when previewed
- Call transcripts made on the CRM's own server (off until turned on in Settings > Calling)
- Prospecting by lead stage is a built-in view; new CRMs no longer come with Contacts and companies
- Text conversations on the Activity tab sit in an outlined box
- Custom views open faster

## v0.3.48 (2026-12-23)

- Sandbox: texts put the message on a new line under the demo intro

## v0.3.47 (2026-12-23)

- The Emails and SMS tabs in custom views load at once
- Call icons in tables show on hover
- Pulling a text conversation aside for its send times moves more slowly

## v0.3.46 (2026-12-23)

Phone calls:
- Calls in and out through Twilio, in the browser or on your own phone, with phone menus, voicemail and optional recording
- A call icon beside phone numbers on computers
- All, Calls and Meetings switcher on the Calls tab

Text messages:
- Pictures, GIFs, voice notes and emojis by text; pictures open full screen
- SMS tab on companies, deals, tickets, services and custom objects, not only contacts
- A phone number can be added from the SMS tab, and contacts who share a number share its texts
- Texts show as conversations on the Activity tab
- Text reminders before booked meetings
- Consent to texts on forms that ask for a phone number, and agreeing to the terms is required where they show
- Setup steps in Settings > Text messages; texting and email cannot be turned on before their details are in

Email:
- Reply, Reply all and Forward
- The Emails tab looks like the Gmail app's inbox, and an email opens on its own screen
- One set of comments per email thread
- Stop logging & archive thread
- Mailboxes are checked five at a time

Also:
- The Emails and SMS tabs can be used in custom views
- Automations that retry no longer lose or repeat a change, an email or a notification
- Phone extensions can be typed as "e"
- Error messages are never blank
- "Other" is no longer a default lifecycle stage
- Connect ChatGPT and Connect Gemini are hidden for now
- The sandbox can send texts, and its sample data has text conversations

## v0.3.45 (2026-12-22)

- Security update of a dependency (`domutils`)

## v0.3.44 (2026-12-22)

- One-to-one text messages through Twilio, for the US and Canada
- Landing pages remember where the visitor was on the page

## v0.3.43 (2026-12-22)

- The open deals report opens deals in a side panel
- Every page opens at its top

## v0.3.42 (2026-12-22)

- Fixed: ChatGPT was refused when connecting

## v0.3.41 (2026-12-21)

- Sandbox: the example prompt publishes its report
- The Copy button keeps its size

## v0.3.40 (2026-12-21)

- Connect ChatGPT and Connect Gemini buttons
- Charts in custom views follow dark mode, and the open deals report fits on phones

## v0.3.39 (2026-12-21)

- A ready-made open deals report that AI apps can add in one step

## v0.3.38 (2026-12-21)

- Connect Claude shows only the Add to Claude button on phones
- The sandbox's connector is named ProfitPad CRM Sandbox

## v0.3.37 (2026-12-21)

- Phones: a tapped property no longer stays highlighted
- Sandbox: Request a demo button in the menu

## v0.3.36 (2026-12-21)

- Sandbox: light and dark button in the menu, no add to home screen card

## v0.3.35 (2026-12-21)

- Phones: address suggestions no longer cover the box being typed in
- Sandbox: Home lists five things to try

## v0.3.34 (2026-12-21)

- Phones: easier column editor, and Settings > Navigation menus opens on the mobile hotbar
- Sandbox: Home suggests things to try

## v0.3.33 (2026-12-21)

- Phones match the device's light or dark mode
- A card on Home shows how to add the CRM to the phone's home screen
- Phones: Edit columns is in the three dots menu
- The frame around a landing page takes the page's background colour

## v0.3.32 (2026-12-21)

- Signing: known contact details are filled in, Signing and Forms tabs, full-height document

## v0.3.31 (2026-12-21)

- Sandbox: locked settings are greyed out, and the sign-in page says an account is made for you

## v0.3.30 (2026-12-21)

- Sandbox: shorter banner on phones

## v0.3.29 (2026-12-21)

- Fixed: landing pages drew narrow or cut off on some screens after v0.3.28
- Sandbox: the banner no longer shows the next wipe date

## v0.3.28 (2026-12-21)

- Public sandbox CRM, wiped every week
- Connect Claude has Add to Claude buttons
- Gmail-style email threads
- Territories: owner rotations with a booking page per member, values for everywhere else, and hover cards that look up zips
- Forms: Form, Results and Form submissions tabs, a Standard form type, and the page address as the only key
- Custom views can load scripts from allowed domains and import packages from a CDN
- A role permission for creating, changing and archiving views
- Backups can go to Google Drive or OneDrive
- Landing pages on phones: Preview and HTML tabs
- A preferred name replaces only the first name
- Settings > ProfitPad about page, new logo and favicon
- Search engines are kept out of the CRM

## v0.3.27 (2026-12-04)

- Phones: smaller controls and icons; tidier email threads and settings tabs
- Save turns the primary colour once something has changed

## v0.3.26 (2026-12-04)

- Phones: the address editor scrolls inside itself above the keyboard, and settings tabs drag sideways only

## v0.3.25 (2026-12-04)

- An address is one field on record pages, tables, the create panel and forms, with an optional county

## v0.3.24 (2026-12-04)

- Territories: hover card on the map and shift-click to pick rows
- Phones: more compact controls

## v0.3.23 (2026-12-03)

- Territories: mass remove of counties, automatic zip outlines, clearer upload, and only the owner's own booking pages to pick from

## v0.3.22 (2026-12-03)

- Territories: the map keeps its zoom, plus fixes from testing

## v0.3.21 (2026-12-03)

- Territories: each map uses zips or counties, with the list beside the map and a lasso

## v0.3.20 (2026-12-03)

- Territories: map labels, outlines when zoomed in, theme colours

## v0.3.19 (2026-12-03)

- Fixed: Google Maps was blocked in the CRM

## v0.3.18 (2026-12-03)

- Territories: route records by zip or address, with a map to build regions
- Address lookup on forms

## v0.3.17 (2026-12-03)

- Fixed: the update to v0.3.16 on CRMs that already had forms

## v0.3.16 (2026-12-03)

- Document signing, with an optional form first
- NPS and CSAT surveys on forms
- Keyboard shortcuts people add themselves

## v0.3.15 (2026-12-02)

- Optional sharing of AI app usage with ProfitPad, off by default (Settings > Security)

## v0.3.14 (2026-12-02)

- Connect Claude button
- Clearer guidance for AI apps building in the CRM; card scans open the contact
- Connections to Slack, Teams, Discord, Zapier and Make by webhook address
- `docs/DEPENDENCIES.md`: every outside service and what breaks when it is down

## v0.3.13 (2026-12-02)

- Clone copies the code of landing pages, views, automations, document templates and email campaigns
- Automations have a Number of runs column

## v0.3.12 (2026-12-02)

- Custom views repaint at once when switching between light and dark
- Tidier account menu
- Removed records are called "archived" everywhere
- The card scanner reads the label printed beside the main phone number

## v0.3.11 (2026-12-02)

- Phones: compact association cards, menus and buttons; the page no longer scrolls past the app

## v0.3.10 (2026-12-02)

- Fixes across the whole CRM from a user experience audit: record pages, tables, Home, search, settings, quotes, marketing and dark mode
- Home is a daily workspace, and tables can be reset to their saved view
- Guided setup with an AI assistant

## v0.3.9 (2026-12-01)

- GDPR: erase a person, export their data, and tracking consent settings
- Any currency can be the base currency, and the currency list shows only those in use
- View tabs scroll on phones

## v0.3.8 (2026-12-01)

- **Breaking:** view integrations are removed; automations replace them
- Strict mode also covers outside calls from automations
- Card scanner: several people on one card, and extra fields per CRM
- Defense package 0.4.0

## v0.3.7 (2026-12-01)

- Creating a record opens a side panel, with the same keys as forms: Enter for the next field, Cmd or Ctrl+Enter to save
- Full export of a CRM's data, and a certificate of destruction, for when a client leaves
- Strict mode limits what landing pages and views can load
- Phone fixes

## v0.3.6 (2026-12-01)

- A trail at the top shows where you are and how you got there
- Back closes a view's side panel

## v0.3.5 (2026-12-01)

- The activity stream ends with when, how and by whom the record was created
- Links to the right Postmark pages in the email settings

## v0.3.4 (2026-12-01)

- The defense package's AI features are built-in automations and no longer need n8n
- Filter records by enrolled in or modified by an automation

## v0.3.3 (2026-11-30)

- Enroll existing records into an automation, and filter tables by automation
- Publishing an automation asks whether to turn it on
- Many phone fixes: compact headers, tabs on every record page, menu editing by touch, the home screen app
- Search has a chip per object

## v0.3.2 (2026-11-30)

- Fixed: the update to v0.3.1 on CRMs that already had users

## v0.3.1 (2026-11-30)

- Built-in automations: written through an AI app, run in a sandbox, no n8n needed

## v0.3.0 (2026-11-30)

- More reliable hover reveal of protected health values
- The healthcare package comes with starter medications

## v0.2.64 (2026-11-30)

- Protected health values reveal on the whole row or cell
- Roles and Users settings fit narrow screens

## v0.2.63 (2026-11-30)

- Sign-in limits set by Super Admins in Settings > Security, with no forced sign-out in Strict mode
- Fixed: protected health values could stay visible after quick mouse moves

## v0.2.62 (2026-11-30)

- Strict mode for sensitive data such as health records
- Protected health (PHI) files and properties, and a healthcare package
- The installer can set up nightly encrypted backups, and has stricter HTTPS settings

## v0.2.61 (2026-11-30)

- **Breaking:** associations are never called links, and the old names in the API and custom views are gone
- **Breaking:** landing pages open only at `/p/page/<address>`

## v0.2.60 (2026-11-30)

- New CRMs come with a few example records
- Better sample data, email marketing included

## v0.2.59 (2026-11-28)

- Long activity streams and association cards load in pages
- No email is sent to reserved test domains

## v0.2.58 (2026-11-28)

- Calculations recompute every night at a time set in Settings, and follow longer chains of associations
- Users get an email when a Super Admin signs in as them
- Landing page HTML can be edited by hand
- Defense quote template

## v0.2.57 (2026-11-27)

- View code can be edited by hand
- Menu paths are written with ">"

## v0.2.56 (2026-11-27)

- Tidier recipient row in the email composer and header on open activities

## v0.2.55 (2026-11-27)

- "Build it with AI" note explaining how to connect an AI app, on landing pages, views and templates

## v0.2.54 (2026-11-27)

- Campaigns can have several emails in sequence and A/B tests
- Campaign previews as a chosen contact, and tests to several users
- Page views have their own tab on contacts
- The browser tab icon follows the CRM's logo

## v0.2.53 (2026-11-27)

- Email footers managed in one place in Settings
- Send a campaign to more people after it went out
- Tabs on the campaign page

## v0.2.52 (2026-11-27)

- Campaign emails can be opened from the contact's timeline
- Shorter footer with just Unsubscribe

## v0.2.51 (2026-11-27)

- Campaigns have a default subscription type and sender
- Faster list refreshes

## v0.2.50 (2026-11-27)

- Campaign activity: who did what and when, also as list filters
- Opens by security scanners are told apart from real ones
- Campaigns carry a plain-text version

## v0.2.49 (2026-11-27)

- Lists, static and dynamic, that campaigns can send to
- Email subscription types, so contacts can pick topics
- Many more currencies, with automatic daily rates by default

## v0.2.48 (2026-11-27)

- Select all, with bulk changes running in the background
- The installer sets up behind an existing web server by default

## v0.2.47 (2026-11-27)

- AI apps can show records, lists and charts in the chat
- Filter by association label
- Receiving replies to Postmark email is a switch, off by default, with a default reply-to address
- Tables load 100 rows a page

## v0.2.46 (2026-11-27)

- Notification emails can go through Postmark
- Contacts that Postmark refuses are marked as opted out
- Dropdown filters accept "contains"
- Much faster filters on associated records

## v0.2.45 (2026-11-27)

- Tidier filter links

## v0.2.44 (2026-11-27)

- Faster record counts and saves on large CRMs
- A spinner shows while a table reloads

## v0.2.43 (2026-11-27)

- Exact record counts again, and faster searches and text filters

## v0.2.42 (2026-11-27)

- Faster association filters
- The installer sizes the database's memory for the server

## v0.2.41 (2026-11-27)

- Faster search and sorting, tested with a million contacts

## v0.2.40 (2026-11-26)

- Advanced filters on every table, kept in the page's address

## v0.2.39 (2026-11-26)

- Properties have Access and Usage tabs
- Every built-in property has a description

## v0.2.38 (2026-11-26)

- Tables in custom views: bulk actions, copying by drag, sorting and phone cards
- Fields in custom views edit like the record page

## v0.2.37 (2026-11-25)

- Example views that AI apps can start from
- Super Admins can connect mailboxes and calendars for other users
- Co-hosts on a booking page, with an optional calendar check
- Visitors can label their email or phone number on forms
- Table columns move reliably by mouse

## v0.2.36 (2026-11-25)

- Group meetings are one meeting with several hosts
- The booking page editor has a single Save

## v0.2.35 (2026-11-24)

- Booking pages: guests, group meetings, and emails to the visitor
- Owner rotations, in order or by percentage

## v0.2.34 (2026-11-24)

- Open and click tracking for emails sent from the composer
- Page view analytics for landing pages and outside websites
- Each menu can have its own start page

## v0.2.33 (2026-11-24)

- A 30-day log of mailbox checks
- The More menu can be turned off per menu

## v0.2.32 (2026-11-24)

- Phones: address suggestions fit above the keyboard

## v0.2.31 (2026-11-24)

- Code blocks and copy buttons in custom views
- An address can be kept as typed

## v0.2.30 (2026-11-24)

- Code folding and a copy button in code boxes
- Copy full address button

## v0.2.29 (2026-11-24)

- Preview tab on landing pages and quotes

## v0.2.28 (2026-11-24)

- Address suggestions in every address box, zip and postal codes included
- Custom views can manage dropdown choices
- Defense views open records in side panels

## v0.2.27 (2026-11-24)

- Web addresses show as links
- Escape closes any unchanged field, and dropdowns open on the first click

## v0.2.26 (2026-11-24)

- Email and phone properties hold several entries, each with a label
- Products can be found by SKU

## v0.2.25 (2026-11-24)

- Save stays greyed out until something changed
- Phones: line items show as cards

## v0.2.24 (2026-11-24)

- Custom views can show Markdown
- The built-in Product association label is removed

## v0.2.23 (2026-11-24)

- Association labels can be edited
- Dates read like "Oct 30, 2026" when not being edited

## v0.2.22 (2026-11-24)

- Custom views use the CRM's date picker

## v0.2.21 (2026-11-24)

- Phones: record lists show as cards, and every record page has tabs
- AI apps can change the sidebar menus
- Edit, history and copy buttons on hovering a property
- Attachments show on emails sent from the CRM

## v0.2.20 (2026-11-23)

- Landing pages
- Knowledge base that AI apps read and write
- Imports and exports in the CRM, with their history
- Merge and clone records
- Role permissions, including owned or all records
- Shared snippets, object icons, user photos, and buttons as a way to show text
- Forms keep campaign tracking details
- Browser and password manager autofill is blocked

## v0.2.19 (2026-11-22)

- Packages can set up the outside connections their views need

## v0.2.18 (2026-11-22)

- Back returns to the previous tab on a record page
- Emails are tagged incoming or outgoing

## v0.2.17 (2026-11-22)

- Tablets: properties stay on the left and Associations is the first tab

## v0.2.16 (2026-11-22)

- File viewer on file records, and previews of attachments
- Phones: Properties and Associations are tabs

## v0.2.15 (2026-11-22)

- Calendar meetings with contacts are logged, with Zoom, Meet and Teams links and recordings
- Contacts can have more than one email

## v0.2.14 (2026-11-22)

- The mobile hotbar is back to 5 icons

## v0.2.13 (2026-11-22)

- Fixed: creating a user with the View Only role failed
- The first admin gets only the Super Admin role

## v0.2.12 (2026-11-22)

- Create user opens faster
- Phones: Mentions open as a full page

## v0.2.11 (2026-11-22)

- Gmail and Outlook emails with contacts are logged automatically
- AI apps can read and change the theme
- Create user form

## v0.2.10 (2026-11-22)

- Phones: no top bar; the hotbar starts with Menu or Home

## v0.2.9 (2026-11-22)

- Fixed: the hotbar's Menu row could not be managed in the menu editor

## v0.2.8 (2026-11-22)

- Discounts on a whole quote
- The mobile hotbar is free to arrange, and objects can be hidden from More
- More defense views

## v0.2.7 (2026-11-22)

- Larger loading spinner, and no hover tooltips on sidebar sections

## v0.2.6 (2026-11-21)

- Custom views look right on phones

## v0.2.5 (2026-11-20)

- Defense BANT calculator has more fields
- Dependency updates

## v0.2.4 (2026-11-20)

- Notification emails, with settings per user, and email invites for new users
- Sidebar sections open a flyout and can have an icon
- Searches are kept in the page's address
- Built-in lists of provinces, states and countries

## v0.2.3 (2026-11-18)

- Light and dark mode, each with its own colours

## v0.2.2 (2026-11-18)

- Fixed: checking a package before installing it

## v0.2.1 (2026-11-18)

- Packages, starting with one for defense sellers
- Dropdowns can share one list of choices

## v0.2.0 (2026-11-18)

- Several CRMs can run on one server
- Super Admin and View Only roles, and a default role for new users

## v0.1.0 (2026-11-08)

The first release, installed from ready-made images.

- Contacts, companies, deals, tickets, quotes, invoices, products and custom objects, with table views and record pages
- Sign-in with Google and Microsoft, roles and sharing rules, and a security log
- Forms, quote pages with signatures, and online payments
- Meeting booking pages with Google and Microsoft calendars
- Email from Gmail or Outlook, and campaigns through Postmark
- An MCP server for AI apps, and custom views built through it
- Webhooks, file storage, address suggestions, a business card scanner, currencies and document templates
- Comments with mentions, and live updates on record pages
