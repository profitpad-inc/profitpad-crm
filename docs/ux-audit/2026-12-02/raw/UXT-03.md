# UXT-03 Table power user

Tested on https://crm.profitpad.com at 1440 by 900, desktop, light theme, signed in as the shared seed account. Tables covered: contacts (in depth), companies and deals (look and consistency only), lists (table and two list pages).

## 1. Scores

| Page or flow | 4 Visual hierarchy | 5 Consistency | 6 Feedback | 8 Speed for regulars | Reason |
|---|---|---|---|---|---|
| Contacts table, at rest | 4 | 4 | 4 | 4 | Calm, dense, readable; title, count, tabs and toolbar are in a clear order. Headers truncate ("Record …") while there is room |
| Search | 4 | 5 | 4 | 5 | Live, lands in `?s=`, survives reload, and the empty state says which fields are searched |
| Sorting, resize, column menu | 4 | 4 | 3 | 3 | Works and persists, but a sort can never be cleared, and the header menu has only three items |
| Edit columns dialog | 4 | 5 | 4 | 4 | Two panes, switches, drag to reorder, Apply greyed until changed. Dialog is short for a 900px screen |
| Advanced filters | 4 | 3 | 3 | 4 | Strong operator set and associated-object filters; text needs Enter while dropdowns apply at once; bad numbers silently become 0 |
| View tabs | 3 | 4 | 2 | 2 | Create, rename and delete work. No reorder found, and every tweak (filters included) saves silently into the tab, even "All contacts" |
| URL state, back, forward, reload | n/a | 4 | 3 | 3 | Reload and forward restore the view. Back skips every filter step and leaves the table. A clean URL cannot override saved filters |
| Paging | 3 | 4 | 3 | 3 | "100 of 122 shown" plus "Load more" is quick (65ms) but there is no way to select all matching records, and the footer vanishes when everything is loaded |
| Row selection and bulk bar | 5 | 4 | 4 | 4 | Shift-click range works, the bar replaces the toolbar cleanly, counts are in every label |
| Bulk edit | 4 | 4 | 3 | 3 | Honest copy and a "Saving…" state, but one property at a time, buttons jump as helper text changes, and an empty value is one click from wiping a property |
| Bulk delete | 4 | 5 | 4 | 4 | Own modal, exact count on the button, says records go to the recycle bin. No Undo on the toast |
| Inline cell edit | 4 | 4 | 4 | 3 | Text pre-selected, Enter saves, "Saving…" shows. Focus is lost after saving, so no keyboard run down a column |
| Export dialog | 4 | 5 | n/a | 4 | Clear choices with counts ("This view's records (10)"); not submitted (see Not covered) |
| Lists: create, static, dynamic | 3 | 3 | 2 | 3 | Excellent plain explanations of static and dynamic, but the new dynamic list sits on "Working out its members…" until a manual reload, counts disagree, and raw JSON shows in the lists table |
| Companies and deals tables | 4 | 5 | n/a | 4 | Same controls and look as contacts. Money is left aligned and there are no column totals |

## 2. Measurements

- First load, `/objects/contacts`: `responseStart` 8 to 15ms, `domContentLoadedEventEnd` 19 to 25ms, `loadEventEnd` 20 to 25ms, transferSize 300 bytes (the shell is served from cache; table rows arrive after this, visibly within the 2 seconds I waited each time).
- In-app navigation, Companies to Contacts by the sidebar link: 113ms from click to rows on screen. A spinner element was present during the load. My probe also matched the word "Loading" somewhere in the main area's text during that load; I could not tell whether it was visible or screen-reader text, so treat house rule 4 as unverified here.
- "Load more" (rows 101 to 121): 65ms from click to rows.
- Console errors: 0 on the pages I read the log for (contacts table at the end of the run). Failed requests: none seen in the buffered network log (the buffer only held the last requests).
- Horizontal page overflow at 1440px on contacts with search: false. The table scrolls sideways inside its own frame (2252px of columns in a 1174px frame) with the first column pinned.
- Contrast on the companies table (computed): cell text and name link 18.72 (13.5px); column headers, record count and "Add view" 7.69 (12 to 13px); primary button text 6.70; search placeholder `rgb(117,117,117)` on `rgb(238,241,245)` = 4.07, below 4.5.
- Sizes: table row 38px high, row checkbox 15 by 15px.
- Native `select` elements on the contacts table: 0.
- Clicks versus shortest path:
  - Create 10 contacts: about 4 actions each (open panel, type, ⌘+Enter, then go back to the table), because Create always opens the new record. With a "create another" option it would be 2.
  - Filter by one text property: Filters, Add filter, type property name, Enter, pick operator (2 clicks), type value, Enter = 5 clicks and 2 Enters. Fine.
  - Static list from selected rows when the list does not exist yet: cannot be done from the dialog; 1 detour to Lists > Create list (5 clicks), then back, reselect, Add to list (4 clicks). Shortest sensible path would be 3 clicks with "New list" in the picker.
  - Clear a sort: impossible (0 paths found).
  - Reorder view tabs: impossible (0 paths found).

## 3. Findings

### Filters, sort and column widths save silently into the tab, so "All contacts" and "All deals" stop showing all records
- Where: https://crm.profitpad.com/objects/contacts and https://crm.profitpad.com/objects/deals
- Steps: 1. Open `/objects/contacts` on the "All contacts" tab. 2. Filters > Add filter > Last name > "starts with" > type `Tester0`, Enter. 3. Type a clean address with no filters, `https://crm.profitpad.com/objects/contacts`, and load it.
- Saw: The address is rewritten to include my `?filters=` again and the tab named "All contacts" shows "9 records" with a "Filters 2" badge. Nothing told me the filter was being saved. Separately, when I first opened `/objects/deals` I landed on "All deals" showing "9 records" with "Filters 1" (Stage is any of Qualified), a filter I never set, left there by someone else using the same account. Sort and column width behave the same way.
- Expected: A tab called "All contacts" always shows all contacts. Ad hoc filters stay in the URL only; a tab changes only when I press something like "Save view", with a visible "Unsaved changes" marker and a "Reset" control.
- Metric: 6 Feedback
- Severity: major
- Fix: Make the default "All …" tab unfilterable in its saved state (filters there live only in the URL). On custom tabs, show a dot or "Modified" chip plus "Save" and "Reset" when the state differs from the saved one. When a URL carries no `filters` param, do not inject saved ones into the default tab.
- Effort: M
- Confidence: saw it myself twice

### A new dynamic list stays on "Working out its members…" and "0 contacts" until the page is reloaded
- Where: https://crm.profitpad.com/objects/lists/<id>, reached from contacts > Filters > Save as list
- Steps: 1. On contacts add the filter Lifecycle stage is any of Customer. 2. Filters panel > Save as list > name it > Enter. 3. Wait on the list page.
- Saw: Toast "List saved. Its members are worked out within half a minute." The page then showed "0 contacts", "Working out its members…" and "No contacts match the filters yet. Change them on the left, or refresh if you just saved." while the footer said "14 contacts match now; the list catches up on its next refresh". After more than 30 seconds nothing changed. A browser reload showed "14 contacts" and "Refreshed just now".
- Expected: The page polls and fills in by itself, with a spinner in the members area while it waits.
- Metric: 6 Feedback
- Severity: major
- Fix: Poll the list's refresh status every few seconds while it is "working", then swap in the members and the count. Replace the "No contacts match" empty state with a spinner and "Finding members…" during that time.
- Effort: S
- Confidence: saw it once

### The no-results message blames the search when a filter is the cause
- Where: https://crm.profitpad.com/objects/contacts?s=UXT-03&filters=…
- Steps: 1. Search `UXT-03` (10 results). 2. Add filter Last name starts with `Tester0` (9 results). 3. Add filter Created at "is in the last" `0` days.
- Saw: "No contacts match "UXT-03"", "The search looks at name, first name, last name, email, phone." and one button, "Clear search". The search did match; the filters emptied the table.
- Expected: A message that names both causes and offers both exits.
- Metric: 3 Plain language
- Severity: major
- Fix: When filters are active, say "No contacts match your search and 2 filters" with "Clear search" and "Clear filters" buttons; when only filters are active, say so.
- Effort: S
- Confidence: saw it once

### No way to select every matching record, only the rows loaded so far
- Where: https://crm.profitpad.com/objects/contacts
- Steps: 1. Open contacts with more than 100 records. 2. Tick the header checkbox.
- Saw: The header checkbox is labelled "Select all 100 shown". Footer: "100 of 122 shown" and "Load more". After Load more the label became "Select all 121 shown". There was no "Select all 122" offer.
- Expected: After ticking the header box, a line such as "100 selected. Select all 122 that match" so bulk edit, add to list and delete can act on the whole result.
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Add the "select all matching" banner in the bulk bar and let bulk actions run on the filter rather than on loaded row ids.
- Effort: M
- Confidence: saw it myself twice

### A sort can never be removed
- Where: https://crm.profitpad.com/objects/contacts
- Steps: 1. Click the Name header (ascending). 2. Click again (descending). 3. Click again. 4. Open the header's ⋮ menu.
- Saw: The third click went back to ascending. The menu offers only "Sort ascending", "Sort descending" and "Remove column". The table first showed newest records on top with no sort arrow; once sorted I could not get back to that.
- Expected: A third click, or a "Clear sort" menu item, returns to the default order.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Cycle ascending, descending, none on header click and add "Clear sort" to the column menu; mark the current direction in the menu.
- Effort: S
- Confidence: saw it myself twice

### View tabs cannot be reordered
- Where: https://crm.profitpad.com/objects/contacts?view=<id>
- Steps: 1. Add view "UXT-03 view A", then "UXT-03 view B". 2. Drag the second tab to the left of the first. 3. Open the tab's ⋮ menu.
- Saw: The drag did nothing. The menu holds "Save as new view", "Rename" and "Delete" only. No element in the tab strip is marked draggable.
- Expected: Drag to reorder, or "Move left" and "Move right" in the menu.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Make tabs draggable (the Edit columns dialog already has a good drag pattern) and add keyboard-reachable move items to the menu.
- Effort: M
- Confidence: saw it once

### "Add to list" cannot make a new list
- Where: https://crm.profitpad.com/objects/contacts, bulk bar > Add to list
- Steps: 1. Tick some contacts. 2. Add to list. 3. Open the "Static list" picker.
- Saw: Dialog "Add 10 contacts to a list" lists only existing static lists ("Customers (13)", "test (1)"). There is no way to create one. I had to leave, go to Lists > Create list, come back and reselect.
- Expected: "New list…" at the foot of the picker, creating a static list and adding the rows in one go.
- Metric: 2 Findability
- Severity: minor
- Fix: Add a "Create new static list" row to the picker with an inline name field.
- Effort: S
- Confidence: saw it once

### Bulk edit: the buttons jump when the helper line appears or disappears, and a click outside discards the dialog
- Where: https://crm.profitpad.com/objects/contacts, bulk bar > Edit all
- Steps: 1. Tick rows > Edit all > choose Job title. 2. Note where "Update 9 records" sits. 3. Type a value. 4. Click where the button was.
- Saw: With the value empty the dialog shows "Left empty, this clears job title on every selected record." Once I typed, that line vanished and the footer buttons moved up about 55px. My click landed on the dimmed backdrop; the dialog closed, nothing was saved and nothing said so.
- Expected: Buttons that do not move, and a typed-in dialog that does not close on a stray outside click.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Reserve the helper line's height (swap its text rather than removing it), and ignore backdrop clicks once the form is dirty, or ask first.
- Effort: S
- Confidence: saw it myself twice

### Bulk edit will blank a property on every selected record with one click
- Where: https://crm.profitpad.com/objects/contacts, bulk bar > Edit all
- Steps: 1. Tick rows > Edit all. 2. Choose Job title. 3. Leave "New value" empty.
- Saw: "Update 9 records" is enabled at once, next to the note "Left empty, this clears job title on every selected record." The button label does not change, and there is no Undo afterwards (the toast is just "10 records updated").
- Expected: Clearing is a deliberate choice, and the button says what will happen.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Keep the button disabled until a value is typed or a "Clear this property" switch is turned on; relabel it "Clear on 9 records" in that case, in the danger style. Add Undo to the toast.
- Effort: S
- Confidence: saw it once

### Invalid number in a date filter silently becomes 0
- Where: https://crm.profitpad.com/objects/contacts, Filters > Created at > "is in the last"
- Steps: 1. Add filter Created at, operator "is in the last". 2. Type `abc-1` in the Days box, press Enter.
- Saw: The box showed `0`, the filter applied as "last 0 days" and the table emptied. No message. The box is a browser number field with native spinner arrows.
- Expected: Reject the entry with "Enter a whole number of 1 or more", keep the filter unapplied.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Validate before applying; give the field a minimum of 1; use the app's own stepper styling or none.
- Effort: S
- Confidence: saw it once

### Back skips every search and filter step and leaves the table
- Where: https://crm.profitpad.com/objects/contacts
- Steps: 1. From a contact record go to the contacts table. 2. Search, add two filters. 3. Press the browser Back button.
- Saw: Back went straight to the record page I had been on before the table (`history.length` stayed at 21 through all the filter changes). Forward did bring the filtered table back intact.
- Expected: Each applied filter (not each keystroke) is a history step, so Back undoes the last filter.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Push a history entry when a filter is added, changed or removed and when a search settles; keep replacing for keystrokes.
- Effort: S
- Confidence: saw it once

### Text filters wait for Enter, dropdown filters apply at once, search applies as you type
- Where: https://crm.profitpad.com/objects/contacts, Filters panel
- Steps: 1. Add filter Last name starts with, type `Tester0`, wait 2 seconds. 2. Press Enter. 3. Add filter Lifecycle stage, pick "Customer".
- Saw: Typing alone did nothing (URL and rows unchanged) until Enter; the placeholder does say "Type a value, then Enter". Picking "Customer" applied immediately. The search box beside it filters live.
- Expected: One rule. Text filters should apply after a short pause or on blur, like search.
- Metric: 5 Consistency
- Severity: minor
- Fix: Debounce text and number filter values (about 400ms) and apply on blur; keep Enter as a shortcut.
- Effort: S
- Confidence: saw it once

### Lists table shows raw JSON and lowercase internal names
- Where: https://crm.profitpad.com/objects/lists
- Steps: 1. Open Lists.
- Saw: The "Member columns" column shows `[{"type":"property","property":"owner"},{"ty…` for the list "test". The "Object" column shows `contacts` in lowercase. The header has an "Import" button for lists.
- Expected: No raw data structures on screen; "Contacts" with a capital, as everywhere else.
- Metric: 9 Craft
- Severity: minor
- Fix: Hide "Member columns" from the default columns (or render "4 columns"); show the object's label; drop Import here unless it does something real for lists.
- Effort: S
- Confidence: saw it once

### Static list header count disagrees with its members after the members are deleted
- Where: https://crm.profitpad.com/objects/lists/<id>
- Steps: 1. Add 10 contacts to a static list. 2. Delete those 10 contacts from the contacts table. 3. Open the list.
- Saw: Header "10 contacts" and Settings > Members "10", while the Members tab says "0 contacts" and "No contacts yet. Use Add contacts, fill the list from filters on the left, or tick rows in the contacts table and choose Add to list."
- Expected: One number, or "10 members, 10 in the recycle bin".
- Metric: 6 Feedback
- Severity: minor
- Fix: Count only live records in the header, or explain the difference beside the count.
- Effort: S
- Confidence: saw it once

### List pages are titled "List", and the breadcrumb changes with how you arrived
- Where: https://crm.profitpad.com/objects/lists/<id>
- Steps: 1. Create a list from the contacts Filters panel. 2. Create another from Lists > Create list. 3. Load a list page directly.
- Saw: Browser tab title "List · ProfitPad CRM" in every case. Breadcrumb "Contacts > List" on the first, "Lists > List" on the second, and no breadcrumb row on one direct load of the static list.
- Expected: The list's name in the tab title and breadcrumb, and one fixed trail: "Lists > UXT-03 Static list".
- Metric: 1 Orientation
- Severity: minor
- Fix: Use the record name in both places and derive the trail from the page, not from history.
- Effort: S
- Confidence: saw it once

### "Records must match" starts on opposite settings for static and dynamic lists, with a third wording in the table filter panel
- Where: https://crm.profitpad.com/objects/lists/<id> and the contacts Filters panel
- Steps: 1. Open a new dynamic list. 2. Open a new static list. 3. Open Filters on a table.
- Saw: Dynamic: "any group" with "A group matches when all of its filters do." Static: "every group" with "A group matches when any of its filters does." Table panel footer: "Filters in a group must all match; any group can match."
- Expected: The same default and the same sentence in all three places.
- Metric: 5 Consistency
- Severity: minor
- Fix: Default every new list to "any group" (matching the table panel) and reuse one sentence.
- Effort: S
- Confidence: saw it once

### Opening the Filters panel throws away rows loaded with "Load more"
- Where: https://crm.profitpad.com/objects/contacts
- Steps: 1. Scroll to the bottom, press "Load more" (121 rows). 2. Press Filters.
- Saw: The footer came back as "100 of 121 shown" with "Load more" before I had added any filter.
- Expected: Opening a panel does not reload the table.
- Metric: 6 Feedback
- Severity: polish
- Fix: Only refetch when the applied filters actually change.
- Effort: S
- Confidence: saw it once

### Placeholder shown as a ticked option in pickers
- Where: Filters > Lifecycle stage value picker; bulk bar > Add to list
- Steps: 1. Open either picker before choosing anything.
- Saw: The first row of the menu is the placeholder itself, "Pick values" or "Pick a list", with a tick beside it.
- Expected: Placeholders are not choices.
- Metric: 9 Craft
- Severity: polish
- Fix: Leave the placeholder out of the option list when nothing is selected.
- Effort: S
- Confidence: saw it myself twice

### Column headers truncate when there is room, and the widths start too tight for names
- Where: https://crm.profitpad.com/objects/contacts
- Steps: 1. Open contacts at 1440px.
- Saw: "Record …" in a 129px column (the hidden drag handle and ⋮ reserve the space), "Opted out of marketing em…", and names cut to "UXT-03 Gus Tester…" in a 162px Name column.
- Expected: Headers that fit; a first column wide enough for a normal full name.
- Metric: 4 Visual hierarchy
- Severity: polish
- Fix: Overlay the handle and menu on hover rather than reserving width; default the first column to about 240px.
- Effort: S
- Confidence: saw it myself twice

### Small wording and polish items
- Where: several, named in each line
- Steps: Open each control named below.
- Saw: (a) Delete view dialog says "The view "UXT-03 view A" is deleted." as if already done. (b) Bulk bar says "Edit all" and "Delete all" when only 9 are selected. (c) Text operator "contains exactly". (d) Property picker says "All field types" where the app otherwise says properties. (e) List page tab named "SQL". (f) Rename view opens with the caret at the end rather than the name selected (inline cell edit does select). (g) Table "More options" ⋮ holds a single item, "View archived contacts only", while the delete dialog says "recycle bin". (h) Selection is kept after bulk edit but cleared after add to list. (i) "Add another v…" is cut off in the multi-value filter. (j) Deleting a view shows no toast. (k) Deal amounts are left aligned. (l) Search placeholder contrast 4.07.
- Expected: Future tense in confirmations ("will be deleted"), "Edit 9" and "Delete 9", "contains", one word for archived records, right-aligned money.
- Metric: 3 Plain language
- Severity: polish
- Fix: As listed under Expected, item by item.
- Effort: S
- Confidence: saw it once

## 4. Already great

- Search: live, in `?s=`, restored on reload, and the empty state explains "The search looks at name, first name, last name, email, phone."
- Filters in `?filters=`, restored on reload and by Forward; collapsed filters read as sentences ("**Lifecycle stage** is any of **Customer**").
- The property picker in Filters: type icons, keyboard search plus Enter, and an "Associated objects" tab.
- Date operators: "is on", "is before", "is after", "is between", "is in the last", "is in the next", "is more than", "is known".
- Edit columns dialog: switches, live count, drag to reorder, hover buttons for top, bottom and remove, Apply greyed until something changes, and the note that the first column stays in view.
- Bulk bar: replaces the toolbar cleanly; every label carries the count ("Edit 9 records", "Update 9 records", "Delete 10 contacts?", "Add 10 contacts to a list").
- Shift-click range selection works.
- Delete confirmation is the app's own modal and is reassuring: "The selected contacts are archived (moved to the recycle bin), not removed for good."
- Busy states on buttons: "Saving…", "Adding…", and "Saving…" under an inline cell edit.
- New view dialog copy: "The new view starts with the current columns and sort, and only you can see it." Save is greyed until a name is typed, and greyed again in Rename until the name changes.
- Create list panel: the plain explanations of Dynamic and Static, with examples.
- Export dialog: scope with a count, column choice, "Labels (easy to read, imports back)", and a pointer written as "Settings > Imports and exports".
- Speed: 113ms between tables, 65ms for Load more.
- No native selects, no browser dialogs, and all menus are the app's own style in everything I opened.

## 5. Big ideas

1. Give views an explicit saved state: a "Modified" marker with Save and Reset, a locked "All …" tab, and sharing. This removes the biggest surprise in the area.
2. "Select all N that match" with bulk actions that run on the filter, plus Undo on every bulk toast.
3. Quick filters from the grid: a "Filter by this column" item in the header menu and filter chips above the table, so the common one-condition filter takes two clicks without opening the side panel.
4. Keyboard grid: arrow keys between cells, Enter to edit, Tab to save and move right, so a rep can fill a column without the mouse.
5. A board layout and column totals for deals (sum of Amount per stage), with right-aligned money.

## 6. Not covered

- Export was opened and judged but not submitted: pressing Export downloads a file, which needs the owner's go-ahead. The exported CSV itself was not inspected.
- Number-type filters (for example deal Amount): skipped because filters save into the shared "All deals" tab that another tester was using.
- View tabs, column picker, filters and bulk actions on companies and deals were judged by look and structure only, for the same reason; all hands-on work was on contacts.
- Column reorder by dragging table headers directly (only tested in the Edit columns dialog, where it works).
- Import, "Scan card", and "View archived contacts only" were not opened.
- Tab reorder: my drag was synthetic; a real mouse might behave differently, though no drag affordance or menu item exists.
- Dark mode and small screens (other testers).

## 7. Cleanup

- 10 contacts "UXT-03 Ada Tester01" to "UXT-03 Jo Tester10": deleted with bulk delete. They are in the recycle bin, not purged.
- Views "UXT-03 view A" and "UXT-03 view B2": deleted.
- Lists "UXT-03 Dynamic customers" and "UXT-03 Static list": deleted (in the recycle bin).
- "All contacts" tab: my filters were cleared. Two changes remain because they cannot be undone: the sort is now "Created at" descending (it had no sort before; newest still come first), and the Name column is wider (162px to 268px).
- "All deals" still carries the Stage is any of Qualified filter that was there when I arrived; I left it alone as it is not mine.
- Browser tab closed.
