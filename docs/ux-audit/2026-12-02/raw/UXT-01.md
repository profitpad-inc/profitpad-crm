# UXT-01 First-day new hire: report

Tested at 1440 by 900, light scheme, signed in as the seed admin. Other testers were working in the same browser and workspace at the same time, so record counts moved while I worked (contacts went 108, 109, 121, 122) and view tabs carrying other testers' tags appeared on the Contacts table. The sidebar I judged is this user's personal menu (Settings > Navigation menus showed "My menu (just me)"), so menu contents may differ for other users.

## 1. Scores

| Page or flow | 1 Orientation | 2 Findability | 3 Plain language | 4 Visual hierarchy | 10 Delight | One-line reason |
|---|---|---|---|---|---|---|
| Home `/` | 4 | 2 | 3 | 2 | 2 | Clear greeting, but it is only a list of 9 object counts pinned to the left with a large empty area, no work for today |
| Sidebar (collapsed and expanded) | 3 | 3 | 3 | 4 | 3 | Calm and tidy, but two identical icons, truncated labels, and no highlight when you are on a page from More |
| More menu | 4 | 3 | 2 | 4 | 3 | Good two-pane grouping, but admin plumbing ("Object event occurrences") sits beside everyday items and there is no Settings, Import or archive entry |
| Search palette | 4 | 2 | 3 | 4 | 2 | Fast and clean for records, but finds no pages, settings or actions, no typo tolerance, arrow keys do nothing |
| Object tables (33 visited) | 4 | 4 | 3 | 4 | 3 | One consistent template with clear title, count and Create button; several tables expose technical columns |
| Filters panel (deals by stage) | 4 | 3 | 3 | 4 | 3 | Works and keeps the URL, but 5 clicks for the most common sales question and no board view |
| Contact record page | 5 | 4 | 4 | 4 | 4 | Three-column layout reads at a glance; quick actions and association cards are obvious |
| Automation record page | 3 | 3 | 2 | 3 | 3 | Flowchart is nice, but two breadcrumbs, raw code in the properties column, "Status" and "State" side by side |
| Custom views (Reporting, Contacts with metrics, Closed won by week) | 3 | 3 | 3 | 3 | 2 | Useful content, but painted late and in pieces, softer text, overlapping chart labels, page title differs from menu label |
| Settings (Account, Theme, Properties, Imports and exports, Automations, Calendars, Navigation menus) | 5 | 3 | 3 | 5 | 4 | Best area of the app: grouped menu, one-line explanation on every page; a few items hide in unexpected places |
| Import dialog | 5 | 4 | 5 | 5 | 4 | Drop a file or paste rows, with an example and a "Past imports" link |
| Card scanner `/scan` | 3 | 2 | 4 | 4 | 4 | Clear and friendly, but reached only from a button on Contacts and nothing in the sidebar lights up |

Other metrics touched: 6 Feedback 4 (table search and filters update at once, counts update); 8 Speed for regulars 2 (palette is records only, no "?" help, no "/" shortcut, arrow keys dead in palette); 9 Craft 4 (Inter, even spacing, visible focus ring); 11 Accessibility 3 (placeholder contrast below 4.5, otherwise strong).

Five-second test results: passed on Home, every object table, contact record, Settings pages, Import dialog, Card scanner, Mentions popover. Failed or slow on: Object events, Object event occurrences, Marketing event participations, Line items, Comments, Card scans (I could not say why I would open them), Views (the word "view" means two things on that page), Automation settings ("What keep() picked"), Reporting view on first paint (empty chart frames).

## 2. Measurements

**Navigation timing**
- First load of `/`: responseStart 16 ms, domContentLoadedEventEnd 55 ms, loadEventEnd 57 ms.
- Hard load of `/objects/contacts`: responseStart 10 ms, DCL 23 ms, load 24 ms.
- In-app click Home to Contacts until 100 rows were in the table: 191 ms. Contacts to Deals: 82 ms.
- Custom views: Reporting showed chart frames with no bars at about 3 s after a hard load, and on a second hard load showed blank chart cards and nothing below them at about 5 s, complete at about 9 s. Contacts with metrics showed 3 and a half rows at about 3 s, complete by about 5 s. Closed won by week, opened by a sidebar click, was complete within about 1 s. Five testers shared the browser, so these may be inflated.

**Errors**
- Failed requests (4xx or 5xx): none in the last 200 requests inspected. One aborted live-updates request (`/v1/live/records`, net::ERR_ABORTED) when leaving a record page, which looks like normal cancellation.
- Console: 8 errors, all "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set." They were logged from an earlier page load; I could not tie them to one page.

**Overflow**: none at 1440 on Home and Contacts (`scrollWidth > clientWidth` false). Home content block is 896 px wide inside a 1240 px main area.

**Contrast (light scheme)**
| Text | Color on background | Ratio |
|---|---|---|
| Body and headings | rgb(11,18,32) on white | 18.72 |
| Muted text (date, hint, record count, table headers, 12.5 to 14 px) | rgb(71,84,103) on white | 7.69 |
| Sidebar item | rgb(241,245,249) on rgb(15,23,42) | 16.3 |
| Primary button | white on rgb(29,78,216) | 6.7 |
| Table search placeholder | rgb(117,117,117) on rgb(238,241,245) | 4.07 (below 4.5) |

**House rules seen**: no native `select` on Contacts (count 0); table search kept text in the URL (`?s=grace+dij`); filters kept in `?filters=`; archived toggle in `&status=archived`; Create button in the create panel was greyed until typing; Settings pages write paths with " > " ("Settings > Account", "Settings > Connected apps").

**Ten finding tasks (clicks from Home, wrong turns)**

| # | Task | Path I took | Clicks | Shortest possible | Wrong turns |
|---|---|---|---|---|---|
| 1 | A specific contact by name | Cmd+K, type "dijk", click result | 1 click plus typing | same | 0 (but a misspelling "dijkstar" gave "No matches.") |
| 2 | All deals in one stage | Deals, Filters, Add filter, type "stage" and Enter, value box, Qualified | 5 plus typing | 5 (no board, no stage shortcut) | 0 |
| 3 | Add a new property to contacts | Avatar (Settings), Properties, Create property | 3 | 3 | 1 (looked in Edit columns on the Contacts table first, no link there) |
| 4 | Change the theme | Avatar, then "Appearance" on Account for light or dark; "Theme" in Workspace is brand colours | 2 | 2 | 1 (opened Theme first, expecting light or dark) |
| 5 | My email signature | Avatar, scroll to the bottom of Account | 1 plus a long scroll | 1 | 1 (scanned the Settings menu for "Signature", then Mailboxes and Snippets, before scrolling) |
| 6 | Recycle bin | Any table, the ⋮ button, "View archived deals only" | 2 per object | 2 | 2 (looked in More and in Settings; nothing is called recycle bin, trash or deleted) |
| 7 | Import contacts from a file | Contacts, Import | 2 | 2 | 0 (Settings > Imports and exports is only a history, see finding) |
| 8 | List of automations | Sidebar, Automations | 1 | 1 | 0 |
| 9 | Connect a calendar | Avatar, Calendars | 2 | 2 | 0 |
| 10 | Keyboard shortcuts or search palette | Cmd+K hint on Home, Search in sidebar | 0 to 1 | same | 0 for the palette; no shortcut list found ("?" and "/" do nothing) |

## 3. Findings

### Search palette cannot be driven with arrow keys and Enter
- Where: https://crm.profitpad.com/ (palette opened from any page)
- Steps: 1. Load Home. 2. Click "Search" in the sidebar. 3. Type "grace". 4. Press ArrowDown once, then Enter. 5. Press ArrowDown twice more. 6. Press Tab, then Enter.
- Saw: Four results listed under "Contacts 4". After ArrowDown no row was highlighted and Enter did nothing; the URL stayed "/". Two more ArrowDown presses, still no highlight. Tab moved a focus ring onto "Grace Dijkstra" and Enter then opened the record. The first result is not preselected either.
- Expected: First result preselected, arrows move the highlight, Enter opens it, as in every modern command palette.
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Preselect the first result, handle ArrowUp, ArrowDown, Home, End and Enter on the input, and scroll the highlighted row into view.
- Effort: S
- Confidence: saw it myself twice (keys were sent by the browser tool; Enter did work in the filter property picker in the same session, so the tool does deliver keys)

### Search palette finds records only, so a new hire cannot use it to get anywhere
- Where: https://crm.profitpad.com/objects/contacts and https://crm.profitpad.com/
- Steps: 1. Press Cmd+K. 2. Type "theme". 3. Replace with "settings". 4. Replace with "import". 5. Replace with "automations". 6. Replace with "dijkstar".
- Saw: "No matches." for all five. The placeholder is "Search records" and the Home hint says "Press ⌘ K to search every record."
- Expected: The palette is the natural "where is X" tool on day one. Typing "theme", "signature", "import" or an object name should offer the page or action, and a one-letter transposition should still find Dijkstra.
- Metric: 2 Findability
- Severity: major
- Fix: Add a "Go to" group (every menu item, every Settings page, sections inside Account such as Email signature) and an "Actions" group (Create contact, Import contacts). Add fuzzy matching. Change "No matches." to something helpful, for example "No records match. Try fewer letters."
- Effort: M
- Confidence: saw it myself twice

### Home is a list of object counts, not a place to start the day
- Where: https://crm.profitpad.com/
- Steps: 1. Load Home at 1440 wide.
- Saw: "Wednesday, December 2", "Welcome back, Chris", "Press ⌘ K to search every record.", then "Your objects" with nine rows (Contacts, Companies, Deals, Tasks, Users, Landing pages, Email campaigns, Email templates, Automations) each with a count. The rows repeat the sidebar one for one. The block is 896 px wide and left aligned inside a 1240 px area, so about a third of the width and more than half the height are empty.
- Expected: A landing page that answers "what should I do now": my tasks due today, my open deals, recent records I touched, unread mentions, and for a first day a short "get started" strip.
- Metric: 4 Visual hierarchy (also 10 Delight)
- Severity: major
- Fix: Keep the greeting, then add "Your tasks today", "Recently viewed", "Your open deals" and "Mentions" cards across the full width, and move object counts to a slim row. Show a dismissible first-run card with three links (import contacts, connect calendar, set signature).
- Effort: M
- Confidence: saw it myself twice

### Nothing in the sidebar is highlighted when you are on a page from the More menu
- Where: https://crm.profitpad.com/objects/tickets (also https://crm.profitpad.com/scan)
- Steps: 1. Open More > CRM > Tickets, or load the URL. 2. Look at the sidebar.
- Saw: No sidebar item has the selected style, including "More". On Automations the "Automations" item is highlighted as expected.
- Expected: "More" shows as selected (and the item is marked inside the More panel), so I can see where I am and how I got there.
- Metric: 1 Orientation
- Severity: minor
- Fix: Mark "More" as active when the current page lives inside it, and mark the item inside the flyout. For `/scan`, mark Contacts or add a breadcrumb.
- Effort: S
- Confidence: saw it myself twice

### Custom views paint late and in pieces
- Where: https://crm.profitpad.com/view/#reporting and https://crm.profitpad.com/view/#contacts-metrics
- Steps: 1. Load the Reporting URL. 2. Look at the page at about 3 s, 5 s and 9 s. 3. Load the Contacts with metrics URL and look at about 3 s and 5 s.
- Saw: Reporting at about 3 s: both charts showed axes and gridlines with no bars. On a second load at about 5 s: "Won by month" and "Open deals by stage" cards were blank and the page ended there, with the "Biggest open deals" table missing; at about 9 s everything was drawn. Contacts with metrics at about 3 s: the table was cut off after 3 and a half rows with white space below; complete at about 5 s. No spinner or skeleton at any point.
- Expected: A spinner or skeleton until data arrives (house rule 4), then the whole page at once.
- Metric: 6 Feedback
- Severity: minor
- Fix: Show the app's Loading spinner over the view until its queries settle, and size the frame once.
- Effort: M
- Confidence: saw it myself twice (the browser was shared by five testers, so absolute times may be inflated)

### "View" means two different things, and both appear on one page
- Where: https://crm.profitpad.com/objects/views
- Steps: 1. Open More > Data > Views.
- Saw: Page title "Views", a tab named "All views", a tab button "Add view" (which opens a dialog titled "New view" that says "The new view starts with the current columns and sort, and only you can see it."), and a primary button "Create view" (which makes a custom page). More also has a group named "Custom views".
- Expected: One term per thing.
- Metric: 3 Plain language
- Severity: major
- Fix: Keep "view" for saved table tabs, and call the custom pages "Pages" or "Dashboards" everywhere (menu group, object name, Create button). Or rename table tabs to "Saved filters" or "Tabs".
- Effort: M
- Confidence: saw it myself once

### No recycle bin by any name a new person would guess
- Where: https://crm.profitpad.com/objects/deals
- Steps: 1. Look through the sidebar, the More menu and the Settings menu for recycle bin, trash, deleted or archive. 2. On a table, click the ⋮ button to the right of "Edit columns".
- Saw: Nothing in any menu. The ⋮ menu holds a single item, "View archived deals only". Choosing it adds an "Archived only" chip and `&status=archived` to the URL. With a stage filter still on, the empty state read "No archived deals match these filters", "One filter is on for this view.", "Edit filters".
- Expected: A findable place for removed records, and wording that tells me whether "archived" means deleted.
- Metric: 2 Findability
- Severity: major
- Fix: Add "Archived records" (or "Recycle bin") to More > Data or as a visible table tab. Replace the one-item ⋮ menu with a labelled toggle "Show archived". Say in the delete confirmation where the record goes.
- Effort: S
- Confidence: saw it myself once

### Email signature is at the bottom of Account with no menu entry
- Where: https://crm.profitpad.com/settings
- Steps: 1. Click the avatar. 2. Scan the Settings menu for "Signature". 3. Scroll the Account page to the bottom.
- Saw: Settings menu under "Your account" lists Account, Connected apps, Calendars, Snippets. "Email signature" is the last section of Account, below Access, Appearance, Sign out, Notifications and Email logging, about one and a half screens down.
- Expected: A menu entry, or an in-page list of sections at the top of Account.
- Metric: 2 Findability
- Severity: minor
- Fix: Split "Your account" into Profile, Notifications, and Email (logging plus signature), or add anchor links at the top of Account.
- Effort: S
- Confidence: saw it myself once

### "Theme" and "Appearance" are easy to confuse
- Where: https://crm.profitpad.com/settings and https://crm.profitpad.com/settings/theme
- Steps: 1. Open Settings looking for dark mode. 2. Click "Theme" in the Workspace group.
- Saw: Theme is the workspace brand page ("The logo and colours apply to everyone in this portal. Changes show straight away; save to keep them."). Personal light or dark is on Account under "Appearance" ("Light or dark, for you on this device."). The Theme page does say "Each person picks light or dark in Settings > Account."
- Expected: The name tells me which one I am opening before I click.
- Metric: 3 Plain language
- Severity: minor
- Fix: Rename the workspace page "Branding" or "Logo and colours".
- Effort: S
- Confidence: saw it myself once

### Settings > Imports and exports cannot start an import
- Where: https://crm.profitpad.com/settings/imports
- Steps: 1. Open Settings > Imports and exports looking for where to import contacts.
- Saw: "Every import and export, newest first. Click an import to see the rows it skipped." and a history table. No button to start an import. The import itself is the "Import" button on each object table.
- Expected: Either a "New import" button with an object picker, or one line saying "To import, open an object and choose Import."
- Metric: 2 Findability
- Severity: minor
- Fix: Add a "New import" button, and rename the menu item "Import and export history" if it stays a log.
- Effort: S
- Confidence: saw it myself once

### Date format on Imports and exports differs from the rest of the app
- Where: https://crm.profitpad.com/settings/imports
- Steps: 1. Open the page. 2. Compare the "Started" column with any table's "Created at".
- Saw: "11/22/2026, 7:12:15 PM" here; "Dec 2, 2026, 1:29 AM" on tables; "Sat, Dec 19" and "Wed, Mar 5, 2025" in the activity stream; "2026-07" on Reporting chart axes.
- Expected: One date style.
- Metric: 5 Consistency
- Severity: minor
- Fix: Use the "Dec 2, 2026, 1:29 AM" style everywhere, and "Jul 2026" on chart axes.
- Effort: S
- Confidence: saw it myself once

### Collapsed sidebar shows two identical icons, expanded sidebar cuts labels off
- Where: https://crm.profitpad.com/ 
- Steps: 1. Load Home with the sidebar collapsed. 2. Compare the first icon under the first divider with the first under the second divider. 3. Click "Expand".
- Saw: Contacts and "Contacts with metrics" use the same icon. Expanded, the labels read "Contacts with m…" and "Closed won by …". Hover tooltips do give the full name when collapsed.
- Expected: Distinct icons, and labels that fit or wrap.
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Warn in the navigation editor when two items share an icon, widen the sidebar a little or allow two-line labels, and show a tooltip on truncated labels in the expanded state.
- Effort: S
- Confidence: saw it myself twice

### No user menu: the avatar is a plain link to Settings
- Where: https://crm.profitpad.com/ (sidebar bottom)
- Steps: 1. Click the avatar or name at the bottom of the sidebar.
- Saw: It goes straight to `/settings` (accessible name "Chris Becher · Settings"). There is no gear icon or the word "Settings" visible in the expanded sidebar, and Sign out is a row inside the Account page. The brief's "user menu" does not exist.
- Expected: Either a visible "Settings" item, or a small menu on the avatar (Account, Appearance, Settings, Sign out, Keyboard shortcuts).
- Metric: 2 Findability
- Severity: minor
- Fix: Add a gear icon with the label "Settings", or a popover menu on the avatar.
- Effort: S
- Confidence: saw it myself once

### Technical columns and objects shown to everyday users
- Where: https://crm.profitpad.com/objects/files, /objects/forms, /objects/quotes, /objects/booking_pages, /objects/marketing_event_participations, /objects/card_scans, More > Data
- Steps: 1. Open each table and read the default column headings. 2. Open More > Data.
- Saw: Files: "MIME type", "Size (bytes)", "Storage key", "Checksum" with values like "blobs/24/0000000024" and "sha256:eba6cf40cf7baf72da1dbc90afa7a00…"; file sizes as raw numbers such as "302,041". Forms: "Public key", "HTML". Quotes: "Public key". Booking pages: "Duration (minutes)", "Start times every (minutes)". Marketing event participations: "Attendance (seconds)". More > Data lists "Object events" and "Object event occurrences" beside Users, Teams and Files. Every table's second default column on Contacts is "Record ID" (shown truncated as "Record …").
- Expected: Default columns a person cares about (file type as "PDF", size as "302 KB", uploaded by, attached to), and developer objects kept under Settings.
- Metric: 3 Plain language
- Severity: minor
- Fix: Change default columns on these tables, format bytes and seconds as human units, and move Object events and Object event occurrences to Settings.
- Effort: M
- Confidence: saw it myself once

### AI and developer jargon in page explanations
- Where: https://crm.profitpad.com/settings/automations, https://crm.profitpad.com/objects/views, https://crm.profitpad.com/settings
- Steps: 1. Read the page introductions.
- Saw: "Automations are written by AI through the CRM's MCP connection and listed under Automations."; a row labelled "What keep() picked" with "The parts of each step the automation chose to keep, such as ids."; banner "We recommend building and changing views by asking your AI through the CRM's MCP connection. What's that?"; Account says "Who you are signed in as and what you can do in this portal."; a Settings menu item is "Postmark Email". The "What's that?" dialog ("Build it with AI") is well written, though "Builders are clunky, annoying to use and restrictive" reads as defensive.
- Expected: Plain first sentence, the technical term second. One word for the product ("CRM" or "workspace", not also "portal").
- Metric: 3 Plain language
- Severity: minor
- Fix: For example "Automations are built by asking your AI assistant. How it works". Rename "What keep() picked" to "Saved step results". Replace "portal" with "workspace". Rename "Postmark Email" to "Sending email".
- Effort: S
- Confidence: saw it myself once

### "Status" and "State" columns side by side on Automations
- Where: https://crm.profitpad.com/objects/automations
- Steps: 1. Open Automations.
- Saw: Column "Status" with "Draft" or "Published", next to column "State" with "Off" or "On".
- Expected: Names that say what each one is.
- Metric: 3 Plain language
- Severity: minor
- Fix: Rename to "Version" (Draft, Published) and "Running" (On, Off), or merge into one pill.
- Effort: S
- Confidence: saw it myself once

### Automation record page has two breadcrumbs, contact record page has one
- Where: https://crm.profitpad.com/objects/automations/0000000001 compared with https://crm.profitpad.com/objects/contacts/00000f6308
- Steps: 1. Open each record page.
- Saw: Automation page shows a top bar "Automations > Example: proposal task for qualified deals" and also "< Automations" inside the header card. The contact page shows only "< Contacts" in the card.
- Expected: The same way back on every record page.
- Metric: 5 Consistency
- Severity: polish
- Fix: Pick one pattern for all record pages.
- Effort: S
- Confidence: saw it myself once

### Custom views do not quite match the built-in pages
- Where: https://crm.profitpad.com/view/#contacts-metrics, https://crm.profitpad.com/view/#reporting
- Steps: 1. Open Contacts from the sidebar, then "Contacts with metrics". 2. Open Reporting.
- Saw: The view's page heading is "Contacts" although the menu item and browser tab say "Contacts with metrics". Its left margin and heading size differ slightly from the built-in Contacts page, and its text looked softer in my screenshots. On Reporting the x-axis labels run together ("2026-12 2027-01 2027-02") and the y-axis label "Appointment scheduled" overlaps the axis line. A small unlabelled icon button sits in the top right corner of every view. While moving between views the browser tab title briefly kept the previous view's name.
- Expected: Views feel like the same product: same margins, same heading, tidy chart labels.
- Metric: 5 Consistency
- Severity: minor
- Fix: Give views the same page header component and gutters as built-in pages, rotate or thin chart ticks, format months as "Jul 2026", and label the corner button.
- Effort: M
- Confidence: saw it myself once (the softer text may be a screenshot artifact)

### Filter picker says "field" where the rest of the app says "property"
- Where: https://crm.profitpad.com/objects/deals
- Steps: 1. Click Filters. 2. Click "Add filter".
- Saw: Search box "Search deal properties", tabs "Deal properties" and "Associated objects", then a row "All field types".
- Expected: One term.
- Metric: 3 Plain language
- Severity: polish
- Fix: "All property types".
- Effort: S
- Confidence: saw it myself once

### Value dropdown lists its own placeholder as a ticked option
- Where: https://crm.profitpad.com/objects/deals
- Steps: 1. Filters, Add filter, Stage. 2. Click the "Pick values" box.
- Saw: The list starts with "Pick values" with a tick beside it, then Appointment scheduled, Qualified, Proposal sent, Closed won, Closed lost.
- Expected: The placeholder is not a choosable row.
- Metric: 9 Craft
- Severity: polish
- Fix: Leave the placeholder out of the option list.
- Effort: S
- Confidence: saw it myself once

### Table search placeholder is below the contrast minimum
- Where: https://crm.profitpad.com/objects/contacts
- Steps: 1. Open Contacts. 2. Measure the "Search contacts" placeholder.
- Saw: rgb(117,117,117) on rgb(238,241,245), ratio 4.07.
- Expected: 4.5 or more.
- Metric: 11 Accessibility
- Severity: polish
- Fix: Use the muted text colour rgb(71,84,103) for placeholders (7.69 on white).
- Effort: S
- Confidence: saw it myself once

### No keyboard shortcut help
- Where: https://crm.profitpad.com/
- Steps: 1. Load Home. 2. Press "?". 3. Press "/".
- Saw: Nothing happened for either key. The only shortcuts I was told about are "⌘ K" on Home and "⌘+Enter to create" in the create panel.
- Expected: A "?" overlay listing shortcuts, and "/" focusing the table search.
- Metric: 8 Speed for regulars
- Severity: polish
- Fix: Add a shortcuts sheet, link it from the avatar menu and the palette footer.
- Effort: S
- Confidence: saw it myself once

### Empty values show as two hyphens
- Where: https://crm.profitpad.com/objects/contacts/00000f6308 and every table
- Steps: 1. Open a contact with empty properties.
- Saw: "--" for every empty value (Street 1, Street 2, Preferred name and so on), which fills the left column with pairs of hyphens.
- Expected: A lighter treatment, such as a single muted dash, or "Add" on hover.
- Metric: 9 Craft
- Severity: polish
- Fix: Use one muted dash character, or hide empty properties behind "Show empty".
- Effort: S
- Confidence: saw it myself once

### Most object tables give no one-line explanation
- Where: https://crm.profitpad.com/objects/object_events, /objects/card_scans, /objects/lines, /objects/comments, /objects/marketing_event_participations
- Steps: 1. Open each from More.
- Saw: Title, count and table only. Email templates, Landing pages, Views and Document templates do carry a helpful banner with "What's that?".
- Expected: A short subtitle under the title on the less obvious objects, as Settings pages already have.
- Metric: 1 Orientation
- Severity: polish
- Fix: Reuse the Settings-style one-line description under each object title.
- Effort: S
- Confidence: saw it myself once

## 4. Already great

- Speed: in-app navigation settles in about 80 to 190 ms; first load under 60 ms.
- Settings: the grouped left menu ("Your account", "Workspace", "People and access", "Integrations", "Security") and the one-sentence explanation at the top of every page are the clearest writing in the product.
- Import dialog: "Drop a CSV, TSV, .xls or .xlsx file here", "Or paste rows (copied from a spreadsheet, or comma separated)", a sample row and "Past imports". I knew what to do at once.
- Contact record page: properties on the left, activity in the middle with tabs and counts, associations on the right, quick actions Call, Email, Note, Task.
- Filtered empty state: "No archived deals match these filters", "One filter is on for this view.", "Edit filters".
- Search palette layout for records: grouped by object with counts and filter chips ("All", "Contacts 5", "Companies 2", "Deals 1"), "See all 6".
- URL state: search in `?s=`, filters in `?filters=`, archived in `&status=archived`.
- Mentions popover: "When someone tags you in a note or comment with @ and your name, it shows here."
- More menu: two panes with five clear groups, and Escape closes it.
- Focus ring is visible on keyboard focus; contrast of body and muted text is strong.
- Create panel: "Give a name, an email or a phone." and "⌘+Enter to create", with Create greyed until something is typed.
- Card scanner: "Take a photo, choose one, drop it here, or paste it." and "Type it in instead".

## 5. Big ideas

1. **Make Home a daily workspace.** My tasks due, my open deals by stage, recently viewed records, unread mentions, and a dismissible first-day checklist (import contacts, connect calendar, set signature, learn Cmd+K).
2. **Turn the palette into "go anywhere, do anything".** Pages, settings sections and actions alongside records, typo tolerance, full keyboard control, recent items when empty, and a footer showing the keys.
3. **A pipeline board for Deals and Tickets.** Columns per stage with totals, so "all deals in one stage" is zero clicks and stage changes are a drag.
4. **One vocabulary pass on "view".** Separate names for saved table tabs and custom pages, plus "Branding" for Theme, "workspace" for portal, "Version" and "Running" for Status and State.
5. **Split the menu into "work" and "plumbing".** Keep customer-facing objects in More, move Object events, Object event occurrences, Views, Document templates and similar builder objects into Settings, and add visible entries for Settings, Archived records and Card scanner.

## 6. Not covered

- The "user menu": there is none; the avatar is a direct link to Settings.
- Record pages other than one contact and one automation (UXT-04's area).
- Phone and tablet widths, and dark mode (not in my brief).
- Record pages for forms, landing pages, email campaigns, booking pages, quotes and invoices; I visited their tables only.
- Most Settings pages beyond Account, Theme, Properties, Imports and exports, Automations, Calendars and Navigation menus; I read the menu and its links but did not open the rest.
- Whether the missing palette arrow-key support also occurs with a physical keyboard; I could only send keys through the browser tool.
- Which page produced the eight sandboxed-frame console errors.
- In-app timing for views beyond one sidebar click; the view frame could not be measured from page script.

## 7. Cleanup

- Created nothing: no records, views, filters saved, or settings changed.
- I expanded the sidebar to judge it and collapsed it again before finishing.
- I applied an unsaved Stage filter and the archived toggle on Deals in my own tab only (URL state); neither was saved to a view.
- By mistake, one click landed on an Owner cell in the Contacts table (row "Chris Test04") and I typed 8 characters; the cell showed only a selection outline and the value still read "Chris Becher" afterwards, so I believe nothing changed, but I did not open the record to confirm.
- My tab (tab-3) is closed.
