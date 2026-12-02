# UXT-15 Consistency and accessibility inspector

Desktop tab at 1440 by 900, signed-in session, https://crm.profitpad.com. Session stayed signed in throughout.

Method: one reusable page script (`__s()`) injected once per hard load and re-run after every in-app navigation (history.pushState + popstate, so the script survived) and after opening each dialog. It reports: native `select` elements and where they sit, visible checkboxes split into table row picking versus other and how they are drawn (computed `appearance` and size), Save/Create/Add/Update buttons and whether they are disabled, inputs with no label/aria-label/title, icon-only buttons and links with no accessible name, images without `alt`, horizontal overflow and elements wider than the viewport outside a scroll container, visible text nodes starting with "Loading" (ignoring `.sr-only`), plus a MutationObserver that caught every "Loading" node inserted during a load. A focusin logger recorded tab order, whether focus stayed in an open dialog, and the outline on each focused element.

## 1. Scores

| Page or flow | 5 Consistency | 11 Accessibility | 7 Forgiveness | 6 Feedback | Reasons |
|---|---|---|---|---|---|
| Object tables (17 tables) | 5 | 4 | 4 | 4 | No native selects, row checkboxes only, spinner with sr-only "Loading…", good empty state with "Clear search"; select-all correctly disabled at 0 rows |
| Create side panel | 2 | 3 | 2 | 4 | Contact panel greys Create until changed, Deal and Booking page panels do not; focus leaves the panel after Cancel; inputs rely on a wrapping label that also contains other controls |
| Record page (contact, deal) | 4 | 3 | 2 | 3 | Every property has labelled Edit, History, Copy buttons with 2px rings; Escape does not cancel an edit; Record actions menu is unreachable by keyboard; invalid date silently rolls over; focus drops to body after save |
| Confirm modal (move to recycle bin) | 4 | 2 | 4 | 4 | App modal, Escape closes it, focus starts on Cancel, but Tab walks out of it into the sidebar; no aria-modal |
| Search palette (Cmd+K) | 4 | 2 | 4 | 3 | Fast results, Escape closes, but no highlighted result, arrows and Enter do nothing, input has no accessible name, focus is not returned |
| Settings pages (29) | 4 | 4 | 4 | 4 | Every switch drawn as a switch, every Save greyed until changed; one native select hides inside the shared date picker |
| Settings > Snippets form | 3 | 3 | 3 | 3 | Add snippet greyed until filled, good; invalid shortcut is caught only by the browser's own bubble |
| Settings > Mailboxes, Add shared mailbox modal | 4 | 2 | 4 | 4 | Save greyed until changed, Escape closes; Tab leaves the modal |
| Booking page (new record) | 2 | 4 | 3 | 2 | "Hours not saved yet" and an enabled Save before any change |
| Error and not-found states | 2 | 3 | 2 | 2 | Bare lowercase one-liners for a missing record or object; unknown routes silently land on Home |

## 2. Measurements

House-rule script coverage: 66 surfaces (45 distinct pages and 21 dialogs, panels or popovers). Full table in "House rules by page" below.

| Measure | Result |
|---|---|
| Native `select` elements found | 1 kind: the date picker's month control, class `flatpickr-monthDropdown-months`, `aria-label="Month"`, `appearance: menulist`, 95px wide when open, `tabindex=-1`. Present (hidden until opened) on Settings > Automations (2 copies) and in the Create deal panel (1 copy) |
| Checkboxes not drawn as switches outside table row picking | 0. Every non-table checkbox measured `appearance: none`, 28 by 16px (switch). Table row checkboxes are native 15 by 15px, which the house rule allows |
| Save or Create enabled on a pristine form | 3: Create deal panel ("Create" enabled), Create booking page panel ("Create" enabled), new booking page record ("Save" enabled next to "Hours not saved yet"). 22 other Save buttons were correctly disabled |
| Visible "Loading" text | 0 visible. Every table and record load inserted `<div class="app-loading" role="status"><span class="spinner" aria-hidden="true"></span><span class="sr-only">Loading…</span></div>`, which is correct. One mutation on `/view/#closed-won-by-week` inserted a `custom-view` block whose text started with "Loading"; a 3 second poll after a fresh load did not find it visible, so I am not reporting it |
| Search text reaching the URL | Table search: yes (`?s=UXT-15` restored the box text after reload). Security log event filter: no (picking "Refused sign-ins" left the URL at `/settings/security-log`) |
| Inputs with no accessible name | Search palette input (placeholder "Search records" only). Create-panel text inputs are wrapped in `<label class="prop-row">` (no `for`, no `aria-label`); the browser tool's accessibility tree names them "--" (the placeholder). Inline edit input on the record page: `aria-label` null |
| Icon buttons or links with no accessible name | 0 found on any audited page (sidebar icons, record actions, row actions all carry aria-label or title) |
| Images without `alt` | 0 |
| Horizontal overflow at 1440px | 0 pages. Wide tables (contacts table 2349px) sit inside a horizontal scroll container, as expected |
| Focus escapes a dialog | 3 of 3 tested: Create contact panel (after Cancel goes to "ProfitPad CRM" sidebar link), confirm modal (after "Move to recycle bin"), Add shared mailbox modal (after Cancel). None of the 8 dialogs I opened set `aria-modal` |
| Focus ring present | Buttons and links: 2px solid rgb(29, 78, 216), every one tested. Text inputs: `outline: none`, but the wrapping property row draws a visible blue border (seen in screenshot), so focus is visible |
| Tab stops per property on a record page | 2 to 3 (Edit, History, and Copy on text properties). Reaching "Edit Zip/Postal Code" from the breadcrumb took 30 Tab presses |
| Double-click Create | 1 record created (no duplicate) |
| Browser Back after create | Returned to `/objects/contacts`, panel closed, new row present once |
| Clicks or keys, keyboard-only contact open | Cmd+K, type, Tab, Enter: 3 keys plus typing (shortest possible would be 2 if Enter worked from the input) |

Not taken: navigation timing, contrast ratios, console and network error counts (time went into the keyboard and edge-case probes).

## 3. Findings

### Invalid typed date silently becomes a different real date
- Where: https://crm.profitpad.com/objects/deals/0000049434 (any date property edited inline)
- Steps: 1. Open a deal record. 2. Focus "Edit Close date" and press Enter. 3. Type `2026-13-45`. 4. Press Enter.
- Saw: The property saved as "Feb 14, 2027". No warning, no error, no highlight.
- Expected: Reject the value and say what is wrong, for example "Month must be 1 to 12", keeping the editor open.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Parse the typed date strictly (no rollover) and show an inline error under the field; only save a value that round-trips.
- Effort: S
- Confidence: saw it once

### Create deal and Create booking page allow an empty record
- Where: https://crm.profitpad.com/objects/deals and https://crm.profitpad.com/objects/booking_pages, create side panel
- Steps: 1. Open Deals. 2. Click "Create deal". 3. Without typing anything, click "Create".
- Saw: "Create" was enabled on the empty panel and created a deal titled "#0000049434" with Name, Amount, Currency, Pipeline and Stage all "--". The Create booking page panel also showed "Create" enabled before any input. The Create contact panel, by contrast, keeps "Create" greyed until something is typed (its footer reads "Give a name, an email or a phone.").
- Expected: The same rule on every create panel: Create stays greyed until the form changes and the minimum fields are filled (house rule 5).
- Metric: 5 Consistency
- Severity: major
- Fix: Apply the contact panel's dirty-and-valid check to every object's create panel, with a one-line hint of what is needed.
- Effort: S
- Confidence: saw it once (deal created), saw it once (booking page panel enabled)

### Record actions menu cannot be used with the keyboard
- Where: https://crm.profitpad.com/objects/deals/0000049434 (same menu on contact and booking page records)
- Steps: 1. Tab to the "Record actions" button (three dots). 2. Press Enter: the menu with "Merge", "Clone", "Archive" opens. 3. Press ArrowDown, then Tab.
- Saw: ArrowDown leaves focus on "Record actions". Tab closes the menu and moves focus to "Log call". The menu items are never reachable. The button has no `aria-haspopup` or `aria-expanded`.
- Expected: Enter or ArrowDown moves focus into the menu, arrows move between items, Enter picks, Escape closes and returns focus to the button.
- Metric: 11 Accessibility
- Severity: major
- Fix: Use the same keyboard model as the app's Select menu (which already handles arrows and Enter well on the Security log filter) for every action menu, with menu and menuitem roles.
- Effort: M
- Confidence: saw it myself twice

### Focus walks out of open dialogs
- Where: confirm modal on any record (Archive), Settings > Mailboxes "Add shared mailbox", create side panel on any table
- Steps: 1. Open a record, choose Record actions > Archive. 2. Press Tab repeatedly.
- Saw: Focus goes Cancel, "Move to recycle bin", then "ProfitPad CRM" sidebar link, "Search (⌘K)", "Home", "Contacts", behind the dimmed backdrop. Same after "Cancel" in the Add shared mailbox modal, and after "Cancel" in the Create contact panel. None of these dialogs set `aria-modal`.
- Expected: Tab and Shift+Tab cycle inside the modal; the page behind is inert.
- Metric: 11 Accessibility
- Severity: major
- Fix: Add a focus trap and `aria-modal="true"` (or `inert` on the app shell) to the shared modal and side-panel components.
- Effort: S
- Confidence: saw it myself twice

### Escape does not cancel an inline edit
- Where: https://crm.profitpad.com/objects/contacts/00000f637e (my test contact, now in the recycle bin)
- Steps: 1. Focus "Edit Job title", press Enter. 2. Type "Escape probe". 3. Press Escape, then Escape again.
- Saw: The editor stayed open with "Escape probe" in it and focus in the input both times. Pressing Enter then saved it.
- Expected: Escape restores the old value and closes the editor.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Handle Escape in the inline editor: revert and return focus to the Edit button.
- Effort: S
- Confidence: saw it myself twice

### Search palette ignores arrow keys and Enter
- Where: any page, Cmd+K
- Steps: 1. Press Cmd+K. 2. Type "Lovelace". 3. Press ArrowDown, then Enter.
- Saw: Four results under "Contacts 4" with none highlighted; ArrowDown changed nothing; Enter did nothing and the palette stayed open. Tab does reach the results (as buttons with a 2px ring) and Enter then opens the record. The palette input has no accessible name (placeholder "Search records" only) and the palette has no dialog role. After Escape, focus lands on the page body, not where it was.
- Expected: First result highlighted, arrows move the highlight, Enter opens it, focus returns to the trigger on close.
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Add an active-descendant listbox to the palette, preselect the first result, and restore focus on close.
- Effort: M
- Confidence: saw it myself twice

### Invalid number is silently thrown away
- Where: https://crm.profitpad.com/objects/deals/0000049434, Amount
- Steps: 1. Focus "Edit Amount", press Enter. 2. Type `12abc..5e` (the field accepts the digits, dots and "e"). 3. Press Enter.
- Saw: The editor closed and Amount stayed "--". No message. The input reported `validity.badInput = true`.
- Expected: Keep the editor open and say "Enter a number, like 1250.50".
- Metric: 7 Forgiveness
- Severity: minor
- Fix: On save, check `validity.badInput` and show an inline error instead of discarding.
- Effort: S
- Confidence: saw it once

### Missing record and unknown object show a bare one-line error
- Where: https://crm.profitpad.com/objects/deals/0000049432 and https://crm.profitpad.com/objects/nosuchobject
- Steps: 1. Open either address directly.
- Saw: Only "deals record 0000049432 not found" (also "contacts record 0000049432 not found" for contacts) or "unknown object "nosuchobject"" in a pale red strip at the top of an otherwise empty page. No heading, no way back other than the sidebar.
- Expected: A designed not-found state: "This deal doesn't exist or was moved to the recycle bin", with buttons "Back to Deals" and "Open recycle bin".
- Metric: 3 Plain language
- Severity: minor
- Fix: Shared not-found component using the object's display name and two recovery buttons.
- Effort: S
- Confidence: saw it myself twice

### Unknown routes silently redirect to Home
- Where: https://crm.profitpad.com/nonexistent-route-uxt15 (also a mistyped public booking path, /p/book/C-H1baJ-0iwslJzGZ6LNvQ)
- Steps: 1. Open the address.
- Saw: The app lands on Home ("Welcome back, Chris") with the URL changed to `/`, no notice.
- Expected: A 404 page that says the address was not found, so a broken link is noticed and reported.
- Metric: 1 Orientation
- Severity: minor
- Fix: Catch-all route that renders a not-found page instead of redirecting.
- Effort: S
- Confidence: saw it myself twice

### Date picker month control is a native select
- Where: https://crm.profitpad.com/settings/automations ("Download history" From and To), and the Close date field in the Create deal panel
- Steps: 1. Open Settings > Automations. 2. Click the "From" date field.
- Saw: The calendar opens with "November ⌄ 2026"; the month control is a `<select class="flatpickr-monthDropdown-months" aria-label="Month">` with `appearance: menulist`, so it opens the operating system's list.
- Expected: The app's own menu-style dropdown (house rule 2), or a plain month label with the arrows.
- Metric: 5 Consistency
- Severity: minor
- Fix: Turn off flatpickr's month dropdown (`monthSelectorType: "static"`) or replace it with the app's Select.
- Effort: S
- Confidence: saw it once (DOM measured on the open calendar)

### New booking page opens with Save enabled and "Hours not saved yet"
- Where: https://crm.profitpad.com/objects/booking_pages/0000000007 (my test page, now in the recycle bin)
- Steps: 1. Booking pages > "Create booking page". 2. Type a name, press Cmd+Enter. 3. Look at the footer bar of the new page.
- Saw: "Hours not saved yet" with a blue, enabled "Save" before I changed anything.
- Expected: Defaults saved with the record, Save greyed until a change (house rule 5).
- Metric: 5 Consistency
- Severity: minor
- Fix: Persist default hours on create, or treat the defaults as the pristine state.
- Effort: S
- Confidence: saw it once

### Snippet shortcut errors use the browser's validation bubble
- Where: https://crm.profitpad.com/settings/snippets, "New snippet"
- Steps: 1. Click "New snippet". 2. Fill Name, add "Bad Shortcut!" to the shortcut, type any text. 3. Click "Add snippet".
- Saw: Nothing saved; the shortcut field's `validationMessage` is the browser's "Please match the requested format." and no app-styled error appeared on the page. The field also auto-fills from the name, so my typing was appended to "uxt_15_validation_probe".
- Expected: An inline message under the field: "Use lowercase letters, numbers, _ or -, up to 40 characters."
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Add `noValidate` to the form and render the app's own inline error from the pattern check.
- Effort: S
- Confidence: saw it once

### Focus drops to the page body after an inline save
- Where: https://crm.profitpad.com/objects/contacts/00000f637e
- Steps: 1. Keyboard-edit Job title, press Enter to save.
- Saw: The value saved, and `document.activeElement` became BODY. The next Tab starts from the top of the page.
- Expected: Focus returns to the property's Edit button so the next Tab continues down the list.
- Metric: 11 Accessibility
- Severity: minor
- Fix: After save or cancel, focus the Edit button that opened the editor.
- Effort: S
- Confidence: saw it myself twice (Job title and Last name)

### Security log filter is not kept in the URL
- Where: https://crm.profitpad.com/settings/security-log
- Steps: 1. Open "All events", pick "Refused sign-ins".
- Saw: The table filtered to 1 row, but the URL stayed `/settings/security-log`; a reload or a shared link loses the filter.
- Expected: `?filters=` or `?event=` in the URL (house rule 8).
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Store the event filter in the query string like the object tables do.
- Effort: S
- Confidence: saw it once

### "Archive" in the menu, "recycle bin" in the dialog
- Where: Record actions on any record, for example https://crm.profitpad.com/objects/booking_pages/0000000007
- Steps: 1. Record actions > "Archive".
- Saw: The menu item reads "Archive", the confirm reads "Move this record to the recycle bin?" with "Move to recycle bin". On booking pages the Status property help also says "Draft, Published or Archived", a different meaning of archived.
- Expected: One verb for one action: "Move to recycle bin" in the menu too.
- Metric: 3 Plain language
- Severity: minor
- Fix: Rename the menu item to "Move to recycle bin" (or "Delete").
- Effort: S
- Confidence: saw it myself twice

### A 400-character name turns the record header into a tall column
- Where: https://crm.profitpad.com/objects/contacts/00000f637e
- Steps: 1. Set Last name to a 400-character string with no spaces.
- Saw: Saved without a limit or warning; the header name wrapped into about 20 lines of large bold text, pushing Call, Email, Note, Task far down the card. Browser tab title also showed the full string. No horizontal overflow.
- Expected: Clamp the header to two or three lines with an ellipsis and full text on hover, and a sensible maximum length on name fields.
- Metric: 4 Visual hierarchy
- Severity: polish
- Fix: `-webkit-line-clamp: 2` on the record title plus a max length on name properties.
- Effort: S
- Confidence: saw it once

### Three Tab stops per property slows keyboard editing
- Where: any record page
- Steps: 1. Tab from the breadcrumb down the property list.
- Saw: Each property has "Edit X", "History of X" and, for text, "Copy X" in the tab order. 30 Tab presses reached "Edit Zip/Postal Code".
- Expected: One stop per property (the Edit button), with History and Copy reachable by arrow keys or shown on focus.
- Metric: 8 Speed for regulars
- Severity: polish
- Fix: Roving tabindex inside each property row.
- Effort: M
- Confidence: saw it once

## 4. Already great

- Every non-table checkbox across 29 settings pages, the Edit columns modal, the booking page editor and /scan is drawn as a switch (28 by 16px, `appearance: none`).
- Every Save on settings pages starts greyed (22 buttons checked), including "Save domains", "Save theme", "Save role", "Save payment settings".
- Loading states use a spinner with a screen-reader-only "Loading…" and `role="status"`.
- Icon buttons all have names: "Record actions", "Edit Job title", "History of Name", "Copy Name", "Remove email 1", "Label for phone 1".
- The app's Select (Security log filter) is excellent by keyboard: Enter opens, a search box gets focus, arrows move the highlight, Enter picks.
- Table no-results state: icon, "No contacts match "zzqqxx-no-such"", the fields searched, and "Clear search"; the select-all checkbox is disabled at 0 rows.
- Double-clicking Create made exactly one record; Back after create returns cleanly to the table.
- Escape closes every modal and panel I opened; the confirm modal starts focus on Cancel.
- Cmd+Enter creates from any create panel, and the footer says so ("⌘+Enter to create").

## 5. Big ideas

1. One shared dialog primitive (modal, side panel, palette, action menu) with focus trap, `aria-modal`, Escape, and focus return, so every overlay behaves the same.
2. One validation layer for typed values (dates, numbers, patterns) that never rolls over or silently drops input and always shows the app's own inline message.
3. One create-form rule: greyed Create until dirty and minimally valid, applied by the panel itself rather than per object.
4. A designed not-found and 404 page with recovery actions, replacing raw strings and silent redirects.
5. Make the search palette a true keyboard launcher: preselected first result, arrows, Enter, recent items when empty.

## 6. Not covered

- Public pages (quote, invoice, form, booking): my guessed booking path redirected to Home and I did not find the real public link in time.
- Navigation timing, contrast ratios, console errors and failed requests: not measured.
- Phone and tablet widths (house rule 9) and browser autofill (house rule 10): not tested, other testers own these.
- Settings > Connections, Postmark Email, Embed domains, Inbound webhooks: not run through the script.
- Custom view "Loading" text: seen once in a DOM mutation, could not confirm on screen.
- Whether a screen reader announces the create-panel fields as "First name" (wrapping label) or "--" (what the browser tool reported): I could not run a real screen reader.

## 7. Cleanup

| Created | Removed |
|---|---|
| Contact "UXT-15 DoubleClick" (later renamed to the 400-character test name, job title "Escape probe"), id 00000f637e | Moved to recycle bin |
| Blank deal "#0000049434" (from the empty Create probe), close date "Feb 14, 2027" | Moved to recycle bin |
| Booking page "UXT-15 Booking", id 0000000007, draft, never published | Moved to recycle bin |
| Snippet "UXT-15 validation probe" | Never saved (blocked by validation, then Cancel) |

No filters, sorts or column changes were saved to shared view tabs (the Filters panel and Edit columns were opened and closed with Escape). The Settings > Automations date field was opened and closed without saving. Tab closed, viewport reset.

## House rules by page

Columns: Sel = native selects (visible or hidden), CB = non-table checkboxes not drawn as switches, Save = Save/Create enabled on a pristine form, Load = visible "Loading" text, URL = search or filter text reaching the URL, Name = inputs or icon buttons with no accessible name, Img = images without alt, Wide = element wider than viewport. "ok" = no violation, "n/a" = nothing of that kind on the page.

| Page or dialog | Sel | CB | Save | Load | URL | Name | Img | Wide |
|---|---|---|---|---|---|---|---|---|
| / Home | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /objects/contacts | ok | ok (101 row) | n/a | ok | ok (?s=) | ok | ok | ok |
| /objects/companies | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/deals | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/tickets | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/tasks | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/quotes | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/invoices | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/products | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/automations | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/forms | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/landing_pages | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/email_campaigns | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/booking_pages | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/lists | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/marketing_events (incl. ?s= no results) | ok | ok | n/a | ok | ok | ok | ok | ok |
| /objects/calls | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /objects/notes | ok | ok | n/a | ok | n/a | ok | ok | ok |
| Contacts ?s= no results | ok | ok | n/a | ok | ok | ok | ok | ok |
| Contact record | ok | n/a | n/a | ok | n/a | inline edit input no aria-label | ok | ok |
| Deal record | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| Booking page record (new) | ok | ok (23 switches) | FAIL (Save enabled) | ok | n/a | ok | ok | ok |
| Create contact panel | ok | n/a | ok (greyed) | ok | n/a | wrapped labels, tool shows "--" | ok | ok |
| Create deal panel | FAIL (hidden month select) | n/a | FAIL (Create enabled) | ok | n/a | same as above | ok | ok |
| Create booking page panel | ok | n/a | FAIL (Create enabled) | ok | n/a | same as above | ok | ok |
| Edit columns modal | ok | ok (55 switches) | n/a | ok | n/a | ok | ok | ok |
| Import contacts modal | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| Export contacts modal | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| Filters panel | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| Confirm "Move to recycle bin" modal | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| Search palette | ok | n/a | n/a | ok | n/a | FAIL (input unnamed) | ok | ok |
| Date picker popover | FAIL (native month select) | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings (Account) | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /settings/connected-apps | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/calendars | ok | ok (9 switches) | n/a | ok | n/a | ok | ok | ok |
| /settings/snippets | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| Snippets, New snippet form | ok | ok | ok (greyed) | ok | n/a | ok | ok | ok |
| /settings/navigation | ok | n/a | ok | ok | n/a | ok | ok | ok |
| /settings/theme | ok | n/a | ok | ok | n/a | ok | ok | ok |
| /settings/knowledge | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/objects | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/properties | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/option-lists | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/association-labels | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/calculations | ok | n/a | ok | ok | n/a | ok | ok | ok |
| /settings/currencies | ok | ok | ok | ok | n/a | ok | ok | ok |
| /settings/imports | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/automations | FAIL (2 hidden month selects) | ok | ok | ok | n/a | ok | ok | ok |
| /settings/users | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/roles | ok | ok | ok | ok | n/a | ok | ok | ok |
| /settings/owner-rotations | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /settings/notification-emails | ok | ok | ok | ok | n/a | ok | ok | ok |
| /settings/mailboxes | ok | ok | ok | ok | n/a | ok | ok | ok |
| Add shared mailbox modal | ok | n/a | ok (greyed) | ok | n/a | ok | ok | ok |
| /settings/meetings | ok | ok | ok | ok | n/a | ok | ok | ok |
| /settings/payments | ok | ok | ok | ok | n/a | ok | ok | ok |
| /settings/card-scanner | ok | n/a | ok | ok | n/a | ok | ok | ok |
| /settings/address-autocomplete | ok | ok | ok | ok | n/a | ok | ok | ok |
| /settings/security | ok | ok | ok | ok | n/a | ok | ok | ok |
| /settings/api-keys | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/webhooks | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /settings/security-log | ok | n/a | n/a | ok | FAIL (filter not in URL) | ok | ok | ok |
| /scan | ok | ok | n/a | ok | n/a | ok | ok | ok |
| /view/#contacts-metrics | ok | n/a | n/a | ok | n/a | ok | ok | ok |
| /view/#closed-won-by-week | ok | n/a | n/a | unconfirmed (see Not covered) | n/a | ok | ok | ok |

Side note: the Deals and Products "All" view tabs opened with filters already applied by someone else (`stage in qualified`, and a line-items count filter), so a fresh visitor sees "Filters 1" and 9 deals instead of all of them. I did not change them.

## Leads

| Lead | Verdict | What I saw |
|---|---|---|
| (a) Date picker month control is a native select | Confirmed | `select.flatpickr-monthDropdown-months`, `aria-label="Month"`, `appearance: menulist`, visible at 95px when the calendar is open on Settings > Automations; also present in the Create deal panel |
| (b) Create-panel inputs announced as "--" with no name | Partly confirmed | The browser tool's accessibility tree lists First name, Last name and Job title as textbox "--". In the DOM each input sits inside `<label class="prop-row">` with the label text, so a browser should name them from the label; the Phone input's wrapping label also contains the country, "No label" and "Add phone" buttons, so its name is muddled. No `aria-label` on any of them except "Email 1" |
| (c) Tab leaves the "Add shared mailbox" modal | Confirmed | Focus went Sales team field, "Add a user", "Cancel", then "ProfitPad CRM" sidebar link, "Search (⌘K)", "Home". Opened and cancelled only |
| (d) Snippet shortcut uses the browser's validation bubble | Confirmed | Form has native validation on, pattern `[a-z0-9][a-z0-9_\-]{0,39}`; on "Add snippet" the save was blocked with `validationMessage` "Please match the requested format." and no app-styled message on the page |
| (e) New booking page shows Save enabled before any change | Confirmed | Footer "Hours not saved yet" with an enabled "Save" right after creation; the create panel's "Create" is also enabled on an empty form |
| (f) Security log filter not kept in the URL | Confirmed | After picking "Refused sign-ins" the URL stayed `https://crm.profitpad.com/settings/security-log` |
| (g) Escape does not cancel an inline edit | Confirmed | Two Escape presses left "Escape probe" in the open editor with focus in it; Enter then saved it |
| (h) Arrow keys and Enter do nothing in the search palette | Confirmed | No highlighted result, ArrowDown and Enter changed nothing; Tab then Enter on a result does work |
| (i) Missing record shows a bare "deals record 0000049432 not found" on a blank page | Confirmed | Exactly "deals record 0000049432 not found" (and "contacts record 0000049432 not found") in a pale red strip; also "unknown object "nosuchobject"" for a bad object |
