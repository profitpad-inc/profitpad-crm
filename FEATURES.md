# ProfitPad CRM features

A plain list of what the CRM does. Keep it up to date: when a feature is added, changed or removed, update this file in the same change.

## Records and data model

- Built-in objects: contacts, companies, deals, tickets, services, products, line items, quotes, invoices, payments, carts, orders, calls and meetings, emails, notes, tasks, files, forms and form submissions, booking pages, marketing events, object events, lists, email campaigns, landing pages, document templates
- Custom objects with their own properties, icons and aliases
- Each custom object chooses which activities its records show: calls, emails, text messages and form submissions are switches, off to begin with; notes and tasks are always on
- Typed properties (text, numbers, dates, dropdowns, phone, address, files, multi-value and more), each a real database column
- Shared option lists that several dropdowns can use
- Calculated properties, recalculated live and in a nightly full run at a time the admin picks; only Super Admins write, change or test formulas
- Associations between any records you can read, with association labels
- Line items on quotes, invoices and deals
- Multi-currency: any currency as the base, exchange rates kept up to date
- Phone numbers checked and formatted with Google's libphonenumber
- Address autocomplete through Google Places
- Record history: every change kept, with who made it and how
- Dates on every dropdown: when each value was set, on the record, in custom views, in formulas and for Claude; people with the Correct dropdown dates permission can fix wrong ones
- Merge duplicate records, side by side
- Archived records, clone, bulk edit and bulk delete (in the background for large sets)
- Import from CSV or Excel, with import history
- Export to CSV or Excel (up to 1,000,000 records), with export history; text a spreadsheet would run as a formula is made safe in CSV
- Static and dynamic lists (filters on fields you can read, refreshed on a schedule)
- Owner rotations (round robin assignment with a log and report)
- Territories: route records by zip code to a person or an owner rotation, per kind of lead (tracks), with a fallback, values stamped on the record, a test box, unmatched zips and a log of every routing. Routing a record through the API or a connected app requires permission to read and edit that record
- Territory maps built from zip lists (typed, pasted or imported from CSV), counties, or shapes drawn on a Google map; zips shown on the map in their territory's colour (picked from the theme's dropdown colours); zip and county outlines appear once zoomed in; a stamped dropdown property is picked from its options
- Forms can route their contact through a territory map and show the lead's booking page straight after sending
- Territory maps can route by address: the lead's street address is placed with Google Geocoding and matched to a drawn shape before the zip, so a shape can split a zip
- Public forms can suggest addresses from Google Maps in the street box and fill the city, state, zip and country questions

## Working in the CRM

- Table view per object: view tabs (drag to reorder), column picker, sorting, search, advanced filters, all kept in the URL; "Reset view"
- Home: your tasks, your open deals, recently viewed records and a first-day card with the setup steps you have not done yet
- Add to home screen: on a phone in the browser, Home offers to install the CRM (Android: the browser's own install dialog; iPhone and iPad: Install opens the Share > Add to Home Screen steps), hidden once installed or dismissed
- Record pages: properties, activity stream (not on calls, emails, texts, notes, tasks, signing requests and form submissions, which are activities themselves), association cards, paged for large records; a clickable stage bar on deals and tickets
- On a record's Activity tab, the type filter finds its calls and form submissions; with Calls chosen, a second filter picks calls only or meetings only
- Live updates on record pages when someone else changes a record
- Side panel for creating records, with a contact and company picked right there for deals, tickets, quotes and invoices
- Activities: calls, meetings, emails, notes and tasks, logged on records
- Comments on activities, with @mentions and a Mentions inbox
- Snippets: saved text pulled into any text box by typing #
- Email signature preview in light and dark, to check it for email apps in dark mode
- Global search palette: records, pages ("Go to") and actions, with recently viewed
- Keyboard shortcuts sheet (press ?), with your own and shared shortcuts and "Add a shortcut for this page"
- Your own keyboard shortcuts (Settings > Keyboard shortcuts): Alt (Option) with a letter or digit, or two keys in turn, opening any CRM page or a web address; Super Admins can share one with everyone
- Undo on "Archive" and on completing a task
- File storage, file viewer and PDF preview; sound files play with their sound wave
- Notification emails (tasks assigned, mentions)
- Phone layout with a bottom hotbar and tabbed record pages; tablet layout
- Light, dark and match-device themes (phones and tablets match the device until you choose); brand colors and logo
- Settings > ProfitPad: who makes the CRM, why we built it, why it is free, how ProfitPad makes money and the people behind it (in step with the ProfitPad CRM v5 landing page)

## Customization

- Custom views: pages admins build through their AI, with no deploy (dashboards, tools, calculators, reports)
- Three views come with every CRM: Deals board (deals by stage as cards you drag, with counts, totals, search, owner and pipeline filters, and a side panel to edit or create deals), Reporting (counts, pipeline, won deals, open tickets) and Prospecting by lead stage (contacts by lifecycle stage with counts, leads qualified and new customers, owner filters, and a side panel per lead with its companies, emails and texts); all are in a new CRM's sidebar
- Custom views have built-in components: a data table (frozen header, sorting, cards on phones), a drag-and-drop board and a record side panel that a click on a row or card opens; an AI changes them with settings, or copies one into a view for a very specific change
- Custom views can hold the record page's own Emails and Texts tabs for any record (`<RecordTabs>`), for example in a contact's side panel: the same inbox and text conversation, with sending, replies, live updates and animations, and on phones no bottom bar under an open conversation or email; the view's code never sees the messages
- Custom views can use outside code from domains a Super Admin allows (Settings > Security > View script domains): hosted scripts with loadScript, npm packages imported by pinned URL sharing the view's React, and the CRM's browser keys (Google Maps); an AI building a view can ask for a domain but not add one
- Customizable navigation: default menu, menus per group, personal menus, menu groups, More menu, mobile hotbar
- Object and property settings, icons, aliases
- Packages that add a whole industry setup at once (Defense, Healthcare)
- Defense Travel ops: trips with a budget and expenses, approved by the trip's approver or a Super Admin

## Automations

- Built-in automations tool that can replace Zapier or n8n
- Triggers: record changes, criteria, schedules, inbound webhooks, or on request (views, other automations, the MCP, Run now)
- Saved connections to outside services, called from automation code
- Webhook URL connections for Slack, Teams, Discord, Zapier and Make: paste the webhook address once in Settings > Connections, and automations post to it without ever seeing it
- General AI action (Anthropic, OpenAI or Gemini, with the tenant's own key)
- Sandboxed runs with limits on size and on how many others a run can start, execution history (details of a run as a person only for that person and Super Admins, otherwise by access to what the automation and those it called can read), replay for runs whose details you can view, versions and restore, flowchart of each automation
- Automations, runs and history follow the role's record access; runs started by a person keep the read and write scopes of the key or app that started them
- Automations that start from records need read access to that object to be published
- Daily history export to S3, to a bucket and key a Super Admin approved
- Field permissions limit who may test as the automation user, publish, turn on automations, or view protected run details
- Only Super Admins can live test a draft that sends email as another user
- Automations shown on the record pages they act on
- Outbound webhooks (endpoints and subscriptions, delivery log) and inbound webhook sources

## Email

- Native Gmail and Outlook (Google Workspace and Microsoft 365) integration
- Write and send email from record pages as yourself or from shared mailboxes, with aliases, scheduling, attachments and templates
- Automatic logging of email exchanged with contacts, grouped into threads; logging a thread can be stopped, and the thread archived with it
- The Emails tab looks like the Gmail app's inbox: sender avatar (a CRM user's profile photo), sender, subject and one line of text, the time or day, attachment names, the Incoming or Outgoing tag, and a blue dot and bold text until you open an incoming email (each user has their own)
- Reply, Reply all and Forward from an email's screen: the reply goes out from the address the email came to, stays in the same conversation in Gmail and other mail apps, and always carries the earlier email under it; a forward brings the attachments
- Comments on an email are shared by its whole thread, in one place under it
- The Emails tab shows whether a sent email was opened or clicked, and how often, at the bottom right of its row; a thread shows it for the last email sent
- Clicking an email opens it on its own screen, like the Gmail app (on phones without the bottom bar): a back button, the subject, and the whole thread oldest to newest with the newest open, the middle of a thread of more than four folded behind a circle with their count, a "to ... ⌄" box with From, To, Cc and Date, and quoted replies hidden behind "•••"
- Email signatures, with a prompt to have your AI write one and save it
- Email templates
- Email campaigns through Postmark: multi-step, A/B variants, activity per contact, audience counts, tracking; all of it, previews and test sends included, respects access to campaigns, lists, templates, contacts and fields
- Email subscription types and unsubscribe pages

## Text messages

- Two-way texting with contacts through the install's own Twilio account, on an Texts tab that looks like a phone's messages, US and Canada numbers
- The Texts tab on companies, deals, tickets and services too, and on custom objects with text messages turned on (Settings > Objects): a switcher picks one of the record's contacts, starting with the one texted last
- Contacts with the same phone number share one conversation: its texts show on the Texts tab of each
- A company's phone number that no contact has can be made into a contact from its Texts tab
- When several contacts share a number, the conversation says who else has it
- On a contact's Activity tab, texts in a row show as one conversation with the same bubbles
- Delivery status on each text, and the reason when one fails
- Pictures both ways: send up to 10 in a text (button, paste or drag), and the ones contacts send show in the conversation
- GIFs, sent like pictures
- PDFs, sent as a link in the text, since some networks drop attached ones
- Send later: pick a time for a text (with quick choices), then edit, cancel or send it now while it waits under the conversation
- Voice notes: record up to two minutes on the Texts tab, listen, then send; sound that contacts send plays in the conversation when the browser can
- Pull the conversation to the left to see when each text was sent
- Voice notes both ways, drawn with their sound wave; ones from phones (AMR) play in the browser
- Big GIFs are made smaller before they are sent, so carriers do not ruin them
- Texts of one to three emojis show big, without a bubble
- Pictures in texts open full screen out of their bubble, with zoom, and close with a swipe
- A sent text moves out of the message box into the conversation (scrolled to its end first), and a new one pops in
- The Texts tab opens at the newest text, or where you were when you come back within three minutes, with a button to go to the end
- Emoji button on computers, with a search and the ones used lately
- Videos contacts send show in the conversation with a play button, and play full screen
- Pictures, videos and voice notes contacts text in are saved to the contact's Files
- Incoming HEIC and WebP pictures show as JPEG, and incoming GIFs keep playing
- A contact who replies STOP is opted out and can no longer be texted
- The first text to a number ends with how to opt out
- A reply that asks to stop in other words marks the contact, and the Texts tab asks whether to opt them out or keep texting; automated and scheduled texts wait for the answer
- Automations can send transactional texts
- Survey links in texts: a button in the message box adds the contact's own link to a published NPS or CSAT survey, and `{{ survey.<form>.url }}` is filled in when a text is sent
- Setup checklist in Settings > Text messages that checks each step, with Twilio too
- WhatsApp messages in the same conversation, through the same Twilio account with a number of its own: any country, pictures, voice notes, PDFs, approved templates when WhatsApp asks for one, delivered and read, with consent kept on the contact, a pause when Meta limits the number, and meeting reminders for visitors who pick it
- Signal messages in the same conversation, sent by hand, through signal-cli (unofficial), linked to a phone or with a number registered from the CRM
- Contacts who use more than one: the message box starts on the one they wrote on last, or the one set as preferred, and a picker changes it; STOP counts for each on its own

## Phone calls

- Call contacts and companies from their page, or any US or Canada number from the sidebar, through your own Twilio account
- On computers, a call icon beside phone numbers on records and form answers, and in tables while you point at the number
- Clicking a number, a call icon or a Call button opens the call box; nothing rings until Call is pressed in it, and notes can be started before the call
- Talk in the browser (mute, keypad, notes during the call) or on your own phone, each person's choice
- Incoming calls ring the contact's owner, then a group, in the CRM and on their own phones
- Phone menus (press 1 for sales), menus inside menus, business hours and an after-hours choice
- One main number, and optionally a number of their own for some people
- Voicemail that plays on the call, with an email to the people who missed it
- Optional call recording, off to begin with, announced to both sides
- Transcripts of recorded calls and voicemails, on unless turned off, showing who said what, written on your own server with no per-minute cost
- AI summaries of transcribed calls and voicemails, off to begin with, with your own Anthropic or Gemini key (the card scanner's works too); a Summarize button on earlier calls
- Every call is logged on the contact with its outcome, length and notes; a recorded call that reached their voicemail is marked so from its transcript

## Meetings and calendars

- Meetings booker: public booking pages with several meeting lengths, buffers, notice and daily limits, before and after questions
- Google Calendar and Microsoft 365 calendar connections, with Meet, Teams and Zoom links
- Cancel and reschedule links for booked meetings, which keep working when the host connects their calendar again
- Reminders to the visitor: up to three emails from the host's mailbox and up to three texts before the meeting. Text reminders need a form that requires the phone number and agreeing to texts
- Booking pages embeddable on other websites
- Meetings with contacts logged automatically from everyone's calendar
- Meeting recordings and transcripts from Zoom, Meet and Teams

## Sales documents and payments

- Quotes with a customer link, e-signature, signing fields, accept and decline
- Reminders to outside signers who have not signed or filled in the form: by email from the request owner's mailbox, by text to contacts who agreed to texts, on days each signing flow sets, or by hand with Remind
- Document signing from any document template: signing flows with an optional form first, staff prefill, review, several signers in order (outside contacts and CRM users), a frozen signed PDF with a certificate of completion saved on the contact, company or deal, and answers written back to properties
- Document templates (Liquid HTML) for quotes, with PDFs, barcodes and QR codes
- Invoices with a customer link
- Native Stripe integration (Stripe Connect): cards, bank debits, deposits or full payment
- Interac e-Transfer payments confirmed by staff, who are told when a payment does not cover the invoice
- Paid quotes create their invoice automatically

## Marketing and website

- Website and landing pages: drafts, versions, preview links, publishing, assets; embeds that need browser storage need a separate page address
- Draft forms show inside a landing page's draft and preview links with a "Draft form" notice, to check their look; they take answers only once published
- Forms that ask for a phone number also ask for consent to text it: an optional box, off to begin with, with the rates, HELP and STOP wording; the answer is saved on the contact and in the submission. A separate box links to the terms and privacy policy and must be ticked to send the form; each form can require the text one too
- Forms: form builder, conditions, custom HTML, hosted page or embedded on any website, spam protection
- NPS and CSAT surveys built on forms: pick Standard form, CSAT or NPS when creating a form, any number of each; NPS 0 to 10, CSAT 1 to 5 drawn as numbers, stars or faces
- Personal survey links per contact (and the ticket, deal or other record the survey is about) with one-click score buttons in emails; the comment can follow on the same answer
- Survey Results card on the form: NPS or CSAT score, score groups, score spread, 12 month trend and latest comments, with a suggestion to follow up on low scores through an automation
- Latest NPS and CSAT on contacts and companies, CSAT score on tickets, and a re-survey window per survey so people are not asked too often
- UTM and campaign tracking on form submissions
- Page view analytics for websites and landing pages, tied to contacts
- Tracking consent banner (GDPR)
- Marketing events and participations

## Business card scanner

- Scan a business card with the phone camera; AI reads it, matches existing contacts and companies, and creates new ones
- Several people on one card
- Trade Show Mode

## AI

- MCP server: connect Claude or another AI client to the CRM, acting as the signed-in user
- Connect Claude: a step-by-step guide (account menu > Connect Claude until it is connected, or Settings > Connected apps) for Free/Pro/Max, Team/Enterprise and Claude Code, with the MCP address to copy, whether you are already connected, and a notice when AI access is off
- Guided setup with AI: SETUP_WITH_AI.md walks a new installer from buying the server to email and address autocomplete; once connected, the MCP's setup checklist (get_setup_status) checks each step and links its Settings page, and send_setup_test_email checks Postmark
- Weekly maintenance: on a quiet night after Sunday the CRM installs its server's own updates and ProfitPad's newest stable release, and emails Super Admins what changed
- Super Admins update the CRM to the newest release from Settings > ProfitPad or by asking their AI; the database is copied first
- The database can be moved to a newer Postgres (18) with one command on the server, which goes back by itself when anything fails
- Admins customize the CRM (views, automations, landing pages, forms, templates, properties) through their AI
- The AI can archive an automation or a form it made (asking first; undone by restoring the record in the CRM) and delete a connection that has no key or that nothing uses
- Knowledge base: articles about the business that people and AI agents read
- AI reporting with read-only access to a reporting schema

## Security and compliance

- Google and Microsoft sign-in; after a session times out, the CRM signs in again with the same account by itself (not after Sign out or in the sandbox)
- Roles, teams, permissions and sharing rules; changing how someone signs in or who is in a team needs the right permission and a recent sign-in, and Super Admins are changed only by Super Admins
- API keys and OAuth for connected apps; disconnecting your own app with an API key needs write or admin access
- Admin approval before any integration sends data out
- Security log
- Security alert emails to every Super Admin: a new Super Admin, repeated refused sign-ins, audit logging that stops, and more than 300,000 records exported by one person within a day. Everyone gets one when their account signs in from a new device (needs notification emails; off in the sandbox)
- Strict mode for sensitive data: vendor agreements, allowed hosts, access log, PHI fields hidden until revealed, break-glass emergency access
- Share AI app usage with ProfitPad (Settings > Security, off unless an admin turns it on, never in Strict mode): a copy of what connected AI apps ask and what the CRM answers goes to ProfitPad to improve the MCP; nothing is stored in the CRM
- Idle sign-out, "Sign in as" with a banner and notification
- GDPR tools: erase a contact, export one person's data
- Browser autofill blocked
- Self-hosting from published Docker images with an install script
- Sandbox mode for a public demo install (PCRM_SANDBOX_MODE): anyone who signs in with Google or Microsoft becomes an admin, the provider keys, the Postmark stream IDs, the Send email switch, payments, mailbox, calendar and connection settings are locked by the API, email goes only to the signed-in person's own address, automations cannot send texts and can only email CRM users, Claude and Google Maps have daily limits per person and in all, nothing is indexed by search engines, "Sign in as" is off, a banner on every page shows that the data (sign-in names and emails included) is public and that it is wiped every Sunday, and the install is wiped and refilled with sample data every Sunday at 00:00 UTC
