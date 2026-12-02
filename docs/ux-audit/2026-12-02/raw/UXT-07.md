# UXT-07 Builder: automations and custom views

Tester: UXT-07. Target: https://crm.profitpad.com. Viewport: 1440 by 900 (desktop), light scheme. One accidental pass at phone width when the browser pane cleared my size.

Caveat on timings: the browser pane was hidden while I worked, so the page ran as a background page. Wall-clock numbers for view loading may be worse than a person would see in a front tab. I say so again in the finding that depends on it.

## 1. Scores

| Page or flow | 1 Orientation | 3 Plain language | 5 Consistency | 6 Feedback | 9 Craft | Reasons |
|---|---|---|---|---|---|---|
| Automations table (`/objects/automations`) | 4 | 4 | 5 | 4 | 4 | Identical to every other object table; Status and State pills read clearly, though "Status" versus "State" needs a second look |
| Automation page, right side (How it works, Handoff, Code, Settings, Runs, Versions) | 4 | 3 | 3 | 3 | 4 | The flowchart and the rendered handoff are lovely; Settings is raw JSON, inner tabs are not in the URL, lowercase pills and a second date format appear |
| Automation page, left "About this automation" column | 2 | 1 | 3 | 3 | 2 | Shows the same code, JSON and Markdown a second time as raw "properties", with labels like "Draft queries" and "Published settings" |
| Automation Changes tab | 3 | 2 | 3 | 3 | 2 | ISO timestamps, "system:automations", whole code files and JSON blobs as change values |
| Create automation (side panel) and first draft | 3 | 2 | 3 | 2 | 3 | An empty form creates a nameless automation with the key "automation"; no guidance on what to do next except "ask your AI" |
| Code editor (Edit, Save draft, compile check) | 3 | 3 | 4 | 4 | 2 | Save draft is correctly disabled until dirty and the compile error is specific; the editor is a plain grey text box with no highlighting |
| Runs and run detail | 4 | 3 | 3 | 4 | 3 | `?run=4` deep link works and failed runs show their error inline; output is raw JSON with no link to the deal or the task it made |
| Versions | 2 | 3 | 3 | 1 | 3 | Rows do nothing when clicked; no view, compare or restore; numbering looks global, not per automation |
| "Build it with AI" modal | 5 | 4 | 5 | 4 | 4 | Clear, honest, well laid out; uses "Settings > Connected apps" correctly |
| Custom view: Closed won by week | 4 | 4 | 3 | 3 | 3 | Reads as part of the product; the chart smooths four points into a misleading curve and axis ticks repeat |
| Custom view: Contacts with metrics | 4 | 4 | 3 | 2 | 4 | Very close to the native Contacts table; long blank white wait with no spinner, and a name click behaves differently from the native table |
| Custom view: Contacts and companies | 3 | 4 | 3 | 2 | 3 | Nice master and detail idea; its search box looks different from every other search box and I could not get text into it |
| Custom view: Reporting | 4 | 4 | 3 | 2 | 3 | Good at a glance; nothing is clickable, the money and date formats differ from the other views, a stray tooltip floats over the chart |
| Views as a family (versus built-in pages) | 3 | 4 | 3 | 2 | 3 | Same font, colors, cards and table look, which is a real achievement; headers, search boxes, number formats and row behaviour differ from view to view |

## 2. Measurements

- First load of `/objects/automations`: `responseStart` 12 ms, `domContentLoadedEventEnd` 52 ms, `loadEventEnd` 54 ms.
- Horizontal overflow at 1440px on `/objects/automations`: none (`scrollWidth > clientWidth` was false).
- Native `<select>` elements on `/objects/automations`: 0. The Runs filter ("Any deal") and the folder filter ("Any folder") are the app's own menu-style control with a search box.
- Contrast on the automation page (light): muted labels and "--" placeholders are `rgb(71, 84, 103)` on white, ratio 7.69 at 12px and 14px. Body text is `rgb(11, 18, 32)` on white. Both pass 4.5.
- Type on built-in pages: Inter, page title 22px weight 600.
- Console errors: none on the automation pages or the four views during my passes. One entry, "Failed to load resource: the server responded with a status of 400 ()", was logged at the moment I pressed Save draft on code that did not compile (expected, the UI showed the reason).
- Failed network requests: none other than that 400. One `GET /v1/live/records?watch=automations%3A0000000003` showed as aborted when I left the page (harmless).
- `GET /v1/me/mentions?unread=1&limit=100` fired very often: 15 of the last 30 requests in the log while I sat on a view.
- Time to settled content for custom views (see the hidden-pane caveat above):
  - Closed won by week, from the More menu: a spinner at once, content inside 2 s.
  - Contacts with metrics, switching from another view by the menu: still blank white after 7 s (first try, I then reloaded); blank at 4 s and drawn by 9 s (second try).
  - Contacts with metrics, fresh page load: drawn at 3 s once; blank at 3 s and 6 s, drawn by 10 s another time.
  - Reporting, fresh load: at 5 s the KPI cards were drawn but both charts were empty boxes and everything below was white.
- Clicks versus shortest path:
  - Open an automation's run history: 3 clicks (menu, row, Runs). Shortest possible: 3.
  - Create a named draft automation: 2 clicks plus typing if you type the name first. I got there in 1 click without a name (see the first finding).
  - Reach the Reporting view: 3 clicks (More, Custom views, Reporting). Two of the four views are one click from the menu bar.
- Views are drawn inside one sandboxed frame (`/view-frame/index.html`), so I could not measure contrast or sizes inside them with page JavaScript. Judgements inside views are from screenshots.
- House rules checked in my area: rule 2 holds (no native select seen); rule 3 holds (archive uses the app's modal); rule 5 holds for "Save draft"; rule 6 holds ("Settings > Connected apps", "Settings > Properties"); rule 8 holds in Contacts with metrics (`?s=hamilton` appears in the URL) and for the date in Closed won by week (`?since=2026-08-17`). Rule 4: Closed won by week showed a spinner, but Contacts with metrics showed nothing at all while loading.

## 3. Findings

### Create automation saves a nameless record from an empty form
- Where: https://crm.profitpad.com/objects/automations
- Steps: 1. Open the Automations table. 2. Click "Create automation". 3. Type nothing. 4. Click "Create".
- Saw: The panel closed and I landed on a new record titled "#0000000005", with Name "--", Key "automation", an avatar showing "#", and the browser tab titled "#0000000005 · ProfitPad CRM". The Create button was enabled the whole time. In the custom view "Contacts with metrics" the equivalent Create button is disabled until you type something and carries the hint "Give a name or an email".
- Expected: Name is required. Create stays greyed out until a name is typed, as the view's own create panel already does.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Mark Name as required for automations and disable Create until it is filled. Derive Key from the name (for example "uxt-07-draft-automation") instead of the fixed word "automation".
- Effort: S
- Confidence: saw it once

### Custom view shows a blank white page for many seconds, with no spinner
- Where: https://crm.profitpad.com/view/#contacts-metrics
- Steps: 1. Open "Closed won by week" from the menu and let it draw. 2. Click "Contacts with metrics" in the menu bar. 3. Watch the content area.
- Saw: The title in the browser tab changed at once, but the content area stayed completely white, no spinner, no skeleton, no text. First try: still white after 7 seconds. Second try: white at 4 seconds, drawn by 9 seconds. A fresh load of the same URL was once drawn at 3 seconds and once still white at 6 seconds. All five of the view's queries had already answered 200. By contrast "Closed won by week" showed a spinner straight away. On Reporting, at 5 seconds the two chart cards were empty outlined boxes and the lower half of the page was white.
- Expected: Every view shows the app's spinner (house rule 4) from the first frame until its content is ready, and charts show a placeholder while they draw.
- Metric: 6 Feedback
- Severity: major
- Fix: Have the view frame itself draw the standard spinner until the view reports that it has rendered, rather than leaving it to each view. Keep the previous view on screen, dimmed, while the next one loads. Note: my pane was hidden, so the seconds may be inflated; the missing spinner is not.
- Effort: M
- Confidence: saw it myself twice

### The "About this automation" column dumps code, JSON and Markdown as raw properties
- Where: https://crm.profitpad.com/objects/automations/0000000001
- Steps: 1. Open "Example: proposal task for qualified deals". 2. Read down the left column.
- Saw: After Name, Description, Key, Folder, Status and State, the column lists "Paused because", "Draft code", "Published code", "Draft queries" (value "{}"), "Published queries", "Draft settings" (a single line beginning `{"triggers":[{"type":"record","object":"deals",...`), "Published settings", "Draft handoff" and "Handoff" (raw Markdown with "## Why", "## Triggers"), each with a "Show more" link, then a section called "System" with the number "5". All of this is already shown properly on the right under Code, Settings and Handoff.
- Expected: The left column holds only what a person wants at a glance: name, description, folder, status, state, last run, published at. The machinery lives in the tabs built for it.
- Metric: 4 Visual hierarchy (also 3 Plain language)
- Severity: major
- Fix: Hide the code, queries, settings and handoff properties from the left column of automations. Keep Published at, First run at and Last run at near the top instead of at the very bottom.
- Effort: S
- Confidence: saw it myself twice

### Triggers and settings cannot be read or changed without understanding JSON
- Where: https://crm.profitpad.com/objects/automations/0000000005 (my draft), Settings tab
- Steps: 1. Create a draft automation. 2. Open the Settings tab.
- Saw: "Scopes None" and a read-only code block: `"triggers": [], "enrollment": null, "callable": { "from_views": false, "audience": "admins", ...`, `"concurrency": 5, "timeout_seconds": 300, "retries": 2`. Code and Handoff each have an "Edit" button; Settings has none. On the published example the same tab shows 30 plus lines of JSON for one simple trigger.
- Expected: Even if building is done through AI, a person should be able to read "When: a deal's stage changes to Qualified", "Runs again: each time it matches", "Retries: 2" as plain rows, and ideally change the simple ones.
- Metric: 3 Plain language
- Severity: major
- Fix: Show Settings as a short labelled summary (Trigger, Enrollment, Who can call it, Permissions, Retries, Timeout) with the JSON behind a "Show JSON" switch. The flowchart's trigger sentence ("When a record in deals is updated (stage) and matches filters") proves the plain wording already exists.
- Effort: M
- Confidence: saw it myself twice

### Versions tab is a dead end
- Where: https://crm.profitpad.com/objects/automations/0000000001, Versions tab
- Steps: 1. Open the automation. 2. Click Versions. 3. Click the row for version 4, then the row for version 1.
- Saw: A table with the columns "Version", "Kind", "By", "When", "Runs" and two rows: "4, published, Chris Becher, 11/30/2026, 10:36:43 AM, 2" and "1, draft, Unknown, 11/30/2026, 5:46:12 AM, 2". Clicking a row did nothing. There is no way to see what a version contained, compare two, or go back to one. Version numbers jump from 1 to 4, and my brand new automation's first version was numbered "5".
- Expected: Click a version to see its code and settings, compare it with the current one, and restore it.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Make rows open the version (code, settings, handoff, read-only) with "Compare with current" and "Restore as draft". Number versions per automation (1, 2, 3). Replace "Unknown" with "System" for built-in examples.
- Effort: M
- Confidence: saw it myself twice

### Clicking a name in "Contacts with metrics" opens a side panel, not the record
- Where: https://crm.profitpad.com/view/#contacts-metrics
- Steps: 1. Open the view. 2. Click the name "Linus Hamilton" in the table. 3. Do the same on the built-in Contacts table.
- Saw: In the view, a panel opened on the right with read-only values and the buttons "Open record" and "Close", and the URL gained `&edit=00000f6340`. In the built-in Contacts table the same-looking bold name is a link straight to the record page. The view looks almost identical to the built-in table (same title "Contacts 109 records", same "Create contact" button), so the different result is a surprise.
- Expected: The same-looking control does the same thing in both places, or the view looks different enough to signal that it behaves differently.
- Metric: 5 Consistency
- Severity: minor
- Fix: Either make the name a link to the record and open the panel from a separate "Preview" control, or adopt the preview panel in built-in tables too. Rename the URL key from `edit` to `preview`, since the panel is read-only.
- Effort: M
- Confidence: saw it once

### Search box in "Contacts and companies" would not take typing, and looks unlike other search boxes
- Where: https://crm.profitpad.com/view/#contacts-companies
- Steps: 1. Open the view. 2. Click the company "Cyberdyne Systems". 3. Click the "Search companies" box. 4. Type "hooli".
- Saw: The placeholder "Search companies" stayed, no text appeared, the list did not change and the URL stayed `/view/#contacts-companies`. I tried twice at two click positions. The same steps in "Contacts with metrics" worked and put `?s=hamilton` in the URL. The box is also a full-width plain field with no magnifier icon, unlike the grey, icon-led search box on built-in tables and on the other view. The picked company is not kept in the URL either, so a reload loses it.
- Expected: Typing filters the company list, the text is kept in `?s=` (house rule 8), the chosen company is kept in the URL, and the box matches the standard search box.
- Metric: 5 Consistency
- Severity: minor
- Fix: Use the shared search control in this view and check focus handling after a row is picked. Caveat: I drove this with automation, so a verifier should try it by hand.
- Effort: S
- Confidence: saw it myself twice

### A stray dark tooltip with the view's name floats over the content
- Where: https://crm.profitpad.com/view/#reporting, also #closed-won-by-week and #contacts-metrics (the latter at phone width)
- Steps: 1. Open a custom view from the menu or by URL. 2. Look at the middle and bottom of the page.
- Saw: A small black tooltip reading "Reporting" sat in the middle of the page between the two charts, covering part of the bar chart. On "Closed won by week" a tooltip with that name sat at the bottom centre, and came back when I moved the pointer over the line chart. At phone width a "Contacts with metrics" tooltip sat on top of the bottom bar, covering the "Deals" tab icon.
- Expected: Tooltips appear only beside the control the pointer is on and vanish when it leaves.
- Metric: 9 Craft
- Severity: minor
- Fix: The menu item's tooltip seems to be anchored to the pointer's last known place and is not dismissed when the pointer enters the view frame. Dismiss all tooltips on navigation and when the pointer enters the frame.
- Effort: S
- Confidence: saw it myself twice

### Line chart in "Closed won by week" draws a smooth curve through four sparse points
- Where: https://crm.profitpad.com/view/#closed-won-by-week
- Steps: 1. Open the view with the default date "Jan 1, 2026".
- Saw: The table lists four weeks with one deal each (Jul 6, Aug 3, Sep 7, Nov 2, 2026). The chart joins them with a flowing S-curve, so it reads as revenue holding near 21K through July, then sliding steadily through August, then flat through to November. Weeks with no wins are not shown as zero. With "since" set to Aug 17, 2026 the two remaining points become a rising straight line and the y-axis shows the tick "2K" twice. The chart title says "Weeks start Monday · First and current weeks may be partial". The CAD series is in the legend though every value is "CA$0.00".
- Expected: A per-week chart shows every week, with zero where nothing closed, as bars or as a line with visible points and no smoothing.
- Metric: 4 Visual hierarchy (truthfulness of the main thing on the page)
- Severity: minor
- Fix: Use bars for weekly totals, fill missing weeks with zero, never smooth, hide series that are all zero, and give axis ticks enough precision that labels do not repeat (1.5K, 2K, 2.5K).
- Effort: S
- Confidence: saw it myself twice

### Number, money and date formats differ between views and between tabs
- Where: https://crm.profitpad.com/view/#reporting, https://crm.profitpad.com/view/#closed-won-by-week, https://crm.profitpad.com/objects/automations/0000000001
- Steps: 1. Open each page and compare how amounts and dates are written.
- Saw: Closed won by week writes its KPI as "$45,151" and its axis as "22K"; Reporting writes "$149,446.71" and an axis of plain "38,000". Reporting labels months "2026-07", "2027-05" while the tables beside it say "Jan 16, 2027". Under "Won by month, Last 12 months, by close date" the bars run on to 2027-05, which is in the future (today is Dec 2, 2026). On the automation page the table and left column say "Dec 2, 2026, 1:34 AM", the Runs and Versions tabs say "12/2/2026, 1:34:39 AM", and the Changes tab says "2026-11-30T10:37:36-05:00".
- Expected: One date style and one money style across the product, with compact units on chart axes, and a chart titled "Last 12 months" that ends this month.
- Metric: 5 Consistency
- Severity: minor
- Fix: Give views shared formatters for money, compact numbers, dates and months, and use the same ones in Runs, Versions and Changes. Rename the chart or clip it to past months.
- Effort: M
- Confidence: saw it once

### Reporting view: nothing is clickable
- Where: https://crm.profitpad.com/view/#reporting
- Steps: 1. Open Reporting. 2. Click the first row of "Biggest open deals" ("Northwind Industries Fitting Plus deal"). 3. Click a bar or a KPI card.
- Saw: Nothing happened and the URL did not change. The KPI cards ("Contacts 109", "Open deals 24", "Won $149,446.71", "Open tickets 21") and chart bars are also inert.
- Expected: A deal row opens the deal; "Open deals 24" opens the deals table filtered to open deals; a stage bar opens that stage.
- Metric: 2 Findability
- Severity: minor
- Fix: Link rows to their records and KPI cards and bars to the matching filtered table.
- Effort: M
- Confidence: saw it once

### The trail bar at the top is a history trail, appears only sometimes, and can point at a deleted record
- Where: https://crm.profitpad.com/objects/automations and automation record pages
- Steps: 1. Open an automation from the table: a bar reads "Automations > Example: proposal task for qualified deals". 2. Load an automation URL directly: no bar at all. 3. Archive an automation from its page.
- Saw: After archiving my draft I landed on the table with the bar reading "UXT-07 Draft automation > Automations", so the deleted record is shown as the page I came from, as if it were the parent of the table. On direct loads of `/objects/automations/0000000003` and `/objects/automations/0000000001` there was no bar, and the whole page sat 20px higher. The record page also has its own "< Automations" back link in the header card, so there are two ways back that do not always agree.
- Expected: A stable breadcrumb that shows where the page lives (Automations > name), always present, never listing a record that no longer exists.
- Metric: 1 Orientation
- Severity: minor
- Fix: Make the bar a true breadcrumb built from the page's place in the app, shown on every load, and drop deleted records from it.
- Effort: M
- Confidence: saw it myself twice

### Menu says "Archive", the dialog says "recycle bin"
- Where: https://crm.profitpad.com/objects/automations/0000000005
- Steps: 1. Open the "Record actions" menu (three dots). 2. Click "Archive".
- Saw: The menu lists "Merge", "Clone", "Archive". Choosing Archive opens a dialog titled "Move this record to the recycle bin?" with the text "You can restore it from the recycle bin later." and the button "Move to recycle bin". "Merge" is also offered for automations, where merging two programs has no clear meaning. After confirming I saw no toast on the table page.
- Expected: One term for one action, the record's name in the question, and a "Moved to recycle bin · Undo" toast.
- Metric: 3 Plain language
- Severity: minor
- Fix: Rename the menu item "Move to recycle bin", title the dialog "Move "UXT-07 Draft automation" to the recycle bin?", hide Merge for automations, and show an undo toast.
- Effort: S
- Confidence: saw it once

### Inner tabs of the automation card are not kept in the URL
- Where: https://crm.profitpad.com/objects/automations/0000000001
- Steps: 1. Click Handoff, Code, Settings, Versions in turn. 2. Watch the address bar. 3. Click the outer "Changes" tab.
- Saw: The address stayed `/objects/automations/0000000001` for Handoff, Code, Settings and Versions. The outer tab did change it to `?tab=changes`, and opening a run changed it to `?run=4`, which reopened correctly on reload. So a link to "the code of this automation" or "its versions" cannot be shared, and a reload returns to "How it works".
- Expected: Every tab has an address, as Changes and runs already do.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Add `?panel=code` (and so on) for the inner tabs.
- Effort: S
- Confidence: saw it myself twice

### "Edit draft" is offered while "Published" is the selected version
- Where: https://crm.profitpad.com/objects/automations/0000000001, Handoff and Code tabs
- Steps: 1. Open the published example. 2. Note the "Draft / Published" switch on the right has "Published" selected. 3. Open Code.
- Saw: The page shows the published code with a button "Edit draft" directly above it. The switch says I am looking at Published while the only action edits something else.
- Expected: The action matches what is on screen: viewing Published offers "Switch to draft to edit", viewing Draft offers "Edit".
- Metric: 1 Orientation
- Severity: polish
- Fix: When Published is selected, label the button "Edit the draft" and switch the toggle to Draft as it opens, or hide it until Draft is selected.
- Effort: S
- Confidence: saw it once

### Code editor is a bare grey text box
- Where: https://crm.profitpad.com/objects/automations/0000000005, Code tab, "Edit"
- Steps: 1. Open a draft. 2. Code > Edit. 3. Type code that does not compile and press "Save draft".
- Saw: A grey box with a line number "1" and the placeholder `export default async function run(ctx) { ... }`. No syntax colors, no bracket matching. On a bad save a red strip appeared above the tab row, not beside the editor: "the code does not compile: Error transforming automation.ts: Unexpected token, expected "," (1:50)", starting with a lowercase letter. After a good save an orange box listed three notes, including "The handoff (HANDOFF.md) is missing all its sections. Publishing needs every one." yet the blue "Publish" button beside it was enabled. The helper line under the editor is good: "Saving checks the code compiles and holds no keys; the published version keeps running until you publish."
- Expected: A proper code editor with highlighting, the error shown under the editor with the line marked, sentence-case messages, and Publish disabled (with the reason on hover) while a publishing requirement is unmet.
- Metric: 9 Craft
- Severity: minor
- Fix: Swap the textarea for a light code editor, move the error under the editor, capitalize it ("The code does not compile: unexpected token at line 1, column 50"), and disable Publish until the listed requirements are met. I did not press Publish, so I do not know what it does in that state.
- Effort: M
- Confidence: saw it once

### Run output is raw JSON with no way to reach the records involved
- Where: https://crm.profitpad.com/objects/automations/0000000001?run=4
- Steps: 1. Open Runs. 2. Click "Run 4".
- Saw: "STEP Create proposal task succeeded 48 ms", then "Output" and 21 lines of JSON including `"id": "0000000067"`, `"name": "Write a proposal for UXT-02 Acme Widget deal"`, `"object_type_id": "pc_0033"`. Neither the deal that set the run off nor the task it created is a link. The run row says "record 824 ms" without naming the record. Failed dry runs show "Cannot read properties of null (reading 'properties')" with no hint that a dry run needs a sample record. Status pills here are lowercase ("succeeded", "failed", "published") while the pills elsewhere are capitalized ("Published", "Draft", "On").
- Expected: "Run 4 · UXT-02 Acme Widget deal · succeeded" with the deal linked, and "Created task: Write a proposal for..." linked, JSON behind a disclosure.
- Metric: 3 Plain language
- Severity: minor
- Fix: Name and link the enrolled record on each run row, link created or updated records in step output, capitalize the pills, and translate the null error for dry runs ("This dry run had no record to work on. Pick a deal to test with.").
- Effort: M
- Confidence: saw it once

### Changes tab on an automation shows machine values
- Where: https://crm.profitpad.com/objects/automations/0000000001?tab=changes
- Steps: 1. Open the automation. 2. Click "Changes".
- Saw: Timestamps as "2026-11-30T10:37:36-05:00"; an author shown as "system:automations" with the tag "Other"; rows such as "Published at: Empty > 2026-11-30T15:36:43.51887+00:00", "Published code: Empty >" followed by the whole source file run together on one line, and "Published settings" followed by a block of JSON.
- Expected: "Nov 30, 2026, 10:37 AM", "System", and for code changes a one-line summary ("Code changed, 16 lines") with a link to the diff.
- Metric: 3 Plain language
- Severity: minor
- Fix: Format dates with the shared formatter, show a friendly actor name, and collapse code, settings and handoff changes to a summary with "View diff".
- Effort: M
- Confidence: saw it once

### The "Show view tools" button sits on the corner of the view's main button
- Where: https://crm.profitpad.com/view/#contacts-metrics
- Steps: 1. Open the view with view tools hidden. 2. Look at the top right corner.
- Saw: A small grey square button (accessible name "Show view tools") overlaps the top right corner of the blue "Create contact" button. When opened it adds a grey strip with "See draft", "In menu", "Code" and pushes the view down, and the strip repeats the view's name in small grey text above the view's own large title.
- Expected: Builder tools never cover the view's own controls.
- Metric: 9 Craft
- Severity: polish
- Fix: Move the tools toggle into the app's own chrome (for example the bottom of the side menu or the trail bar) or reserve a slim gutter for it.
- Effort: S
- Confidence: saw it myself twice

### Form fields in the Create automation panel have no accessible names
- Where: https://crm.profitpad.com/objects/automations, "Create automation" panel
- Steps: 1. Open the panel. 2. Read the page's accessibility tree.
- Saw: The four fields (Name, Description, Key, Folder) are each exposed as `textbox "--"` with placeholder "--", so a screen reader hears "dash dash, edit text" four times. The visible labels are not tied to the fields. "Key" has no explanation of what it is for.
- Expected: Each field is named by its label, and Key has a short hint ("A short id used in code and links").
- Metric: 11 Accessibility
- Severity: minor
- Fix: Associate each label with its input and add helper text for Key.
- Effort: S
- Confidence: saw it once

## 4. Already great

- The "How it works" flowchart. A trigger sentence in plain words ("When inbound webhook source "rfp-inbox" receives a call"), named steps, "Done", zoom controls and a full-screen button. It makes code-built automations legible to anyone. Keep it as the first tab.
- The rendered Handoff: "Why", "Triggers", "What it does", "Reads and writes", "Edge cases", "Change log". This is better documentation than most workflow tools ever show.
- The "Build it with AI" modal ("What is an MCP?", "How to connect it", "Why we built it this way"). Honest, short, with a copy button for the address and a correct "Settings > Connected apps" path.
- The Automations table is the same table as everywhere else: same search, folder menu, Filters, Edit columns, status pills.
- Status header on the automation card: "Automation · On · Published", with "Test (dry run)", "Enroll records", "Turn off" grouped on the right. The state is never in doubt.
- "Save draft" is disabled until the code changes, and turns into "Discard" plus "Save draft" once it does. The helper line under the editor explains exactly what saving does.
- Run deep links: `?run=4` reopens the Runs tab with that run expanded after a reload. Failed runs show their error inline in the list without a click.
- Custom views inherit the product's font, card style, table style, date picker and side menu highlight, and "Contacts with metrics" is close to indistinguishable from the built-in Contacts page. At phone width it was drawn as the same card list as the built-in table. Views keep search (`?s=`) and their own filters (`?since=`) in the URL.
- The archive confirmation uses the app's own modal with a clearly red "Move to recycle bin" button and a reassuring line about restoring.
- First load is fast: 54 ms to load event on the automations table.

## 5. Big ideas

1. **A shared loading and error shell for every view.** The frame, not the view, should own the spinner, the empty state and the error state, so no view can ever be a blank white rectangle. Keep the previous page visible until the next one is ready.
2. **A view kit that makes consistency the default.** Page header (icon, title, count, actions), search box, KPI card, table with row links, chart with shared number, money and date formatters, and a preview panel. The four seed views each hand-roll these slightly differently; a kit would make AI-built views match built-in pages without anyone trying.
3. **Turn the automation page into a readable control room.** Left column: a short summary only. Settings: plain rows ("When", "Runs again", "Who can call it", "Permissions", "Retries"). Runs: named, linked records. Versions: open, compare, restore. Keep JSON and code one click away for those who want them.
4. **A guided empty state for a new automation.** Instead of an empty flowchart and "No steps yet: the code has no step(), delay() or branch() calls.", show three starter choices: "Describe it to your AI" (with a copyable prompt that includes this automation's key), "Start from an example" (the three seed examples as templates), and "Write code".
5. **Charts that tell the truth by default.** Bars for totals per period, every period present, no smoothing, hover values, clickable through to the filtered table, and a one-line "what am I looking at" caption. Reporting should feel like a place to start work from, not a poster.

## 6. Not covered

- Dark mode. With the tab's color scheme set to dark the app stayed light, so the account theme does not follow the device. I could not judge views or automations in dark. UXT-13 covers this.
- Running, enabling, publishing or enrolling: "Test (dry run)", "Enroll records", "Turn off" and "Publish" were looked at but never pressed, per the rules. So the dry-run dialog, the enroll picker and the publish checks are not judged.
- The "See draft", "In menu" and "Code" links in the view tools strip (they lead to `/view/?draft=1#...`, `/settings/navigation` and `/objects/views/0000000004`). I ran out of budget before opening the views object and a view's code page.
- The Handoff editor (I opened only the Code editor).
- Measurements inside views (contrast, font sizes, touch targets): the view frame is sandboxed, so page JavaScript and the accessibility tree could not see inside it. Small chart axis labels were read from downscaled screenshots; treat the exact tick values I quote for Reporting as approximate.
- Tablet widths and a deliberate phone pass (UXT-11 and UXT-12 cover these). I saw two phone-width screens only by accident.
- Whether the "Contacts and companies" search box fails for a person using a real keyboard; I could only drive it with automation.
- My first tab (tab-8) was closed by something outside my control part way through; I carried on in a second tab. No data was affected.

## 7. Cleanup

- Created: one automation, "UXT-07 Draft automation" (`/objects/automations/0000000005`), with one saved draft version (version 5). It was never published, enabled or run.
- Removed: yes. Moved to the recycle bin through Record actions > Archive; the Automations table showed "4 records" afterwards. It can still be purged from the recycle bin if a full removal is wanted.
- Nothing else was created or changed. I typed "hamilton" into a view search box and changed a view's date filter, both of which live only in my tab's URL.
- Both of my tabs are closed. Viewport and color scheme emulation ended with the tab.
