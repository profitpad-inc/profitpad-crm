# UXT-02 Sales rep's day

Tester: UXT-02. Viewport: 1440 by 900, light scheme. Target: https://crm.profitpad.com. Date: 2026-12-02.

Flow lived: create a company, a contact at that company and a deal (create side panel), associate them, log a call, write a note, create and complete a task, move the deal to Closed won, edit properties inline, find the records again by search, then clean up.

## 1. Scores

| Page or flow | 2 Findability | 6 Feedback | 7 Forgiveness | 8 Speed for regulars | 10 Delight | One-line reason |
|---|---|---|---|---|---|---|
| Create side panel (company, contact, deal) | 4 | 3 | 2 | 4 | 3 | Fast, keyboard friendly, "⌘+Enter to create" hint; but an empty company saves, typed dates are silently changed or dropped, and a deal cannot be associated while creating it |
| Inline property editing on record pages | 4 | 3 | 2 | 3 | 3 | Click a value and type is lovely, "Saved" toast is clear; but Escape never cancels, dropdown picks do not save until you click away, and three editors behave three different ways |
| Association cards (add, create from card) | 5 | 4 | 4 | 3 | 4 | "+" with "Create contact" and "Associate an existing contact" is exactly where I looked; picker ignores arrow keys and shows names only |
| Log a call | 4 | 4 | 3 | 3 | 2 | Composer opens in place and saves fast; everything defaults to "None", duration is in seconds, and the saved call is titled "#000000007d" with no owner or time |
| Write a note | 5 | 4 | 3 | 5 | 4 | One click, type, ⌘+Enter, done; saved note has no author |
| Create and complete a task | 4 | 3 | 3 | 2 | 2 | Creating is quick; completing took 5 clicks because there is no "mark complete" control anywhere |
| Move deal through stages to won | 3 | 3 | 3 | 2 | 2 | Stage is just one more dropdown in the property list, 3 clicks per move, no stage bar, nothing marks the win |
| Activity stream and Changes tab | 4 | 3 | n/a | 3 | 3 | Stream is calm and readable; stage moves and associations are missing from it, and Changes shows raw timestamps like "2026-12-02T01:34:41-05:00" |
| Search (⌘K palette and table search) | 4 | 4 | n/a | 3 | 3 | Finds contacts, companies and deals by name and email at once; arrow keys do nothing, tasks are not found, no typo tolerance |
| Archive (clean up) | 4 | 2 | 4 | 3 | 3 | Good app modal with restore promise; no toast after, menu says "Archive" while the dialog says "recycle bin" |

## 2. Measurements

Clicks taken versus shortest sensible path (typing not counted):

| Task | Clicks taken | Shortest sensible | Notes |
|---|---|---|---|
| Create company from Companies table | 2 | 2 | "Create company", then "Create" (or ⌘+Enter) |
| Create contact already associated to the company | 2 | 2 | "+" on Contacts card, "Create contact", ⌘+Enter |
| Create deal | 1 | 1 | All fields reachable by Tab, Enter and arrows |
| Associate deal with company and contact | 6 | 0 | 3 clicks each after creating, because the create panel has no association fields |
| Log a call | 4 | 2 | Call, open Type, pick "Call", "Log call" |
| Write a note | 1 | 1 | Note, type, ⌘+Enter |
| Create a task | 1 | 1 | Task, type, ⌘+Enter |
| Complete the task | 5 | 1 | Expand, "Open", click Status, "Completed", click away |
| Move stage (each move) | 3 | 1 | Click Stage, pick, click away. 6 clicks to reach Closed won through Qualified |
| Archive one record | 3 | 3 | Record actions, "Archive", "Move to recycle bin" |

Timing:
- Reload of a deal record page: `responseStart` 8 ms, `domContentLoadedEventEnd` 18 ms, `loadEventEnd` 19 ms, `transferSize` 1193 (shell came from cache).
- In-app navigation, click "Companies" in the sidebar until table rows were on screen: 57 ms.
- Every create, save and archive I did settled within the 1 second wait I used.

Console and network:
- Console errors: 2 in the whole session, "Failed to load resource: the server responded with a status of 400 ()" and "Failed to load resource: the server responded with a status of 404 ()", both marked as from an earlier page load. I did not capture which URLs.
- Last 200 network requests: all 200. The `/v1/live/records?watch=...` requests show `net::ERR_ABORTED` when I navigated away, which looks like a long-lived request being cancelled, not a fault.
- While a deal page sat open, the log showed the same block repeated many times: the record, its history, activities, associated records, 3 comment counts, and a search against 9 objects (contacts, companies, deals, tickets, products, orders, invoices, quotes, services). Worth a look by engineering; I saw no visible slowness from it.

Layout:
- Horizontal overflow on the deal record page at 1440: false.
- Record tab strip at 1440 with the sidebar expanded: the "Changes" tab button ends at x = 1249 px while the middle column is narrower, so "Automations" and "Changes" are cut off (see finding).

Contrast on a contact record page (white background):
- Body text and values, rgb(11, 18, 32): 18.72
- Muted text (property labels 12px, "--" empty values 14px, timestamps 12px, empty-state text 13px, inactive tabs 14px), rgb(71, 84, 103): 7.69
- All pass WCAG 4.5.

House rules checked along the way: dropdowns were the app's own menu control everywhere I went (rule 2); archive used the app modal (rule 3); table search wrote `?s=uxt-02` to the URL (rule 8); association wording was "Associate an existing contact" (rule 7). No violations seen.

## 3. Findings

### A picked dropdown value is not saved until you click somewhere else
- Where: https://crm.profitpad.com/objects/tasks/0000000066 (same on the deal Stage property)
- Steps: 1. Open a task record. 2. Click the Status value. 3. Pick "Completed" from the menu. 4. Without clicking anything else, go to another page (I went to /objects/tasks).
- Saw: After picking, the field stayed open showing "Completed" with its border, and no "Saved" toast appeared, even after waiting 3 seconds on a second try with Priority. The tasks table then showed Status "--" for the task, and reopening the record showed Status "--". The value only saved, with the "Saved" toast, once I pressed Tab or clicked blank space.
- Expected: Choosing an option is the commit. The menu closes, the field returns to rest and "Saved" shows.
- Metric: 6 Feedback
- Severity: major
- Fix: Save as soon as an option is chosen in a single-value dropdown and close the editor. If a pending state must exist, warn before navigating away with unsaved inline edits.
- Effort: S
- Confidence: saw it myself twice

### A date typed as 12/31/2026 is silently saved as Jan 1, 2026
- Where: https://crm.profitpad.com/objects/deals, Create deal panel, Close date
- Steps: 1. Click "Create deal". 2. Click the Close date field (placeholder "YYYY-MM-DD"). 3. Type 12/31/2026. 4. Press Tab or Enter.
- Saw: The field showed "Jan 1, 2026" and its text value became "2026-01-01". No error, no warning. Typing 2026-12-31 gave "Dec 31, 2026" correctly. Typing "next friday" and pressing Tab simply emptied the field with no message.
- Expected: Common formats (12/31/2026, Dec 31 2026, 31 Dec) are understood, or the field refuses them with a message that says which format to use. Never a different date than the one typed.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Parse the usual regional formats according to the user's locale; when the text cannot be read, keep it in the field, mark it red and say "Use YYYY-MM-DD, for example 2026-12-31". Never fall back to a partial parse.
- Effort: M
- Confidence: saw it myself twice

### Escape does not cancel an inline edit on a record page, and clicking away saves it
- Where: https://crm.profitpad.com/objects/companies/0000030d75 and https://crm.profitpad.com/objects/contacts/00000f636c
- Steps: 1. Open a record. 2. Click the pencil for Job title (or Domain, Street 1, City). 3. Type "Discard Title". 4. Press Escape. 5. Click blank space on the page.
- Saw: After Escape the editor stayed open with my text still in it (I confirmed the Escape key reached the page). Clicking away then saved it, with the "Saved" toast. There is no Cancel button on these text editors. In the table on /objects/contacts the same Escape does cancel a cell edit, and the Phone editor on the record page has its own "Cancel" and "Save" buttons.
- Expected: Escape always abandons the edit and restores the old value, everywhere.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Handle Escape in every record-page property editor (text, address, dropdown) to revert and close. Consider an "Undo" action on the "Saved" toast.
- Effort: S
- Confidence: saw it myself twice

### "Create" saves a completely empty company
- Where: https://crm.profitpad.com/objects/companies
- Steps: 1. Click "Create company". 2. Type nothing. 3. Click "Create".
- Saw: A record was created at once and I landed on a page titled "#0000030d75" with every property "--". The contact panel, by contrast, says "Give a name, an email or a phone." and keeps "Create" greyed out until something is typed. The deal panel also had "Create" enabled while empty.
- Expected: Create is disabled, or explains what is needed, until at least the name is filled, the same way on every object.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Apply the contact panel's rule to every object: require the name (or the object's identifying property), show the one-line hint under the panel title, keep "Create" disabled until met.
- Effort: S
- Confidence: saw it once

### A deal cannot be associated with a company or contact while creating it
- Where: https://crm.profitpad.com/objects/deals, Create deal panel
- Steps: 1. Click "Create deal". 2. Read the fields.
- Saw: Fields are Name, Amount, Currency, Pipeline, Stage, Close date, Owner. Nothing for company or contact. After creating I needed 6 more clicks on the record page to associate one company and one contact. Creating from the "+" on a company's Contacts card does associate automatically, but the panel does not say so anywhere.
- Expected: The create panel offers "Company" and "Contact" pickers for a deal, and when opened from an association card it shows a line such as "Will be associated with UXT-02 Acme Test".
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Add an Associations section to the create panel (searchable pickers for the object's main associations), prefilled and visible when opened from a card.
- Effort: M
- Confidence: saw it once

### No one-click way to complete a task
- Where: https://crm.profitpad.com/objects/deals/0000049431?tab=tasks and https://crm.profitpad.com/objects/tasks/0000000066
- Steps: 1. Create a task from a deal. 2. Try to mark it done from the stream. 3. Expand the entry. 4. Click the "Status" value in the expanded card. 5. Click "Open". 6. Click Status, pick "Completed", click away.
- Saw: The stream row has no checkbox. The expanded card shows Type, Status, Priority and Due at as "--" but clicking Status there did nothing. The task record page has no "Complete" button either. Completing took 5 clicks. A search of the page for "complete" found nothing.
- Expected: A round checkbox on every task row in the stream and in the tasks table; one click completes, with a brief strike-through and an Undo.
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Add a complete checkbox to task rows (stream, table, record header). Make the property values in the expanded stream card editable in place.
- Effort: M
- Confidence: saw it once

### Moving a deal's stage is a plain dropdown buried in the property list
- Where: https://crm.profitpad.com/objects/deals/0000049431
- Steps: 1. Open a deal. 2. Look for the pipeline. 3. Click the Stage value in "About this deal", pick "Qualified", click away. 4. Repeat with "Closed won".
- Saw: There is no stage bar or pipeline indicator on the deal page. Stage is the fifth property in the left column. Each move took 3 clicks. Reaching "Closed won" showed only the usual "Saved" toast; the Close date stayed "Dec 31, 2026" and nothing in the Activity stream recorded either stage move (they appear only under the "Changes" tab).
- Expected: A clickable stage bar across the top of a deal, one click per move, a clear won or lost state, and stage moves written into the Activity stream.
- Metric: 10 Delight
- Severity: major
- Fix: Add a stage stepper to the deal header (and any object with a pipeline). On Closed won, offer to set the close date to today and show a small moment of celebration. Add stage changes to the Activity stream.
- Effort: L
- Confidence: saw it once

### A logged call shows up as "#000000007d", with no owner and no time
- Where: https://crm.profitpad.com/objects/deals/0000049431?tab=calls and https://crm.profitpad.com/objects/calls/000000007d
- Steps: 1. On a deal click "Call". 2. Type notes, pick Type "Call". 3. Click "Log call". 4. Read the stream entry, then open the call record.
- Saw: The stream entry's title is "#000000007d" (the note next to it is titled "Note", the task by its name). On the call record Name, Direction, Status, Started at, Ended at and Owner are all "--", although I logged it a moment ago. The note record likewise shows Owner "--" and the title "#0000000065". No stream entry says who did it.
- Expected: "Call, logged by Chris Becher" with the time defaulting to now and the owner defaulting to me.
- Metric: 6 Feedback
- Severity: major
- Fix: Default Started at to now and Owner to the signed-in user for calls and notes. Give calls and notes a readable title in the stream ("Call with UXT-02 Rita Tester", "Note by Chris Becher") and never show a raw id as a title.
- Effort: S
- Confidence: saw it once

### Arrow keys do nothing in the search palette or the association picker
- Where: https://crm.profitpad.com (⌘K palette), and the Companies card picker on https://crm.profitpad.com/objects/deals/0000049431
- Steps: 1. Press ⌘K. 2. Type "rita tester"; one result shows. 3. Press Down arrow, then Enter. Also: 1. On a deal click "+" on Companies, "Associate an existing company". 2. Type "UXT-02". 3. Press Down arrow, then Enter.
- Saw: In both places nothing was highlighted and Enter did nothing. In the palette, Tab moved focus to the result (with a blue outline) and Enter then opened it. In the picker I had to click the result. The app's own dropdowns do respond to arrows and Enter.
- Expected: The first result is highlighted as soon as results arrive; Up and Down move; Enter opens or picks.
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Add arrow-key roving highlight and Enter to both lists, with the first result preselected.
- Effort: S
- Confidence: saw it once

### Three different inline editors for one job
- Where: https://crm.profitpad.com/objects/contacts/00000f636c
- Steps: 1. Edit Job title (text). 2. Edit Phone. 3. Edit a dropdown such as Status on a task.
- Saw: Text saves on Enter, Tab or click-away with no buttons. Phone shows "Cancel" and "Save" buttons. Dropdowns need a pick and then a click-away. In tables, a click selects the cell and a pencil opens the editor, and Escape cancels there.
- Expected: One model: Enter or click-away saves, Escape cancels, a pick in a menu saves at once, the same on record pages and in tables.
- Metric: 5 Consistency
- Severity: minor
- Fix: Write down one inline-edit contract and bring all editors to it.
- Effort: M
- Confidence: saw it once

### No message after a record goes to the recycle bin, and the breadcrumb then leads with the deleted record
- Where: https://crm.profitpad.com/objects/deals after archiving https://crm.profitpad.com/objects/deals/0000049431
- Steps: 1. Open a record. 2. Record actions, "Archive", "Move to recycle bin".
- Saw: I was returned to the table with no toast (screenshots at 0.6 and 1.5 seconds after confirming showed none). The breadcrumb at the top read "UXT-02 Acme Widget deal > Deals" and, for a task, "Write a proposal for UXT-02 Acme Widget deal > Tasks", so the record I just removed appears as the parent of the table.
- Expected: A toast "Moved to recycle bin" with "Undo", and a breadcrumb that does not point back at a deleted record.
- Metric: 6 Feedback
- Severity: minor
- Fix: Show the toast with Undo. Drop archived records from the breadcrumb trail.
- Effort: S
- Confidence: saw it myself twice

### "Archive" in the menu, "recycle bin" in the dialog, and the dialog does not name the record
- Where: Record actions menu on any record, for example https://crm.profitpad.com/objects/contacts/00000f636c
- Steps: 1. Click the three-dot Record actions button. 2. Click "Archive".
- Saw: Menu items "Merge", "Clone", "Archive". The dialog says "Move this record to the recycle bin?", "You can restore it from the recycle bin later.", button "Move to recycle bin".
- Expected: One term for one thing, and the record's name in the question.
- Metric: 3 Plain language
- Severity: minor
- Fix: Rename the menu item "Move to recycle bin" and title the dialog 'Move "UXT-02 Rita Tester" to the recycle bin?'.
- Effort: S
- Confidence: saw it myself twice

### Record tabs are cut off with no way to see there are more
- Where: https://crm.profitpad.com/objects/deals/0000049431 at 1440 wide
- Steps: 1. Open a deal with the sidebar expanded. 2. Read the tab strip above the stream.
- Saw: "Activity, Calls 1, Emails, Notes 1, Tasks 2, Form submissions" then a clipped "A". "Automations" and "Changes" are off the edge; measured, the "Changes" button ends at x = 1249 px, past the column. With the sidebar collapsed the strip still ended in a clipped "Ch". No arrow, fade or "More" control.
- Expected: Tabs that do not fit collapse into a "More" menu, or the strip shows a fade and scroll arrows.
- Metric: 2 Findability
- Severity: minor
- Fix: Add an overflow "More" menu to the record tab strip.
- Effort: S
- Confidence: saw it myself twice

### New deal, call and task forms default every dropdown to "None"
- Where: Create deal panel on https://crm.profitpad.com/objects/deals; call and task composers on a deal page
- Steps: 1. Open "Create deal". 2. Open the task composer. 3. Open the call composer.
- Saw: Deal: Currency "None", Pipeline "None" (only one pipeline, "Sales pipeline", exists), Stage "None". Task: Type, Status and Priority "None". Call: Type "None" although I pressed the "Call" button (options are "Call" and "Meeting"), Direction "None", Status "None", Started at empty. Saved records then show "--" for all of them.
- Expected: Sensible defaults: the only pipeline and its first stage, base currency, task Status "Not started", call Type "Call" and Started at now.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Add defaults per property and preselect when only one option exists.
- Effort: S
- Confidence: saw it once

### The Activity stream leaves out the things a rep most wants to see
- Where: https://crm.profitpad.com/objects/deals/0000049431 and https://crm.profitpad.com/objects/contacts/00000f636c
- Steps: 1. On a deal, associate a company and a contact, change the stage twice, log a call. 2. Read the deal's Activity tab. 3. Open the associated contact and read its Activity tab.
- Saw: The deal's Activity tab showed only the task, note, call and "Created". Stage moves and associations appear only in "Changes". The contact's Activity showed only "Created" and "This contact was created by Chris Becher in the CRM."; the call I logged on her deal is not there. A task made by an automation appeared at the top under "Fri, Dec 4" (its due date) while showing the time "1:34 AM", with nothing saying an automation made it.
- Expected: Stage changes in the stream; activity on a deal also visible on its contacts (or an easy way to associate the call with the contact while logging); upcoming items under a clear "Upcoming" heading; automation-made items labelled.
- Metric: 6 Feedback
- Severity: minor
- Fix: Add stage and owner changes as compact stream rows; add "Also associate with" chips to the call, note and task composers, preticked with the record's contacts and company; label the future group "Upcoming".
- Effort: M
- Confidence: saw it once

### Changes tab shows raw timestamps and system names
- Where: https://crm.profitpad.com/objects/deals/0000049431?tab=changes
- Steps: 1. Open a deal. 2. Click "Changes".
- Saw: Times as "2026-12-02T01:34:41-05:00". An actor named "system:calculation". Rows "Note associated #0000000065" and "Call associated #000000007d". A badge "CRM UI" on every row I made.
- Expected: "Today 1:34 AM" with the exact time on hover, "Calculated automatically", and readable names for notes and calls.
- Metric: 3 Plain language
- Severity: minor
- Fix: Format times like the Activity stream does; give system actors friendly names; show a note's first words instead of its id.
- Effort: S
- Confidence: saw it once

### The search palette does not find tasks, and forgives no typos
- Where: https://crm.profitpad.com, ⌘K
- Steps: 1. Create a task named "UXT-02 Send widget quote to Rita". 2. Press ⌘K, type "widget quote". 3. Type "acme widgt".
- Saw: "No matches." for both. "uxt-02" returned Contacts 1, Companies 1, Deals 1 but neither of the two tasks with UXT-02 in their name. Results show the name only, with no email, company or amount beside it.
- Expected: Tasks (and ideally notes) are searchable; a near miss still finds "UXT-02 Acme Widget deal"; each result carries one line of context.
- Metric: 2 Findability
- Severity: minor
- Fix: Include tasks in the palette, add a secondary line per result, add fuzzy matching, and make the empty state say what is searched, as the table empty state already does.
- Effort: M
- Confidence: saw it once

### A selected table cell looks focused but the keyboard still types into the search box
- Where: https://crm.profitpad.com/objects/contacts?s=uxt-02
- Steps: 1. Type "uxt-02" in "Search contacts". 2. Double-click the Last name cell of the row; it gets a blue border and a pencil. 3. Press Enter, then type X.
- Saw: The X went into the search box ("uxt-02X"), the URL became `?s=uxt-02X` and the table emptied to 'No contacts match "uxt-02X"'. Double-click did not open the editor; only the pencil did.
- Expected: A selected cell owns the keyboard: Enter or typing starts editing; double-click edits.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Move keyboard focus to the cell on selection; Enter, F2, typing and double-click open the editor.
- Effort: M
- Confidence: saw it once

### Opening the create panel from a record page squeezes the activity column to a sliver
- Where: https://crm.profitpad.com/objects/companies/0000030d75
- Steps: 1. Open a company. 2. Click "+" on the Contacts card, "Create contact".
- Saw: The panel pushed the page instead of covering it. The stream column shrank so the tabs read "Activity, Calls, Emails, Not" and the created line wrapped to "This company was / created by Chris / Becher in the CRM."
- Expected: The panel overlays the page with a soft scrim, or the layout drops the right column rather than crushing the middle one.
- Metric: 4 Visual hierarchy
- Severity: polish
- Fix: Overlay the panel on record pages.
- Effort: S
- Confidence: saw it once

### Small touches
- Where: several
- Steps: as noted per item
- Saw: (a) Call composer field "Duration (seconds)"; reps think in minutes. (b) Pressing Enter in the Close date field of the create deal panel committed the date and then opened the Owner dropdown. (c) Tab out of an inline text edit lands on the next property's pencil button, so a second key (Enter) is needed to keep editing down the list. (d) The association picker lists names only; the seed data has three companies named "Contoso Labs" that would be indistinguishable there (inferred, I did not search for them in the picker). (e) Note and call record pages carry "Form submissions" and "Automations" tabs. (f) Expanding a task in the stream adds `&pc_0033=0000000066` to the URL. (g) In the expanded task card the title wraps to three lines because "Copy link", "Open" and the date share its row. (h) The avatar for "UXT-02 Acme Test" reads "UT".
- Expected: Minutes for duration; Enter in a date field only commits; Tab moves straight into the next editor; a second line of context in pickers; only relevant tabs; readable URL keys.
- Metric: 9 Craft
- Severity: polish
- Fix: As listed under Expected.
- Effort: S
- Confidence: saw it once

## 4. Already great

- The inline composers for call, note and task open in place under the right tab, focus the first field, and save with ⌘+Enter. Note and task creation were each one click plus typing.
- The "+" menu on association cards: "Create contact" and "Associate an existing contact". Exactly the right two choices, and creating from a company's card associates the new contact without asking.
- Validation wording in the create panel: 'Email: "not-an-email" is not a valid email address', shown right under the field, with my other input kept.
- The create panel is fully keyboard drivable: Tab between fields, Enter opens the app dropdown, arrows and Enter pick, "⌘+Enter to create" is printed in the footer.
- Phone formatting: typing 4165550142 became "+1 416-555-0142".
- The "Saved" toast after an inline edit is small, quick and unambiguous.
- Table search empty state: 'No contacts match "uxt-02X"', "The search looks at name, first name, last name, email, phone.", and a "Clear search" button. Search text lives in the URL.
- The recycle bin confirmation is the app's own modal with a reassuring line, "You can restore it from the recycle bin later."
- Speed. Everything felt instant; in-app navigation to a table measured 57 ms.
- Breadcrumb from a deal into its task ("Deals > UXT-02 Acme Widget deal > UXT-02 Send widget quote to Rita") with a back link to the deal.
- The task row in the stream shows a green "Completed" pill once done.
- Contrast is comfortable everywhere I measured (7.69 for muted text).

## 5. Big ideas

1. A stage bar on deals. A clickable stepper across the top of the deal page (and a board view of the pipeline) would turn the most frequent action of a rep's day from 3 hidden clicks into 1 obvious one, and gives a place for a won or lost moment.
2. One inline-edit contract. Enter or click-away saves, a menu pick saves at once, Escape cancels, the toast offers Undo. Apply it to record pages, tables and stream cards alike.
3. Tasks as first-class to-dos. A checkbox on every task row, a "My tasks today" list on Home, natural due dates ("tomorrow", "fri"), and sensible defaults (Status "Not started", owner me).
4. Associations at the moment of creation and logging. Company and contact pickers in the create deal panel; "Also associate with" chips on call, note and task composers so one call lands on the deal, the contact and the company timelines together.
5. A stream that tells the story. Who did it on every row, stage and owner changes inline, readable titles for calls and notes, an "Upcoming" group for future tasks, and automation-made items labelled as such.

## 6. Not covered

- The email composer ("Email" button): not opened, to stay well clear of sending. UXT-10 covers it.
- Restoring from the recycle bin, merge, clone, property history buttons: seen but not exercised (UXT-04's area).
- Bulk edit, filters and view tabs in tables (UXT-03's area).
- Phone and tablet widths, dark mode.
- Whether a "Moved to recycle bin" toast appears and vanishes in under 0.6 seconds: my earliest screenshot after confirming was at 0.6 seconds and showed none.
- The two console errors (400 and 404): I did not capture their URLs.
- Shared-account noise: the Deals table opened with a Stage "Qualified" filter I had not set, and the sidebar switched between expanded and collapsed between my page loads. Other testers were using the same account at the same time, so I could not tell whether this is remembered state behaving well or a fault, and I have not reported it as a finding.
- An automation ("Example: proposal task for qualified deals", shown in the Changes tab) fired by itself when my deal reached "Qualified" and created a task. I did not run or enable anything; it was already on.

## 7. Cleanup

Created, and all moved to the recycle bin through Record actions > Archive:
- Company "UXT-02 Acme Test" (0000030d75)
- Contact "UXT-02 Rita Tester" (00000f636c), uxt02.rita@example.test
- Deal "UXT-02 Acme Widget deal" (0000049431)
- Task "UXT-02 Send widget quote to Rita" (0000000066)
- Task "Write a proposal for UXT-02 Acme Widget deal" (0000000067), created by the existing automation when the deal reached Qualified
- Note 0000000065 and call 000000007d

Verified afterwards: the ⌘K palette returns "No matches." for "uxt-02" and the tasks table shows 'No tasks match "uxt-02"'. The records are in the recycle bin, not permanently deleted. No emails were sent, no users invited, no settings changed. My browser tab is closed and its viewport was reset.
