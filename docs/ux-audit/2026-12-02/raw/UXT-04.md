# UXT-04 Record page critic

Tester: UXT-04. Target: https://crm.profitpad.com, desktop 1440 by 900, light theme. Date: 2026-12-02.

Records opened: contact (seed `00000f6301` Margaret Knuth, plus my own), company (`0000030d70` Monarch Labs), deal (seed `0000049409`, plus my own), ticket (`000000001a`), quote (`0000000011`), service (custom object, `000000000b`), and a note record (`0000000066`, my own).

## 1. Scores

| Page or flow | 4 Hierarchy | 5 Consistency | 6 Feedback | 7 Forgiveness | 9 Craft | One-line reason |
|---|---|---|---|---|---|---|
| Contact record | 4 | 3 | 4 | 2 | 4 | Calm three-column layout, but three different ways to commit an edit and no way to cancel a text edit |
| Company record | 4 | 4 | 4 | 3 | 4 | Email threads read well; association cards show names only |
| Deal record | 2 | 3 | 2 | 3 | 3 | No stage bar, no amount or stage in the header; a stage choice was lost on reload |
| Ticket record | 3 | 4 | 3 | 3 | 4 | Clean but generic; same Call/Email/Note/Task actions as every object |
| Quote record | 3 | 3 | 3 | 3 | 3 | Good live preview; "Signing" asks for raw JSON; "Live" badge next to "No link yet" |
| Service (custom object) | 3 | 4 | 3 | 3 | 4 | Works out of the box; wide empty center column |
| Note record | 2 | 3 | 3 | 3 | 2 | Title is "#0000000066"; body squeezed in the narrow property column |
| Inline editing (all types) | 3 | 2 | 3 | 2 | 4 | Text saves on blur, dropdown saves only when focus leaves, phone and multi-value need Save |
| Activity stream | 4 | 4 | 3 | 3 | 4 | Readable grouping by day; tab strip clips silently; markdown shown raw |
| Association cards | 3 | 4 | 3 | 4 | 4 | Fast inline picker and a clear remove confirm; no detail, no labels seen |
| Record history (Changes tab, property history) | 3 | 3 | 3 | 2 | 2 | Complete, but raw ISO timestamps and internal words; no revert |
| Clone | 5 | 4 | 5 | 4 | 5 | Best dialog in the area: says what is unique, lets you choose associations |
| Merge | 4 | 3 | 4 | 3 | 4 | Side-by-side with live preview; no final confirm; buttons on the opposite side |
| Archive, restore, delete | 3 | 2 | 3 | 4 | 3 | Two-step delete is safe; "Archive" and "recycle bin" used for the same thing |

## 2. Measurements

- First load of a record page (`performance.getEntriesByType('navigation')[0]`): contacts table domContentLoaded 57 ms, load 58 ms; ticket record domContentLoaded 18 ms, load 18 ms (app shell only; content arrives after).
- In-app navigation, association card click to record header present: 42 ms (company record).
- Horizontal overflow at 1440: none on contact record (`scrollWidth > clientWidth` false), including with a 261-character Street 1 value.
- Activity tab strip on contact record with the sidebar expanded: scrollWidth 730 px against clientWidth 524 px, `overflow-x: auto`, `scrollbar-width: none`. 206 px of tabs hidden with no visible affordance.
- With the create side panel open on a record page: `main` is 788 px wide and the center column's tab strip container is 60 px wide.
- Contrast on white: body text rgb(11,18,32) 18.72; muted labels, "--" placeholders, timestamps and empty-state text rgb(71,84,103) 7.69. All pass 4.5.
- Icon buttons in the record page without an accessible name: 0 of 99 (all have names such as "Edit First name", "History of Email", "Copy full address").
- Native `select` elements: 0 on the record page at rest; 1 when a date editor is present (the date picker's month dropdown, class `flatpickr-monthDropdown-months`).
- Console errors during the session: two 400 responses (my two invalid phone saves), two 404 responses (source not identified, buffer had rolled over), and repeated "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set." on the quote record preview.
- Clicks: create contact 1 click plus typing plus Cmd+Enter (shortest possible). Associate existing company 3 clicks (plus, "Associate an existing company", result). Clone 3 clicks. Merge 5 clicks. Archive 3 clicks. Restore an archived record from a table: 2 clicks to reach the archived filter, then open the record, then Restore (4 total).

## 3. Findings

### Dropdown choice on a record is not saved until focus leaves, and is lost on reload
- Where: https://crm.profitpad.com/objects/deals/0000049432 (my test deal, now deleted; any record with a dropdown property)
- Steps: 1. Open a deal. 2. Click the Stage value. 3. Pick "Qualified" from the menu. 4. Wait 2 seconds without clicking anywhere else. 5. Reload the page.
- Saw: After step 3 the field stayed in its bordered edit state showing "Qualified", with no "Saved" toast. After reload the Stage read "Closed lost" (the earlier value). On the contact record the same pattern showed: Lifecycle stage and Country stayed in edit state after picking, and the "Saved" toast only appeared once I clicked another field.
- Expected: Picking an option commits at once, closes the editor and shows "Saved", the same as pressing Enter in a text field.
- Metric: 6 Feedback
- Severity: major
- Fix: Save on option select and collapse the editor. If saving on blur must stay, save on page unload too and show an unsaved marker.
- Effort: S
- Confidence: saw it once (lost value), saw the delayed toast twice

### No way to cancel an inline text edit: Escape does nothing and clicking away saves
- Where: https://crm.profitpad.com/objects/contacts/<id>, any text property (Street 2, City)
- Steps: 1. Click the City value. 2. Type "EscapeTown". 3. Press Escape. 4. Press Escape again. 5. Click another field.
- Saw: The editor stayed open with the text after both Escape presses (I confirmed the Escape keydown reached the page and the input kept focus). Clicking away saved it; Street 2 ended up as "should be discarded" and its history shows "Empty → should be discarded".
- Expected: Escape restores the old value and closes the editor. The phone editor already has a "Cancel" button.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Handle Escape in every inline editor to revert and close. Add an "Undo" action to the "Saved" toast.
- Effort: S
- Confidence: saw it myself twice

### Opening the create side panel on a record page crushes the center column to one letter per line
- Where: https://crm.profitpad.com/objects/contacts/<id>?tab=changes at 1440 px, sidebar expanded
- Steps: 1. Open a contact. 2. Open the Changes tab. 3. On the Deals card click the plus, then "Create deal".
- Saw: The "Create deal" panel pushed the page instead of overlaying it. The center column shrank to about 60 px: the name "Chris Becher" and "Note associated" were stacked one letter per line, and the filter dropdowns were cut to "Ev…", "An…".
- Expected: The panel overlays the page with a scrim, or the center column keeps a sane minimum width and the association column hides.
- Metric: 9 Craft
- Severity: major
- Fix: Make the create panel an overlay on record pages, or give the center column a min-width and drop the right column while the panel is open.
- Effort: M
- Confidence: saw it once

### Activity tabs are clipped with no sign that more exist, hiding "Changes" (record history)
- Where: https://crm.profitpad.com/objects/contacts/<id> and /objects/companies/0000030d70 at 1440 px with the sidebar expanded
- Steps: 1. Expand the left sidebar. 2. Open any contact or company. 3. Look at the tab row above the activity stream.
- Saw: The row ended mid-word: "Page views" on a new contact, "Page vie" once Notes had a count, "Automa" on the company. "Automations" and "Changes" were off-screen. No arrow, fade or scrollbar. Measured 730 px of tabs in a 524 px strip with the scrollbar hidden.
- Expected: Every tab reachable in plain sight: a "More" overflow menu, or a fade plus arrow.
- Metric: 4 Visual hierarchy
- Severity: major
- Fix: Collapse overflowing tabs into a "More" menu; drop tabs that can never apply to the object (see the next finding) so the row fits.
- Effort: M
- Confidence: saw it myself twice

### Three different commit models for inline editing
- Where: https://crm.profitpad.com/objects/contacts/<id>
- Steps: 1. Edit Job title (text). 2. Edit Lifecycle stage (dropdown). 3. Edit Phone. 4. Edit "Unsubscribed from" (multi-value).
- Saw: Text: no buttons, saves on Enter or blur. Dropdown: no buttons, saves when focus leaves. Phone: "Cancel" and "Save" buttons. Multi-value: a "Save" button only, no "Cancel", and the editor stayed open after I clicked elsewhere on the page.
- Expected: One model everywhere, so a person learns it once.
- Metric: 5 Consistency
- Severity: major
- Fix: Pick one: either auto-save everything with Escape to cancel and an Undo toast, or show the same small Cancel/Save pair in every editor.
- Effort: M
- Confidence: saw it myself twice

### Deal record has no stage bar and the header shows nothing about the deal
- Where: https://crm.profitpad.com/objects/deals/0000049409
- Steps: 1. Open any deal.
- Saw: The header is an initials avatar "MD" and the name. Amount "$4,692.66", Stage "Closed won" and Close date are ordinary rows in "About this deal", in the same style as "Discount type". Moving a stage means finding the row and using a dropdown.
- Expected: A pipeline stage bar across the top with one-click stage moves, and amount, stage and close date in the header.
- Metric: 4 Visual hierarchy
- Severity: major
- Fix: Add a stage stepper for objects with a pipeline (deals, tickets) and two or three key facts under the title.
- Effort: L
- Confidence: saw it myself twice

### "Archive", "recycle bin" and "archived" are used for the same action
- Where: record actions menu on any record; https://crm.profitpad.com/objects/deals?status=archived
- Steps: 1. Open a record. 2. Open the three-dot menu and click "Archive". 3. Read the dialog. 4. On the table open the three-dot menu.
- Saw: Menu item "Archive". Dialog title "Move this record to the recycle bin?" with button "Move to recycle bin". Table menu "View archived deals only", chip "Archived only". Record banner "This record is archived (in the recycle bin)."
- Expected: One term per thing.
- Metric: 3 Plain language
- Severity: minor
- Fix: Choose one. If the recycle bin is the concept, the menu item becomes "Move to recycle bin" and the table option "Recycle bin".
- Effort: S
- Confidence: saw it myself twice

### Record history shows raw timestamps and internal words, and cannot revert
- Where: https://crm.profitpad.com/objects/contacts/<id>?tab=changes and the "Street 2 history" dialog
- Steps: 1. Open a contact that has been edited. 2. Open the Changes tab, or click the history icon on a property.
- Saw: Timestamps "2026-12-02T01:34:56-05:00" and "2026-12-02T06:34:25.343844+00:00"; actor "system:calculation"; badges "CRM UI", "merge", "clone"; a row "Merged IDs  [] → 00000f6366"; filter labelled "Any way". No action to restore an old value.
- Expected: "Today, 1:34 AM" like the activity stream, plain source names ("Edited in the CRM", "Merged", "Calculated"), and "Restore this value" on each row.
- Metric: 3 Plain language
- Severity: minor
- Fix: Format dates with the app's own formatter, map source codes to words, hide internal rows such as "Merged IDs" and "Record ID", add a restore action.
- Effort: M
- Confidence: saw it myself twice

### After a merge the activity stream is stale and nothing records the merge
- Where: https://crm.profitpad.com/objects/contacts/00000f6371 (test record, now deleted)
- Steps: 1. Clone a contact that has a note. 2. On the copy choose Merge and pick the original. 3. Click "Merge".
- Saw: Toast "Merged". The Activity tab still showed only "Created"; the Notes tab had no count. After a reload the note appeared and Notes showed "1". No "Merged" entry in the activity stream at any point (only in Changes).
- Expected: The stream refreshes at once and carries an entry such as "Merged with UXT-04 Rita Recordtest".
- Metric: 6 Feedback
- Severity: minor
- Fix: Refetch activity and counts after merge; add a merge event to the stream.
- Effort: S
- Confidence: saw it once

### Merge has no final confirmation and its buttons are on the opposite side
- Where: "Merge duplicate records" dialog from any record's three-dot menu
- Steps: 1. Record actions > Merge. 2. Pick a record. 3. Click "Merge".
- Saw: The merge ran immediately. "Merge" and "Cancel" sit bottom left with the primary first; every other dialog ("Clone this contact?", "Remove this association?", "Move this record to the recycle bin?") puts Cancel then the primary at bottom right. The record picker is not focused on open, so typing does nothing until you click "Select a record".
- Expected: Same button placement as other dialogs, a short "This cannot be undone" line or confirm step, and focus in the picker.
- Metric: 5 Consistency
- Severity: minor
- Fix: Move buttons right, Cancel first; autofocus the picker; state plainly whether a merge can be undone.
- Effort: S
- Confidence: saw it once

### Note record page: ID as the title, body in the narrow column
- Where: https://crm.profitpad.com/objects/notes/0000000066 (test record, now deleted)
- Steps: 1. On a contact write a note. 2. Expand it and click "Open".
- Saw: Title "#0000000066", avatar "#", browser tab "#0000000066 · ProfitPad CRM", "Name --", "Owner --" although I had just written it. The note text sat in the roughly 300 px property column with "Show more", while the wide center held only a comment box. The clone dialog and breadcrumb also call the note "#0000000066".
- Expected: Title from the first words of the note, the body large in the center, the author as owner.
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Give activity objects (notes, calls, tasks) a display name from their content and a layout with the body in the center column.
- Effort: M
- Confidence: saw it once

### Notes show markdown and web addresses as raw text
- Where: https://crm.profitpad.com/objects/contacts/00000f6301 (seed note) and my test note
- Steps: 1. Open Margaret Knuth. 2. Read the note dated "Thu, May 14".
- Saw: "**Demo** Review shipping invoice contract…" with the asterisks showing. In my own note "**bold**" stayed literal and "https://example.test/…" was not clickable. The composer has no formatting controls.
- Expected: Either render basic formatting and links, or never store markup.
- Metric: 9 Craft
- Severity: minor
- Fix: Render a safe subset (bold, lists, links) in the stream and add a small toolbar; auto-link web addresses.
- Effort: M
- Confidence: saw it myself twice

### Invalid date typed into a date property is dropped silently
- Where: https://crm.profitpad.com/objects/contacts/<id>, "Opted out at"
- Steps: 1. Click the "Opted out at" value. 2. Type "tomorrow". 3. Press Enter.
- Saw: The editor closed, the value stayed "--", no message. The placeholder is "YYYY-MM-DD HH:MM" and the picker's time is 24-hour ("12 : 00"), while the app displays dates as "Dec 11, 2026" and times as "11:39 AM".
- Expected: An inline message such as the phone field gives, and input in the same format the app displays. Natural words like "tomorrow" would be a delight.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Keep the editor open with "That is not a date. Try Dec 11, 2026." Accept the display format; add Today and Clear buttons to the picker.
- Effort: S
- Confidence: saw it once

### Amount accepts letters and quietly keeps only the digits
- Where: https://crm.profitpad.com/objects/deals/<id>, Amount
- Steps: 1. Click the Amount value. 2. Type "12abc". 3. Press Enter.
- Saw: "Saved" toast, value "$12.00". The amount showed a dollar sign while Currency was "--".
- Expected: Letters either cannot be typed with a visible hint, or the save is refused with a message.
- Metric: 7 Forgiveness
- Severity: polish
- Fix: Validate on commit and say what was wrong; do not show a currency symbol when no currency is set.
- Effort: S
- Confidence: saw it once

### A deal can hold a stage without a pipeline
- Where: https://crm.profitpad.com/objects/deals/0000049432 (test record, now deleted)
- Steps: 1. From a contact's Deals card choose "Create deal". 2. Type a name only and create. 3. Open the deal and set Stage.
- Saw: Pipeline, Stage and Currency all defaulted to "None" in the create panel. The Stage menu offered "Appointment scheduled, Qualified, Proposal sent, Closed won, Closed lost" with Pipeline "--", and the record saved as Stage "Closed lost", Pipeline "--".
- Expected: A new deal starts in the default pipeline's first stage, in the workspace currency.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Default pipeline, first stage and base currency in the create panel; set the pipeline when a stage is chosen.
- Effort: S
- Confidence: saw it once

### Every object gets the same tabs and quick actions, relevant or not
- Where: deal, ticket, service and note records
- Steps: 1. Open https://crm.profitpad.com/objects/services/000000000b. 2. Read the tabs and the action row.
- Saw: "Call, Email, Note, Task" on a service plan and on a deal; a "Form submissions" tab on deals, tickets, services and even on a note record.
- Expected: Tabs and actions that fit the object, which would also cure the clipped tab row.
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Hide tabs that cannot hold anything for the object; let each object choose its quick actions.
- Effort: M
- Confidence: saw it myself twice

### Association cards show a bare name and nothing else
- Where: right column of any record, for example https://crm.profitpad.com/objects/companies/0000030d70
- Steps: 1. Open Monarch Labs. 2. Read the Deals, Contacts and Invoices cards.
- Saw: "Monarch Labs Switch XL deal", "Invoice 1000", "Tim Berners-Lee": names only. Only Line items shows more ("Switch XL x7 $4,692.66"). The inline picker for "Associate an existing company" lists five "Monarch …" companies by name alone. I saw no association label on any card and no control to set one.
- Expected: One line of context per row: deal amount and stage, invoice total and status, contact job title; labels shown as chips; picker rows with a second line (the merge picker already shows the email).
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Add a secondary line per object type to cards and pickers; show and edit labels on the row.
- Effort: M
- Confidence: saw it myself twice

### Adding or removing an association gives no toast and no activity entry
- Where: https://crm.profitpad.com/objects/contacts/<id>
- Steps: 1. Companies card > plus > "Associate an existing company". 2. Pick "Monarch Labs".
- Saw: The row appeared and the count went to 1; no toast (every property save shows "Saved") and nothing in the Activity tab.
- Expected: The same "Saved"-style acknowledgment as other changes.
- Metric: 6 Feedback
- Severity: polish
- Fix: Toast "Associated with Monarch Labs" with Undo.
- Effort: S
- Confidence: saw it once

### Empty association cards disappear, so some objects cannot be associated from an empty record
- Where: https://crm.profitpad.com/objects/contacts/<new contact> against /objects/contacts/00000f6301
- Steps: 1. Create a contact. 2. Compare its right column with Margaret Knuth's.
- Saw: The new contact shows Companies, Deals and Tickets only. Margaret Knuth also has Contacts, Invoices, Payments and Quotes cards. On the new record there is no visible way to add a quote or a related contact.
- Expected: A way to reach every allowed association, for instance an "Add association" control under the cards.
- Metric: 2 Findability
- Severity: minor
- Fix: Add a compact "Associate another object" row listing the hidden card types.
- Effort: S
- Confidence: saw it myself twice

### Deleted record address shows a bare technical line on an empty page
- Where: https://crm.profitpad.com/objects/deals/0000049432 after permanent delete
- Steps: 1. Permanently delete a record. 2. Open its address.
- Saw: A pink bar reading "deals record 0000049432 not found" and nothing else. Browser tab title "Deal · ProfitPad CRM".
- Expected: A friendly page: "This deal no longer exists. It may have been deleted." with a button back to Deals.
- Metric: 3 Plain language
- Severity: minor
- Fix: Add a not-found state with an icon, plain sentence and a link to the object table.
- Effort: S
- Confidence: saw it once

### Sidebar highlight and breadcrumb follow the path taken, not the page
- Where: https://crm.profitpad.com/objects/deals/0000049409 reached from a company; quote reached from that deal
- Steps: 1. Open a contact, click its company, click one of the company's deals, click the deal's quote.
- Saw: "Companies" stayed highlighted in the sidebar on the deal and on the quote. The breadcrumb grew to "Contacts > UXT-04 Rita Recordtest > Companies > Monarch Labs > Monarch Labs Switch XL deal > Quote Q-FC98-000". Opening a record straight from its address shows no breadcrumb at all, only the small "< Tickets" link. After a clone the trail read "UXT-04 Rita Recordtest > UXT-04 Rita Recordtest".
- Expected: The sidebar shows the object I am on. The trail is a nice touch but should always be present and should not replace location.
- Metric: 1 Orientation
- Severity: minor
- Fix: Highlight by the current object; always show at least "Deals > name"; name the copy "… (copy)" on clone.
- Effort: S
- Confidence: saw it myself twice

### After archiving a record opened from another record, I land on a filtered table
- Where: https://crm.profitpad.com/objects/deals/0000049432 opened from a contact
- Steps: 1. From a contact open one of its deals. 2. Record actions > Archive > "Move to recycle bin".
- Saw: Both times I landed on the Deals table with a stage filter applied (9 records), not back on the contact I came from. The breadcrumb still listed the archived deal. I saw no toast with an Undo.
- Expected: Return to where I came from, with a toast "Moved to recycle bin. Undo".
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Navigate back along the trail after archive; add an Undo toast.
- Effort: S
- Confidence: saw it myself twice

### Expanded email shows eighteen properties, mostly empty, and two words for direction
- Where: https://crm.profitpad.com/objects/companies/0000030d70?pc_0031=000000008f
- Steps: 1. Open Monarch Labs. 2. Expand the first email in the stream.
- Saw: Under the body a grid: "Direction Inbound", "Status Received", "Scheduled for --", "Sent as --", "Delivered at --", "First opened at --", "Opens --", "First clicked at --", "Clicks --", "Replied at --", "Thread ID thread-fc98-3", "Logged via --". The badge on the same card says "Incoming" while the property says "Inbound". The address gains "?pc_0031=000000008f".
- Expected: From, To, date, then only fields that have values; one word for direction.
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Hide empty fields behind "Show details"; use "Incoming/Outgoing" in both places; hide Thread ID.
- Effort: S
- Confidence: saw it once

### Quote record: "Live" badge beside "No link yet", and signing fields as JSON
- Where: https://crm.profitpad.com/objects/quotes/0000000011
- Steps: 1. Open the quote. 2. Read the Customer link and Signing cards.
- Saw: "Customer link" carries a green "Live" badge while the text below says "No link yet. Publish, or make one to share this quote with the customer." The Signing card reads "Fields the customer fills in before signing (JSON)" with a code box and "Each field: key (a-z, 0-9, _), label, type (text, email or date), required (true or false)."
- Expected: A badge that matches the state, and a small field builder with add, label, type and a Required switch.
- Metric: 3 Plain language
- Severity: major
- Fix: Replace the JSON box with rows of label, type dropdown and Required switch; fix the badge logic.
- Effort: M
- Confidence: saw it once

### Call composer asks for "Duration (seconds)" and defaults nothing
- Where: https://crm.profitpad.com/objects/deals/<id>?tab=calls
- Steps: 1. On any record click "Call".
- Saw: Fields "Type None", "Direction None", "Status None", "Started at YYYY-MM-DD HH:MM" (empty), "Duration (seconds)".
- Expected: Started at defaults to now, direction to Outgoing, duration in minutes.
- Metric: 10 Delight
- Severity: polish
- Fix: Sensible defaults; accept "5m" or minutes and seconds.
- Effort: S
- Confidence: saw it once

### Date picker month control is a native select
- Where: any date property editor, for example "Opted out at" on a contact
- Steps: 1. Click a date value. 2. Look at "December ⌄" in the calendar header.
- Saw: The month control in the calendar header is a native `select` element (read from the page: class `flatpickr-monthDropdown-months`, options January, February, …).
- Expected: House rule 2: the app's own menu-style dropdown.
- Metric: 5 Consistency
- Severity: polish
- Fix: Swap the picker's month select for the app Select, or use static month text with arrows.
- Effort: S
- Confidence: inferred (saw the control once, did not open its list)

### Boolean property edits as a "None / Yes / No" dropdown
- Where: https://crm.profitpad.com/objects/contacts/<id>, "Opted out of marketing email"
- Steps: 1. Click the value.
- Saw: A menu with "None", "Yes", "No", directly above "Unsubscribed from", which uses a toggle switch for "Marketing".
- Expected: A switch, in keeping with house rule 1, unless three states are truly needed.
- Metric: 5 Consistency
- Severity: polish
- Fix: Render yes/no properties as a switch with a "Clear" link when unset matters.
- Effort: S
- Confidence: saw it once

### Empty value is "--" on the page and "None" in menus; create-panel fields are named "--" for screen readers
- Where: record property lists; "Create contact" panel
- Steps: 1. Look at any empty property ("--"). 2. Open its dropdown ("None"). 3. Read the create panel with the accessibility tree.
- Saw: "--" as the empty marker and as the placeholder inside First name, Last name and Job title inputs; those inputs expose the accessible name "--". Dropdowns say "None".
- Expected: One quiet empty marker (a single dash or "Empty"), and inputs labelled by their field name.
- Metric: 11 Accessibility
- Severity: minor
- Fix: Tie each label to its input; use one marker such as "Empty" in muted text.
- Effort: S
- Confidence: saw it myself twice

### Keyboard path through properties stops on three or four icon buttons per field
- Where: https://crm.profitpad.com/objects/contacts/<id>
- Steps: 1. Edit Street 1. 2. Press Tab.
- Saw: The value saved and focus moved to the "Edit Street 2" icon button, not into Street 2. Each property carries Edit, History, Copy and sometimes "Copy full address" buttons in the tab order.
- Expected: Tab from one editor opens the next property's editor, as in a form.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: While editing, Tab commits and opens the next property; keep icon buttons out of the tab order (reachable by a row menu).
- Effort: M
- Confidence: saw it once

### Phone error stays after the number is corrected; focus leaves the input
- Where: https://crm.profitpad.com/objects/contacts/<id>, Phone
- Steps: 1. Click Phone. 2. Type "12", press Enter. 3. Type more digits.
- Saw: Error `"+1 12" is not a valid phone number (the number is too short)` (good wording). The digits I typed next did not go into the field until I clicked it again, and the red message stayed while I typed a valid number.
- Expected: Focus stays in the input and the error clears on the next keystroke.
- Metric: 6 Feedback
- Severity: polish
- Fix: Refocus the input on a failed save; clear the error on change.
- Effort: S
- Confidence: saw it once

## 4. Already great

- The clone dialog: "These are unique, so they won't be copied: Email" and "Keep these associations on the copy" with switches. Clear, honest and quick.
- The merge dialog: two records side by side, a per-property choice, "Only show differences" and a live "View merged record preview". The merged-away record's address then quietly redirects to the survivor.
- Two-step delete with exact wording: "You can restore it from the recycle bin later." then "Every value, association and change history is erased for good. This cannot be undone." The archived record banner with "Restore" and "Delete permanently" is right where you need it, and "Restored" appears at once.
- "Remove this association?" with "The records stay; only the association between them is removed." It answers the worry before it is asked.
- Long values: a 261-character street wraps, clamps to five lines and offers "Show more". No overflow anywhere.
- Phone handling: country flag, labels (Cell, Landline, Work, Custom…), Primary star, automatic formatting to "+1 647-555-0142", and a specific error.
- Searchable Country dropdown that filters as you type and takes Enter.
- Inline composers for note, call and task open inside their tab with the tab in the address (`?tab=notes`), a line "Saved to this contact's activity", Cmd+Enter to save, and a Save button greyed out until there is content.
- Speed: 42 ms from click to the next record's header.
- Every icon button has a proper name ("History of Email", "Copy full address"), and lock icons mark read-only properties.
- The table icon on each association card opens the related table already filtered, with a breadcrumb back.
- Empty states read well: "No notes yet / Notes associated with this contact show here." and "No archived deals match these filters / One filter is on for this view."
- House rule 7 holds everywhere I looked: "association", never "link".

## 5. Big ideas

1. A record header that knows its object. Deals and tickets get a clickable stage bar, plus amount, close date and owner as chips; quotes and invoices get a status badge and total; contacts get company and job title. Today every object has the same avatar-and-name card.
2. One editing model with a safety net. Save on select or Enter, Escape always cancels, and every "Saved" toast carries Undo. Add "Restore this value" to property history. This turns the page from "careful" to "fearless".
3. Use the empty middle. On quiet records the center column is a white field with one "Created" line. Put a compact always-visible composer there (note by default, tabs for call and task), and let notes, calls and tasks open in place instead of a separate thin record page.
4. Richer, smarter association cards. A second line of context per row, label chips, hover preview of the associated record, and a single "Associate…" control that covers the hidden object types.
5. A human-readable history. Fold Changes into the activity stream as an optional filter ("Show property changes"), with the app's date style, plain sources and a merge or stage-change story ("Stage moved from Qualified to Closed lost by Chris Becher").

## 6. Not covered

- File property upload ("Business card" > "Upload"): my tools cannot drive the system file picker. I saw only the button.
- Association labels: I found no label on any card and no control to add one from a record page, so labels are untested.
- Number and multi-select dropdown properties beyond deal Amount and "Unsubscribed from": none were on the records I opened.
- Address autocomplete: typing in Street 1 showed no suggestions; I do not know if it is switched on.
- Invoice record page: I opened a quote instead, as the brief allows either.
- Email composer from a record: left to UXT-10; I did not open it.
- Whether a merge can be undone: I did not open "What happens when I merge contacts?".
- Dark mode, tablet and phone widths: outside this brief.
- The two 404 responses in the console: the request log had rolled over before I could identify them.
- Clearing a text property to empty: my select-all keystroke did not register in the tool, so I could not confirm how clearing behaves.

## 7. Cleanup

Created and removed (all permanently deleted from the recycle bin):

- Contact "UXT-04 Rita Recordtest" (`00000f6366`), then its clone (`00000f6371`); the two were merged into `00000f6371`, which was archived and permanently deleted.
- Deal "UXT-04 Test deal" (`0000049432`): archived, restored (test), archived again, permanently deleted.
- Note `0000000066`: archived and permanently deleted.
- Association of my contact with the seed company Monarch Labs: went with the contact.

Checked afterwards: a search for "UXT-04" in Contacts returns no rows, in the live table and in the archived view. No seed record was edited. I did not touch the saved stage filter on the Deals view (not mine). My browser tab is closed.
