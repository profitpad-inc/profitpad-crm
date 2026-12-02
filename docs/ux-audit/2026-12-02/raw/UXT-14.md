# UXT-14 Copy editor

Tester: UXT-14. Date: 2026-12-02. Desktop viewport 1440 x 900, light scheme. Tool: built-in browser, own tab, read with page text and page JavaScript. Everything quoted below was read on screen.

## 1. Scores

Metrics that apply to a copy review: 3 Plain language, 5 Consistency, 7 Forgiveness (wording of confirmations and errors).

| Page or flow | 3 Plain language | 5 Consistency | 7 Forgiveness | Reason |
|---|---|---|---|---|
| Sidebar and More menu | 4 | 3 | n/a | Names are short and clear; "Data" groups Automations and Document templates with Users, "Views" sits under Data while "Custom views" is its own group |
| Object tables (16 seen) | 3 | 3 | n/a | Headers clear on core objects; Lists, Views, Booking pages, Card scans and Forms show raw keys, JSON and tokens |
| Record pages (contact, company, deal, quote, invoice, landing page, automation) | 3 | 3 | 3 | Card empty states read well ("No companies yet."); "System 5", "x8", raw code and JSON as properties, "History" versus "Changes" |
| Create contact panel | 3 | 3 | 3 | Good hint "Give a name, an email or a phone."; "--" placeholders, two different error patterns |
| Dialogs (Erase, Discard, What's that?) | 3 | 3 | 4 | Erase dialog is thorough; "Discard it?" with a Cancel button is ambiguous |
| Settings (all 34 pages) | 2 | 2 | 3 | Many pages explain well, but developer jargon (keep(), ai(), S3, .env, PHI, WHERE, scopes), comma paths, mixed date formats and mixed create verbs |
| Error and empty states | 1 | 2 | 2 | Missing record and unknown object show raw developer strings; empty search state is good |
| Public pages (form, booking page) | 3 | 3 | 4 | Clear form errors ("Email is required."); IANA time zone list and a "Label" picker exposed to visitors |

## 2. Measurements

- Pages and dialogs read: 16 object tables, 7 record pages, 34 Settings pages, 1 create panel, 4 dialogs, 2 public pages, 3 error routes, 1 empty search state.
- Create verbs counted across the app: "Create" 14 places, "New" 9 places, "Add" 7 places for the same act of making something new (list in the finding below).
- Date formats seen: 2 ("Dec 2, 2026, 1:48 AM" on tables and record pages; "12/2/2026, 1:48:56 AM" on 3 settings pages).
- Validation message patterns seen: 3 (create panel email, create panel phone, public form).
- House rule 6 (paths with " > "): 2 violations found (Notification emails, Mailboxes); correct use seen on Connections, Meetings, Theme, Knowledge base and the What's that? dialog.
- House rule 7 (associations, never links): no violation for record connections found. "Remove association", "Add company" and "Association labels" are correct. "link" appears only for URLs ("Customer link", "Make link", "Copy link") and for option lists ("any linked dropdown"), which is not about records.
- Console and network were not measured (outside this brief).

## 3. Findings

### Missing record and unknown object show raw developer strings
- Where: https://crm.profitpad.com/objects/contacts/zzzz999999 and https://crm.profitpad.com/objects/nonsense_things
- Steps: 1. Open either URL. 2. Wait for the page.
- Saw: The whole page body reads `contacts record zzzz999999 not found`, and on the second URL `unknown object "nonsense_things"`. The tab title becomes "nonsense_things · ProfitPad CRM". A third URL, https://crm.profitpad.com/some/unknown/route, silently lands on Home with no message.
- Expected: A friendly not-found state with a way back.
- Metric: 3 Plain language
- Severity: major
- Fix: Record: heading "This contact doesn't exist", body "It may have been archived or the link may be wrong.", buttons "Back to Contacts" and "Open the recycle bin". Unknown object or route: heading "We couldn't find that page", body "Check the address, or go back to Home.", button "Go to Home". Tab title "Not found · ProfitPad CRM".
- Effort: S
- Confidence: saw it once

### Lists table shows the raw object key and raw JSON
- Where: https://crm.profitpad.com/objects/lists
- Steps: 1. Open Lists from More > Marketing > Lists. 2. Read the Object and Member columns columns.
- Saw: Object column shows "contacts" in lowercase. Member columns on the list "test" shows `[{"type":"property","property":"owner"},{"type":"property","property":"email"},{"type":"property","property":"phone"},{"type":"property","property":"job_title"}]`.
- Expected: Display names.
- Metric: 3 Plain language
- Severity: major
- Fix: Object: "Contacts". Member columns: "Owner, Email, Phone, Job title". Rename the header "Member columns" to "Columns shown".
- Effort: S
- Confidence: saw it once

### Security log mixes plain events with raw event codes and JSON
- Where: https://crm.profitpad.com/settings/security-log
- Steps: 1. Open Settings > Security log.
- Saw: Event column has "Signed in" and "Settings changed" next to "automation.state_changed" and "automation.published". Details column shows `{"email":"chris.becher@profitpad.com","provider":"google"}`, `automation 0000000001 {"key":"example-qualified-deal-task","state":"on"}` and "setting dropdown_colors", "setting theme_dark".
- Expected: Every event in plain words, details as a short sentence.
- Metric: 3 Plain language
- Severity: major
- Fix: "automation.state_changed" to "Automation turned on"; "automation.published" to "Automation published"; details to "Signed in with Google as chris.becher@profitpad.com", "Example: proposal task for qualified deals turned on", "Theme: dropdown colors", "Theme: dark mode colors". Keep raw JSON behind a "Show raw details" toggle.
- Effort: M
- Confidence: saw it once

### Two date formats in one app
- Where: https://crm.profitpad.com/settings/imports, https://crm.profitpad.com/settings/connected-apps, https://crm.profitpad.com/settings/security-log
- Steps: 1. Open Settings > Imports and exports. 2. Compare with any table, for example /objects/contacts.
- Saw: Settings pages show "12/2/2026, 1:48:56 AM", "11/11/2026, 3:11:35 PM". Tables and record pages show "Nov 30, 2026, 1:48 AM".
- Expected: One format everywhere, no seconds.
- Metric: 5 Consistency
- Severity: major
- Fix: Use "Dec 2, 2026, 1:48 AM" on all three pages ("Dec 2, 2026, 1:48:56 AM" only on the Security log, where seconds matter).
- Effort: S
- Confidence: saw it once

### Quote signing fields must be typed as JSON
- Where: https://crm.profitpad.com/objects/quotes/0000000011
- Steps: 1. Open Quotes, then Quote Q-FC98-000. 2. Read the Signing card.
- Saw: "Fields the customer fills in before signing (JSON)" and "Each field: key (a-z, 0-9, _), label, type (text, email or date), required (true or false). The link can prefill a field with ?key=value." Button "Save fields".
- Expected: A plain field list (Add field, label, type, required switch).
- Metric: 3 Plain language
- Severity: major
- Fix: Until a builder exists, heading "Signing questions", help "Extra questions the customer answers before signing, such as a PO number.", button "Save questions". Move the JSON and the ?key=value note behind "Advanced".
- Effort: M
- Confidence: saw it once

### Three verbs for making something new
- Where: tables (/objects/*), https://crm.profitpad.com/settings/users, /settings/roles, /settings/owner-rotations, /settings/snippets, /settings/option-lists, /settings/association-labels, /settings/objects, /settings/properties, /settings/connections, /settings/currencies, /settings/inbound-webhooks, /settings/embed-domains, /settings/webhooks, /settings/api-keys, /settings/knowledge
- Steps: 1. Read the primary button on each page.
- Saw: "Create contact", "Create object", "Create property", "Create view"; "New role", "New rotation", "New snippet", "New option list", "New label", "New key", "New endpoint", "New article"; "Add a user", "Add connection", "Add source", "Add website", "Add currency", "Add view".
- Expected: One verb for making a new thing.
- Metric: 5 Consistency
- Severity: major
- Fix: Use "Create" plus the noun for anything new: "Create role", "Create rotation", "Create snippet", "Create option list", "Create label", "Create API key", "Create endpoint", "Create article", "Create user", "Create connection", "Create inbound webhook", "Create view tab". Keep "Add" only for attaching something that already exists: "Add website", "Add currency", "Add a person" (to a rotation), "Add company" (association).
- Effort: S
- Confidence: saw it once

### Validation messages follow three different patterns, none says how to fix
- Where: https://crm.profitpad.com/objects/contacts (Create contact panel) and https://crm.profitpad.com/p/form/ (default contact form)
- Steps: 1. Click Create contact. 2. Type "not-an-email" in Email and "abc12" in Phone. 3. Click Create. 4. On the public form, click Submit with every field empty.
- Saw: `Email: "not-an-email" is not a valid email address` (label prefix, quoted value, no period). `Not a valid phone number (this does not look like a phone number)` (says the same thing twice). Public form: "Email is required." Errors on the panel only appear after Create; leaving the field shows nothing.
- Expected: One pattern: what to do, with an example, ending in a period.
- Metric: 7 Forgiveness
- Severity: major
- Fix: "Enter an email address, like name@example.com." / "Enter a phone number using digits, like 613-555-0123." / "Enter an email address." Show them when the field loses focus.
- Effort: S
- Confidence: saw it once

### Automations settings speak in code
- Where: https://crm.profitpad.com/settings/automations
- Steps: 1. Open Settings > Automations.
- Saw: "What keep() picked", "The parts of each step the automation chose to keep, such as ids.", "Every day's runs, with full detail, go to an S3-compatible bucket as gzipped JSON lines before they leave a tier.", "The ai() action in automations uses your own key", "Calls between automations", "record ids".
- Expected: Words an admin understands, technical terms in a secondary line.
- Metric: 3 Plain language
- Severity: major
- Fix: "What keep() picked" to "Values saved by each step"; export text to "Every day, the full run history is copied to your own cloud storage (any S3-compatible bucket) before older detail is cleared."; "The ai() action" to "AI steps in automations"; "Calls between automations" to "How many automations can trigger each other in a row"; "ids" to "IDs".
- Effort: S
- Confidence: saw it once

### Public booking page lists time zones as IANA codes
- Where: https://crm.profitpad.com/p/book/ (Meet with Chris)
- Steps: 1. Open the published booking page. 2. Open "Times are shown in".
- Saw: "America/Toronto", "Africa/Asmera", "America/Argentina/La Rioja" and hundreds more in raw form. The same code appears in https://crm.profitpad.com/settings/calculations ("Time zone America/Toronto").
- Expected: Human names with offsets.
- Metric: 3 Plain language
- Severity: major
- Fix: "Eastern Time, Toronto (GMT-5)", grouped by offset, with the visitor's zone first.
- Effort: M
- Confidence: saw it once

### Public form shows CRM-only "Label" pickers and a generic Submit
- Where: https://crm.profitpad.com/p/form/ (form "default contact form", title "Your info")
- Steps: 1. Open the published form.
- Saw: Next to Email and Phone, a "Label" dropdown with "No label, Work, Personal, Other" and a field placeholder "Label, e.g. Assistant". The button says "Submit". The description under the title reads "test".
- Expected: A visitor sees only what they need to fill in; the button says what happens.
- Metric: 3 Plain language
- Severity: major
- Fix: Hide the label picker on public forms (default to "Work"). Button "Send". Seed description aside, the builder should warn "This text shows to visitors" under the description field.
- Effort: S
- Confidence: saw it once

### Paths through menus written with commas (house rule 6)
- Where: https://crm.profitpad.com/settings/notification-emails and https://crm.profitpad.com/settings/mailboxes
- Steps: 1. Open each page and read the explanation.
- Saw: "add the alias in that user's Gmail settings (Accounts, Send mail as)" and "go to Security, API controls, Domain-wide delegation".
- Expected: " > " between steps.
- Metric: 5 Consistency
- Severity: minor
- Fix: "(Accounts > Send mail as)" and "go to Security > API controls > Domain-wide delegation".
- Effort: S
- Confidence: saw it once

### Raw internal values shown as table data
- Where: https://crm.profitpad.com/objects/views, /objects/booking_pages, /objects/card_scans, /objects/quotes, /objects/forms, /objects/object_events
- Steps: 1. Open each table.
- Saw: Views "Icon" column: "chart-line", "contact". Booking pages "Public key": "C-H1baJ-0iwsIJzGZ6LNvQ". Forms "Public key": "0cTnwI0ybMnqWwSQDc_0LA", plus a column named "HTML". Card scans "Model": "claude-haiku-5-5", Reader "Tesseract (this server)" while Settings > Card scanner says "Tesseract on this server". Object events "Event key": "viewed_pricing.fc98".
- Expected: Icons drawn as icons, tokens hidden by default.
- Metric: 3 Plain language
- Severity: minor
- Fix: Draw the icon in the Icon column; rename "Public key" to "Public link" and show "Copy link"; "claude-haiku-5-5" to "Claude Haiku 5.5"; use "Tesseract (on this server)" in both places; hide "HTML" and "Event key" columns from the default view.
- Effort: S
- Confidence: saw it once

### Units in column labels, different units on the public page
- Where: https://crm.profitpad.com/objects/booking_pages and https://crm.profitpad.com/p/book/
- Steps: 1. Read the Booking pages table headers. 2. Open the public page.
- Saw: "Duration (minutes)" and "Start times every (minutes)" with values "30" and "15". Public page shows "30 min or 1 hr".
- Expected: Units in the value, not the label.
- Metric: 5 Consistency
- Severity: minor
- Fix: Headers "Duration" and "Start times every", values "30 min" and "15 min".
- Effort: S
- Confidence: saw it once

### Create panel: "--" placeholders and accessible names
- Where: https://crm.profitpad.com/objects/contacts (Create contact)
- Steps: 1. Click Create contact. 2. Look at First name, Last name, Job title.
- Saw: Placeholder "--" in each, and screen readers get the name "--" (find tool lists `textbox "--"` three times). "--" is also the app's empty-value marker, so an empty field looks filled.
- Expected: Empty fields that are labelled.
- Metric: 3 Plain language
- Severity: minor
- Fix: No placeholder (or "e.g. Jordan", "e.g. Lee", "e.g. Office manager"); tie each label to its input so the accessible name is "First name".
- Effort: S
- Confidence: saw it once

### Phone placeholder is a US toll-free number with a Canadian flag
- Where: https://crm.profitpad.com/objects/contacts (Create contact)
- Steps: 1. Click Create contact. 2. Look at Phone.
- Saw: Flag "🇨🇦" and placeholder "888-234-5678 ext9".
- Expected: A local-looking example, correctly spaced.
- Metric: 3 Plain language
- Severity: polish
- Fix: "613-555-0123 ext. 9".
- Effort: S
- Confidence: saw it once

### "Discard it?" dialog: vague title and a Cancel that keeps editing
- Where: https://crm.profitpad.com/objects/contacts
- Steps: 1. Click Create contact. 2. Type a first name. 3. Click Cancel.
- Saw: Title "Discard it?", body "The contact you started is not created yet.", buttons "Cancel" and "Discard". Cancel here means "do not cancel".
- Expected: A title naming the thing and a button that names the safe choice.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Title "Discard this contact?", body "You haven't created it yet, so what you typed will be lost.", buttons "Keep editing" and "Discard".
- Effort: S
- Confidence: saw it once

### Erase dialog: two names for one download, a counted list that repeats itself
- Where: https://crm.profitpad.com/objects/contacts/000000000b
- Steps: 1. Open contact Rachel Skye. 2. Record actions > Erase this person. 3. Read, then Cancel.
- Saw: Menu item "Download personal data" but dialog link "Download their data first". List reads "The contact and 2 email addresses, with its change history", then "1 card scan", "1 contact", "2 files", so "contact" is listed twice and "its" refers to a person.
- Expected: Same name for the same action; one line per thing.
- Metric: 5 Consistency
- Severity: minor
- Fix: Link "Download personal data first". List: "This contact, its 2 email addresses and its history", "1 card scan", "2 files" (drop "1 contact").
- Effort: S
- Confidence: saw it once

### Record history has three names
- Where: https://crm.profitpad.com/objects/contacts/000000000b and https://crm.profitpad.com/settings/knowledge
- Steps: 1. Hover the clock icon on any property. 2. Look at the activity tabs.
- Saw: Property tooltip "History" (aria "History of Name"), activity tab "Changes", erase dialog "change history", Knowledge base article button "History".
- Expected: One word.
- Metric: 5 Consistency
- Severity: minor
- Fix: Use "History" everywhere: tab "History", dialog "its history".
- Effort: S
- Confidence: saw it once

### "Internal name" versus "API name", and a double period
- Where: https://crm.profitpad.com/settings/objects, /settings/properties, /settings/snippets
- Steps: 1. Read the column header on Objects and Properties. 2. Read the Snippets explanation.
- Saw: Column "Internal name" on Objects and Properties. Snippets: "Any property's API name works after r. or me.." (two periods).
- Expected: One term, clean punctuation.
- Metric: 5 Consistency
- Severity: minor
- Fix: Use "Internal name" everywhere: "Any property's internal name works after r. or me. (see Settings > Properties)."
- Effort: S
- Confidence: saw it once

### British and American spelling mixed
- Where: https://crm.profitpad.com/settings/theme and https://crm.profitpad.com/settings/option-lists
- Steps: 1. Read the Theme page and the Option lists explanation.
- Saw: "The logo and colours apply", "Portal colours", "Default dropdown colours", "The 16 colours", "recolouring", but the colour list on the same page says "Gray" (American), and the Security log shows the setting key "dropdown_colors".
- Expected: One spelling standard.
- Metric: 5 Consistency
- Severity: minor
- Fix: Pick American (matches "Gray" and the data keys): "colors", "Workspace colors", "Default dropdown colors", "The 16 colors", "recoloring".
- Effort: S
- Confidence: saw it once

### Two names for one-to-one email
- Where: https://crm.profitpad.com/settings/email and https://crm.profitpad.com/settings/security
- Steps: 1. Read Postmark Email. 2. Read Security > Outside services.
- Saw: Postmark page: "one-to-one email (tests, sign-in links, notices) on its transactional stream", "One-to-one from name". Security page: "Marketing and one-off emails".
- Expected: One term.
- Metric: 5 Consistency
- Severity: minor
- Fix: Security row "Marketing and one-to-one email".
- Effort: S
- Confidence: saw it once

### Settings menu: vendor name and a section that repeats itself
- Where: https://crm.profitpad.com/settings
- Steps: 1. Read the settings sidebar.
- Saw: Item "Postmark Email" (vendor name, capital E) between "Connections" and "Notification emails". Group "Security" contains an item "Security". Group "Your account" contains "Account".
- Expected: Names by what the page does.
- Metric: 3 Plain language
- Severity: minor
- Fix: "Postmark Email" to "Email sending"; item "Security" to "Security and compliance"; "Account" to "Profile".
- Effort: S
- Confidence: saw it once

### "In your own time." under Next run
- Where: https://crm.profitpad.com/settings/calculations
- Steps: 1. Read the Nightly recompute block.
- Saw: "Next run" followed by "In your own time." then "Dec 2, 2026, 3:00 AM". "In your own time" reads as "whenever you like".
- Expected: Say it is shown in the user's time zone.
- Metric: 3 Plain language
- Severity: minor
- Fix: "Shown in your time zone." Also "Nightly recompute" to "Nightly recalculation".
- Effort: S
- Confidence: saw it once

### Role names and descriptions: mixed case, mixed verbs, truncated
- Where: https://crm.profitpad.com/settings/roles
- Steps: 1. Open Settings > Roles.
- Saw: "Super Admin", "View Only" (title case) beside "Standard". "View Only: Can view every object and record, but cannot create, edit or delete anything" versus "Standard: Can read and edit every object, but" (cut off mid-sentence in the list). "Open any PHI file: every file marked Contains PHI" (PHI never spelled out).
- Expected: Sentence case, one verb, full text or an ellipsis.
- Metric: 5 Consistency
- Severity: minor
- Fix: "Super admin", "View only", "Standard". Use "view" in both descriptions. End truncated lines with "…" and show the rest on hover. "Open any file marked as health information (PHI)".
- Effort: S
- Confidence: saw it once

### Security page assumes a server admin's vocabulary
- Where: https://crm.profitpad.com/settings/security
- Steps: 1. Open Settings > Security.
- Saw: "the server admin adds PCRM_STRICT_MODE=1 to the install settings (.env) and restarts the CRM", "Files not marked as PHI", "26 Mark all as PHI", rows of "Confirm agreement" without naming the agreement.
- Expected: Plain words first, technical step second.
- Metric: 3 Plain language
- Severity: minor
- Fix: "Strict mode is turned on by whoever runs your server. Send them this line: PCRM_STRICT_MODE=1". Heading "26 files not marked as health information (PHI)", button "Mark all 26 as PHI". Button "Confirm we signed a BAA" (or the agreement's real name).
- Effort: S
- Confidence: saw it once

### "What is an MCP?" dialog: grammar and tone
- Where: https://crm.profitpad.com/objects/landing_pages (also /objects/views)
- Steps: 1. Click "What's that?" in the banner.
- Saw: Heading "What is an MCP?"; "Builders are clunky, annoying to use and restrictive, and they only do what their buttons allow."; "With the MCP you get unlimited customization". Banner: "We recommend building and changing landing pages by asking your AI through the CRM's MCP connection."
- Expected: Correct article, confident but neutral tone.
- Metric: 3 Plain language
- Severity: minor
- Fix: "What is MCP?"; "Drag-and-drop builders only do what their buttons allow."; "With MCP you can build any layout you describe." Banner: "Tip: build and change landing pages by asking your AI assistant. What's that?"
- Effort: S
- Confidence: saw it once

### "Imports and exports" page lists only imports
- Where: https://crm.profitpad.com/settings/imports
- Steps: 1. Open Settings > Imports and exports.
- Saw: Intro "Every import and export, newest first. Click an import to see the rows it skipped." The page shows only an "Imports" table; no exports section is present. Source column says "Pasted rows or API".
- Expected: Either show exports or rename.
- Metric: 3 Plain language
- Severity: minor
- Fix: Add an "Exports" table, or rename the page "Imports" with intro "Every import, newest first."
- Effort: S
- Confidence: saw it once

### Automation record page exposes code and a "Handoff" tab
- Where: https://crm.profitpad.com/objects/automations/0000000001
- Steps: 1. Open the automation "Example: proposal task for qualified deals".
- Saw: Properties "Draft code", "Published code", "Draft queries {}", "Draft settings {"triggers":[...]...}" as raw text; tab "Handoff"; button tooltip "Runs the draft as you; writes are only reported"; "Paused because --".
- Expected: Plain summary first, code in its own tab.
- Metric: 3 Plain language
- Severity: minor
- Fix: Hide code and JSON properties from "About this automation" (they live in the Code tab). Tab "Handoff" to "Notes for AI". Tooltip "Runs the draft as you without saving any changes."
- Effort: S
- Confidence: saw it once

### Activity text shows an internal source key
- Where: https://crm.profitpad.com/objects/deals/000004940a (also companies and invoices)
- Steps: 1. Open any seed deal and read the Created entry.
- Saw: "This deal was created by Chris Becher through the API (sample-data-reseed)."
- Expected: Human source name.
- Metric: 3 Plain language
- Severity: polish
- Fix: "Created by Chris Becher through the API (sample data)." Show the raw key only on hover.
- Effort: S
- Confidence: saw it once

### "4 Line items" and "x8"
- Where: https://crm.profitpad.com/objects/quotes and https://crm.profitpad.com/objects/deals/000004940a
- Steps: 1. Read the Line items column on Quotes. 2. Read the Line items card on a deal.
- Saw: "4 Line items", "2 Line items" (capital L mid-phrase). Card shows "Switch XL", "x8", "$5,363.04".
- Expected: Sentence case and a real multiplication sign or a word.
- Metric: 5 Consistency
- Severity: polish
- Fix: "4 line items"; "× 8" or "Qty 8".
- Effort: S
- Confidence: saw it once

### "Built in" versus "Built-in"
- Where: https://crm.profitpad.com/settings/objects, /settings/properties, /settings/association-labels, /settings/connections
- Steps: 1. Read the Source column on Objects and Properties. 2. Read Association labels and Connections.
- Saw: "Built in" on Objects and Properties; "Team Built-in" on Association labels; heading "Built-in services" on Connections.
- Fix: "Built-in" everywhere.
- Metric: 5 Consistency
- Severity: polish
- Expected: One spelling.
- Effort: S
- Confidence: saw it once

### Address labels: mixed capitals
- Where: https://crm.profitpad.com/objects/contacts/000000000b and https://crm.profitpad.com/objects/companies/0000030d5b
- Steps: 1. Read the address properties.
- Saw: "Street 1", "State/Province", "Zip/Postal Code".
- Fix: "ZIP/postal code" and "State/province" (sentence case like every other label).
- Metric: 5 Consistency
- Severity: polish
- Expected: Sentence case.
- Effort: S
- Confidence: saw it once

### Country names spelled two ways
- Where: https://crm.profitpad.com/settings/option-lists and https://crm.profitpad.com/p/form/
- Steps: 1. Read the Countries option list. 2. Open the phone country picker on the public form.
- Saw: Option list "Antigua and Barbuda"; phone picker "Antigua & Barbuda", "Bosnia & Herzegovina". Option list description "Countries by their 2 letter ISO codes."
- Fix: Use "and" in both lists; "Countries, by their two-letter ISO codes."
- Metric: 5 Consistency
- Severity: polish
- Expected: One spelling per country.
- Effort: S
- Confidence: saw it once

### "login page" versus "sign in"
- Where: https://crm.profitpad.com/settings/theme
- Steps: 1. Read the Logo help text.
- Saw: "Shown in the sidebar, the browser tab, the phone header and the login page." Everywhere else says "sign in" and "Sign out" (Account page, Users page, Notification emails).
- Fix: "the sign-in page".
- Metric: 5 Consistency
- Severity: polish
- Expected: One term.
- Effort: S
- Confidence: saw it once

### Owner rotations jargon and a stray space
- Where: https://crm.profitpad.com/settings/owner-rotations
- Steps: 1. Open Settings > Owner rotations.
- Saw: "Round robins that give new records an owner in turn." and "n8n, the API and AI (Claude, ChatGPT, Gemini, etc.) use one". The button text is " Add a person" with a leading space.
- Fix: "Owner rotations give new records to people in turn, so work is shared evenly." "Add a person" with no leading space.
- Metric: 3 Plain language
- Severity: polish
- Expected: Plain intro.
- Effort: S
- Confidence: saw it once

## 4. Already great

- Empty association cards: "No companies yet.", "No deals yet.", "No tickets yet." Short, calm, consistent.
- Empty search state on tables: "No contacts match "zzqxnomatch"" plus "The search looks at name, first name, last name, email, phone." and "Clear search". This is the best empty state in the app; use it as the pattern.
- The create button's disabled tooltip repeats the hint "Give a name, an email or a phone.", so the reason is always visible.
- The Erase dialog is honest and complete: what is wiped, what is kept (a hash), the security log entry, backups, and a typed "ERASE" confirm with the button "Erase for good".
- Public form errors "Email is required." are clear and tied to each field.
- Property tooltips and aria labels name the field: "History of Phone", "Copy Email", "Edit owner".
- House rule 7 holds: "Remove association", "Association labels", "Add company" and "Add deal" on cards.
- Most settings pages open with a one-paragraph explanation of what the page controls, and use "Settings > Mailboxes" style paths.

## 5. Big ideas

1. Write a one-page voice and wording guide (see "Proposed wording rules" below) and run every string through it; most findings here are one-line fixes once the rules exist.
2. Give every raw value a display layer: object keys, icon names, model IDs, time zones, event codes and JSON should never reach a table cell or a public page. Raw values belong behind "Show raw" toggles.
3. Split admin explanations into two tiers: one plain sentence for everyone, then a collapsed "Technical details" block for keys, scopes, .env lines and code calls.
4. One not-found page and one error component used everywhere, with a heading, one sentence and a way back.
5. A glossary popover on the handful of unavoidable terms (association, view tab, custom view, PHI, MCP), opened from a dotted underline wherever the term appears.

## 6. Not covered

- Toasts after saving and deleting (I created nothing that saved, by design).
- Email composer, snippets in use, templates editor, form builder, email campaign editor and booking page editor copy (other testers own these flows).
- Phone and tablet wording (truncation at small widths).
- Dark mode wording of contrast-related labels.
- The column options menu, view options menu and filter picker were not opened, to avoid changing shared view tabs.
- Public quote, invoice and landing pages: no seed quote or invoice had a customer link ("No link yet."), and I did not open /p/page/ for the landing pages.

## 7. Cleanup

- Typed a contact "UXT-14 Copy" into the Create contact panel to trigger validation, then pressed Cancel and Discard. Nothing was created.
- Opened the Erase dialog on Rachel Skye and pressed Cancel. Nothing changed.
- Pressed Submit on the empty public form; it was blocked by validation, so no submission was made.
- No filters, sorts or columns were changed. Tab tab-16 closed.

## Terms table

| Thing | Names seen, and where | Keep |
|---|---|---|
| Making a new thing | "Create" (tables, Objects, Properties, Create view), "New" (Roles, Owner rotations, Snippets, Option lists, Association labels, API keys, Webhooks, Knowledge base), "Add" (Users "Add a user", Connections, Inbound webhooks "Add source", Embed domains "Add website", Currencies, "Add view") | "Create" for new; "Add" only to attach existing things |
| Removing a record | "Archive" (record menu), "recycle bin" (dialog), "archived" (table), "Delete" (Knowledge base articles, "Delete role"), "Erase" (GDPR) | "Archive" for reversible, "Delete permanently" for irreversible, "Erase" only for GDPR |
| A record's change log | "History" (property tooltip, Knowledge base), "Changes" (activity tab), "change history" (Erase dialog) | "History" |
| A field on a record | "property" (Settings > Properties, "Create property"), "field" (Properties intro "Properties are the fields stored", filter picker, signing "Fields the customer fills in") | "Property" in the CRM; "question" or "field" only on public forms |
| A property's code name | "Internal name" (Objects, Properties), "API name" (Snippets), "Key" (Automation, "Event key" on Object events) | "Internal name" |
| A dropdown value | "choice" (Option lists "Choices", Theme "giving a dropdown choice a colour"), "option" ("Option lists", "New option list") | "Option" |
| Saved table tab | "view" ("All contacts" tab, "Add view", "View options"), also a custom page ("Create view" on /objects/views, sitting next to "Add view") | "Table tab" for the tab, "Custom view" for the page |
| Workspace | "portal" (Account "in this portal", Theme "Portal colours"), "workspace" (Settings group "Workspace"), "CRM" (most text) | "Workspace" |
| Public URL of a record | "Customer link" (quote, invoice), "Page address" (quote, invoice, forms, views, landing pages), "Public key" (quotes, forms, booking pages tables), "Copy link" (landing page), "random link" | "Public link" for the shareable URL, "Page address" for the custom slug |
| Customer link state | "Live" (quote), "Hidden" (invoice), "Published" (forms, landing pages, views), "Draft" | "Published" and "Not published" |
| Sign in | "Sign in", "Sign out", "signed in" (Account, Users), "login page" (Theme), page "Log in to ProfitPad CRM" (from brief) | "Sign in" |
| Email to one person | "one-to-one email", "transactional stream" (Postmark Email), "one-off emails" (Security), "notices" | "One-to-one email" |
| Allowed sites | "Embed domains" (menu and title), "Allowed websites", "Add website", "No websites yet" (same page), "Allowed domains" (Security) | "Allowed websites" |
| Built-in source | "Built in" (Objects, Properties), "Built-in" (Association labels, Connections) | "Built-in" |
| Automation run record | "Runs" (automation tab), "Execution history" (Settings > Automations), "Download history", "active runs" | "Run history" |
| Status of a setup item | "Ready" (Postmark), "Working" (Mailboxes), "Running" (Owner rotations), "Saved", "Added.", "On." (Postmark checklist), "Set up" (Security) | "Connected", "Not connected", "Needs attention" |
| Empty value | "--" (tables, record pages, create panel placeholders), "None" (Lifecycle stage in create panel, Association label limits), "No label" | "--" for empty values in tables, "None" only as a choosable option |
| Time zone | "America/Toronto" (Calculations, public booking page), "your own time" (Calculations) | "Eastern Time (Toronto)" |
| Contact's file download | "Download personal data" (record menu), "Download their data first" (Erase dialog) | "Download personal data" |
| AI connection | "MCP connection", "MCP server", "MCP client", "an MCP", "the MCP" (banners, dialog, Connected apps), "AI agents", "your AI", "an admin's AI" | "AI assistant" in UI copy; "MCP" only in the technical line |
| Roles naming | "Super Admin", "View Only", "Standard", "Admin" (Account "Access") | Sentence case: "Super admin", "View only", "Standard" |
| Already reported by others (folded in) | "Theme" versus "Appearance"; "Status" and "State" on Automations; "Quote sent"/"Invoice opened" for Publish; "Incoming" versus "Inbound"; "system:calculation"; "Duration (seconds)"; "Settings → Email"; "Connect a Outlook calendar"; "The selected form are archived" | As proposed by earlier testers |

## Proposed wording rules

**Capitalization**
- Sentence case for everything: page titles, buttons, menu items, column headers, property labels, role names, tabs. "Create contact", "Job title", "View only", "ZIP/postal code".
- Proper nouns keep their capitals (Google Workspace, Stripe, Claude). Acronyms all caps: ID, IDs, API, URL, PHI.
- No title case on settings items: "Email sending", not "Postmark Email".

**Button verbs**
- Name the action and, when not obvious, the object: "Create contact", "Save role", "Discard", "Keep editing".
- "Create" for something new, "Add" for attaching something that exists, "Remove" for detaching, "Archive" for reversible removal, "Delete permanently" for irreversible removal.
- Never "OK", "Submit", "Yes" or a bare "Cancel" in a confirm that is itself about cancelling. On public forms use "Send" (or the form's purpose: "Request a demo").
- Save buttons: "Save" when only one form is on the page; "Save <thing>" when several are.

**Error messages**
- Pattern: what to do, with an example if useful, ending with a period. "Enter an email address, like name@example.com."
- Never quote the user's bad input, never prefix with the label (the error sits under the field), never blame ("invalid", "not valid", "you failed").
- System errors: what happened plus a way out. "This contact doesn't exist. It may have been archived." + "Back to Contacts". Never show raw keys, IDs or code paths.

**Empty states**
- Pattern: "No <things> yet." + one sentence saying what fills it + one button. Example: "No API keys yet. Create a key to let a script use the CRM as one of your users." + "Create API key".
- For no search results follow the table pattern already in the app: "No contacts match "x"." + what was searched + "Clear search".

**Paths and associations**
- Menu paths with " > ": "Settings > Connected apps", including paths in other products ("Security > API controls > Domain-wide delegation").
- Connections between records are "associations". "Link" only means a URL.

**Dates, times and numbers**
- Date and time: "Dec 2, 2026, 1:48 AM". Date only: "Dec 2, 2026". Add seconds only in the Security log. Never "12/2/2026".
- Time zones by human name with offset: "Eastern Time (GMT-5)".
- Durations with units in the value: "30 min", "1 hr", "15 min". No units in headers.
- Money: "$5,363.04" with the currency code in its own column only when a table mixes currencies.
- Quantities: "× 8" or "Qty 8"; counts in words below ten in prose ("two-letter codes", "three associations away"), digits in tables.

**Spelling and punctuation**
- American English: color, recoloring, gray.
- "Built-in", "sign-in page", "one-to-one", "two-letter".
- Commas instead of em dashes. One period at the end of a sentence, never two.
