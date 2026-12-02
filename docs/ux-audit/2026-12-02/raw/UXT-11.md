# UXT-11 Phone rep

Viewport: 375 x 812, mobile preset (Android Chrome user agent, touch emulation), light theme. Target: https://crm.profitpad.com. About 80 tool calls.

Note on method: the pane cleared the 375px emulation once during the run (innerWidth went to 653). I noticed, set it again, and redid the step. Every measurement below was taken at innerWidth 375.

## 1. Scores

| Page / flow | Metrics and scores |
|---|---|
| Home (`/`) | 1 Orientation 4: clear greeting and object list. 4 Visual hierarchy 4: calm, even rows. 12 Small screens 5: designed for the phone, rows are 64px tall. 10 Delight 3: plain list with no "today" content (tasks, recent records). |
| Bottom hotbar | 2 Findability 4: Contacts, Deals and Search one tap away. 3 Plain language 2: "Other" says nothing about what is inside. 11 Accessibility 4: real buttons and links, 75 x 56 targets. 12 Small screens 5. |
| Menu drawer and More | 2 Findability 2: More opens a list of about 45 entries inside the drawer's own scroll area, below the fold, and repeats Contacts, Deals, Tasks and others. 11 Accessibility 2: every drawer row is 36px tall. 12 Small screens 3. |
| Search palette (phone) | 6 Feedback 4: results show as you type, with chips per object. 2 Findability 3: rows show no second line, so three tickets all read "Issue with panel". 11 Accessibility 3: rows 36px, Cancel 52 x 28. 12 Small screens 4: full screen with a 16px input, so iOS will not zoom. |
| Contacts table (cards) | 12 Small screens 4: the table turns into cards, nice. 4 Visual hierarchy 3: every card spends a line on "Record ID", and the header count is cut off ("108 re…"). 11 Accessibility 2: toolbar icons are 32 x 32 and "View options" is 20 x 20. 8 Speed 4: search goes into `?s=`, Select mode works. |
| Create contact panel | 6 Feedback 4: Create is greyed out until valid and lands on the new record. 12 Small screens 3: the email field is 210px wide and clips the address, and the email input is `type="text"`, so the phone keyboard has no @. 5 Consistency 3: both "Close" and "Cancel" are shown. |
| Contact record page | House rule 9 holds: Properties tab first and selected. 6 Feedback 5: "Saved" toast after each inline save. 11 Accessibility 1: 84 targets under 44px, and each property's edit, history and copy icons are 22 x 22. 12 Small screens 3: the inline editor scrolls the page so the header and tabs leave the screen. 2 Findability 2: tapping a phone number opens the editor, it never dials. |
| Log a call | 12 Small screens 2: the date picker covers the form and stays open after picking a date, focusing another field, tapping blank space and tapping the header. House rule 2 broken: the calendar's month control is a native `<select>`. 3 Plain language 3: "Duration (seconds)". 6 Feedback 4: the call shows in the timeline at once, but its headline is "#000000007e". |
| Create note | 10 Delight 4: one tap, the tab strip scrolls to Notes by itself, focus goes into the textarea. 6 Feedback 4. 11 Accessibility 3: Save note is 75 x 27. |
| Create deal | 7 Forgiveness 3: Pipeline and Currency default to "None" even though there is only one pipeline. 2 Findability 3: no way to associate a contact while creating. 12 Small screens 4. |
| Move deal stage | 2 Findability 3: no stage control at the top, the rep scrolls to the Stage property (3 taps: value, option, Save). 6 Feedback 5: "Saved" toast. 12 Small screens 3: the page jumps so the field sits at the top of the screen. |
| Associations tab | 7 Forgiveness 5: removing an association asks for confirmation in the app's modal. 11 Accessibility 2: "+" add buttons 24 x 24, remove "x" 22 x 22, picker rows 32px. |
| Record to record navigation | 1 Orientation 2: a contact opened from a deal opens partway scrolled (main scrollTop 105), shows two back controls ("< Deals > Deal" and "< UXT-11 Phone Deal"), and the hotbar still highlights Deals. After a delete, a "< Deal" back bar leads to the archived record. |
| Card scanner (`/scan`) | 3 Plain language 5: "Lay the card flat on a darker surface, fill the frame, and avoid glare." 12 Small screens 5: full-width 44px buttons, camera input uses `capture="environment"`. 5 Consistency 3: the typed form uses boxed inputs while the create panel uses borderless ones, and State/Province comes before Country. House rule 5 holds: "Save contact" is disabled while empty. |
| Settings on the phone | 2 Findability 3: a horizontal strip of about 40 tabs, plus a list button that opens a good grouped list. 11 Accessibility 3: strip items are 32px tall. |
| Bulk select and delete | 7 Forgiveness 3: confirms with the app's modal, but the toast "1 record deleted" has no Undo, and the copy reads "The selected contact are archived". 3 Plain language 3: "Edit all" and "Delete all" act on the selected rows, not on all rows. |

## 2. Measurements

- Navigation timing, full page loads (domContentLoaded): home 48 ms, `/objects/contacts` 79 ms, `/settings` 120 ms (cached assets).
- In-app navigation, contact record to Deals table (tap to "records" text showing): 571 ms.
- Horizontal page overflow at 375px: none on any page visited (home, menu drawer, search, contacts table, create contact, contact record, call form, deals table, create deal, deal record, associations, scan, scan typed form, settings). `scrollWidth` was 375 everywhere. Elements past the right edge exist only inside intended horizontal scrollers (record tab strip, search chips, settings strip).
- Touch targets under 44 x 44 (count per screen): home 0; menu drawer 16 (every row 280 x 36, logo 36 x 36); search results 31 (rows 375 x 36, chips 30px tall, Cancel 52 x 28); contacts table 11 (toolbar icons 32 x 32, "View options" 20 x 20, "Create contact" 36 x 36, "Add view" 91 x 27); create contact panel 30 (Primary and remove icons 22 x 22, "No label" 67 x 23, inputs 27px tall, Create and Cancel 36px tall); contact record 84 (property icons 22 x 22, "Record actions" 26 x 26, record tabs 41px tall, Call, Email, Note, Task 81 x 40); call form 24 (Cancel 58 x 27, Log call 63 x 27); deal associations 22 ("+" 24 x 24, remove 22 x 22, picker rows 317 x 32); inline field editor Cancel 58 x 27 and Save 46 x 27; dropdown options 34px tall; calendar days 39 x 39; scan page 2 (Trade Show Mode switch input 28 x 16, "Type it in instead" 135 x 27); settings 43 (strip items 32px tall); bulk bar buttons 28px tall.
- Text contrast on the contact record: property label rgb(71, 84, 103) at 12px 7.69:1; value rgb(11, 18, 32) at 14px 18.72:1; "--" empty value 7.69:1; hotbar label 11px 7.69:1. All pass.
- Font size of text inputs: 16px everywhere I checked (search, create panel, activity search), so iOS will not zoom on focus.
- Native `<select>` count: 0 on every page except while the date picker is open, where `select.flatpickr-monthDropdown-months` is visible.
- Input types: email fields are `type="text"` in the create contact panel and on the card scanner form; phone fields are `type="tel"`; amount and duration are `type="number"`. No `tel:` or `mailto:` links on the contact record.
- Console errors: 0. Failed requests: none with status 4xx or 5xx (only the expected `ERR_ABORTED` on `/v1/live/records` streams when leaving a page).
- Clicks versus shortest path:
  - Find a contact from home with the hotbar search: 3 taps (Search, type, result). Shortest: 3.
  - Create a contact from home: 2 taps to the form (Contacts, +), then the fields, then Create. Shortest: 2 plus Create.
  - Log a call from a contact: Call, notes, date (picker will not close), duration, Log call = 5 taps plus typing. Shortest: about 3.
  - Write a note: Note, type, Save note = 2 taps plus typing. Shortest: 2.
  - Move a deal's stage from the deal page: Stage value, option, Save = 3 taps after scrolling. Shortest: 1 or 2 with a stage control at the top.
  - Associate an existing contact with a deal: Associations tab, +, "Associate an existing contact", type, result = 4 taps plus typing. Shortest: 3.

## 3. Findings

### Phone numbers cannot be dialed, and "Call" never dials
- Where: https://crm.profitpad.com/objects/contacts/<id>, 375px
- Steps: 1. Open any contact with a phone number on a phone. 2. Tap the phone number. 3. Tap the "Call" button in the header.
- Saw: Tapping "+1 613-555-0111" opens the inline phone editor ("Phone", "Cancel", "Save"). The "Call" button opens the call log form ("Call notes… (# for a snippet)"). The page has no `tel:` link and no `mailto:` link anywhere.
- Expected: On a phone, tapping a number offers to call it, and tapping an email address offers to write. Logging the call would follow the call (or sit beside it).
- Metric: 2 Findability (also 10 Delight, 12 Small screens)
- Severity: major
- Fix: Show phone and email values as `tel:` and `mailto:` links on touch devices, with editing on the pencil icon only. Have the header "Call" button offer "Call +1 613…" then open the log form.
- Effort: S
- Confidence: saw it myself twice

### Date picker in the call form will not close and hides the form
- Where: https://crm.profitpad.com/objects/contacts/<id>?tab=calls, 375px
- Steps: 1. Open a contact. 2. Tap "Call". 3. Tap "Started at". 4. Pick a day. 5. Tap "Duration (seconds)", then tap blank space, then tap the record header.
- Saw: The calendar stays open after each of those taps. It covers the call notes and the Type, Direction and Status fields. It has no Done button, only "Clear". It closed only when I pressed "Log call". The time shows "12 : 00" and the field filled with "Dec 2, 2026, 12:00 PM", with no AM/PM control visible.
- Expected: The picker closes after picking a day (or on a Done button), or when you tap outside. A phone picker would be a bottom sheet, or the native date and time input.
- Metric: 12 Small screens (also 6 Feedback)
- Severity: major
- Fix: Close on day pick when no time is needed, add a "Done" button, close on outside tap and on focus moving to another field. Think about using the native `datetime-local` input on touch devices. Default "Started at" to now.
- Effort: M
- Confidence: saw it myself twice (several taps in one session; touch emulation may play a part)

### Date picker month control is a native select
- Where: https://crm.profitpad.com/objects/contacts/<id>?tab=calls, 375px (any flatpickr date field)
- Steps: 1. Open the call form. 2. Tap "Started at". 3. Look at "December ⌄" in the calendar header.
- Saw: The month control is a native `<select class="flatpickr-monthDropdown-months">` with options "January", "February", and so on.
- Expected: House rule 2, the app's own menu-style dropdown.
- Metric: 5 Consistency
- Severity: minor
- Fix: Turn off the flatpickr month dropdown (`monthSelectorType: "static"`) or replace it with the app's Select menu.
- Effort: S
- Confidence: saw it once

### Touch targets on record pages are far below 44px
- Where: https://crm.profitpad.com/objects/contacts/<id> and /objects/deals/<id>, 375px
- Steps: 1. Open a contact on a phone. 2. Measure the controls.
- Saw: 84 targets under 44px on the contact page. Each property row has edit, history and copy icons at 22 x 22, about 6px apart. "Record actions" is 26 x 26. Inline editor "Cancel" 58 x 27 and "Save" 46 x 27. Associations "+" 24 x 24 and remove "x" 22 x 22. Dropdown options 34px tall. Note and call form buttons 27px tall.
- Expected: At least 44 x 44 hit areas on phones, especially for Save and for remove.
- Metric: 11 Accessibility (also 12 Small screens)
- Severity: major
- Fix: On touch devices, hide the per-row history and copy icons behind a long press or a row menu and let the whole row open the editor. Pad icon buttons to 44px hit areas, make inline Save and Cancel 44px tall, and give menu options 44px rows.
- Effort: M
- Confidence: saw it myself twice

### Inline editing scrolls the page and loses the header and tabs
- Where: https://crm.profitpad.com/objects/deals/<id>, 375px
- Steps: 1. Open a deal. 2. Tap the "Stage" value.
- Saw: The page jumps so the field sits at the very top of the screen. The record header and tab strip leave the screen, and on the deal page a large blank area shows below the System card. The same happened on the contact's Job title, Lifecycle stage and Phone fields.
- Expected: The field stays roughly where you tapped it, or the editor opens as a bottom sheet with its own Save.
- Metric: 12 Small screens (also 1 Orientation)
- Severity: minor
- Fix: Scroll only as far as needed to clear the keyboard (`scrollIntoView({block: "nearest"})`), or edit in a bottom sheet on phones.
- Effort: S
- Confidence: saw it myself twice

### Opening a related record keeps the old scroll position and doubles the back controls
- Where: https://crm.profitpad.com/objects/contacts/<id>, opened from a deal's Associations tab, 375px
- Steps: 1. Open a deal. 2. Associations tab. 3. Tap an associated contact.
- Saw: The contact opens partway down (main scrollTop 105), so its name is off screen. A sticky bar reads "< Deals > Deal" and the card below also has "< UXT-11 Phone Deal": two back controls, one with the generic word "Deal". The hotbar still highlights "Deals" while I am on a contact.
- Expected: A new record opens at the top, with one back control naming where you came from, and the hotbar shows the current object.
- Metric: 1 Orientation
- Severity: minor
- Fix: Reset the main scroll on route change. On phones show one back control, using the record's name, not "Deal". Highlight the hotbar item by the current route's object.
- Effort: S
- Confidence: saw it once

### After deleting a deal, a back bar leads to the deleted deal
- Where: https://crm.profitpad.com/objects/deals, after archiving a deal, 375px
- Steps: 1. Open a deal you created. 2. "Record actions" > "Archive". 3. "Move to recycle bin".
- Saw: You land on the Deals table, with a sticky bar "< Deal" above it. Tapping it opens the archived deal ("This record is archived (in the recycle bin).").
- Expected: After a delete, the history should not offer to go back into the deleted record. A toast with Undo would be the way back.
- Metric: 1 Orientation (also 7 Forgiveness)
- Severity: minor
- Fix: Replace the history entry when deleting, or drop the back bar when its target is archived. Add "Undo" to the delete toast.
- Effort: S
- Confidence: saw it once

### More menu is a 45-item list hidden below the fold of the drawer
- Where: https://crm.profitpad.com/ (any page), Menu drawer, 375px
- Steps: 1. Tap "Menu" in the hotbar. 2. Tap "More".
- Saw: More expands inline at the bottom of the drawer's scroll area (611px tall, 2256px of content). Only the heading "CRM" and half of "Contacts" show above the pinned "Mentions" and user rows, and the drawer does not scroll to them. The list repeats items already above (Contacts, Companies, Deals, Tasks, Users, Landing pages, Email campaigns, Email templates, Automations, Closed won by week, Contacts with metrics). Every drawer row is 36px tall.
- Expected: More opens as its own screen or sheet, with search, no duplicates and 44px rows.
- Metric: 2 Findability (also 12 Small screens)
- Severity: major
- Fix: On phones, make More push a full-height panel with a filter box and the groups (CRM, Activities, Marketing, Data, Custom views). Leave out items already in the menu, scroll to the new content when it opens, and raise rows to 44px.
- Effort: M
- Confidence: saw it once

### "Other" in the hotbar is a vague label
- Where: https://crm.profitpad.com/, bottom hotbar, 375px
- Steps: 1. Tap "Other".
- Saw: A sheet titled "Other" with two entries, "Contacts with metrics" and "Automations". "Automations" is also in the Menu drawer.
- Expected: A hotbar label that says what is inside, or a slot that gives one-tap access to something a rep needs on the road (Tasks, Scan card).
- Metric: 3 Plain language
- Severity: minor
- Fix: Let the slot take the name of what it holds (for example "Saved"), or replace it with "Tasks" or "Scan" for reps.
- Effort: S
- Confidence: saw it once

### Hover state sticks on touch, so a tooltip covers the menu
- Where: https://crm.profitpad.com/, Menu drawer, 375px
- Steps: 1. Tap "Menu" in the hotbar.
- Saw: The user row sits right where the Menu button was, so right after the drawer opens a tooltip "Chris Becher · Settings" covers the "Mentions" label ("Mer…"). Elsewhere, after a tap, the button under the finger keeps its grey hover fill (the header "Email" button, the "Country" row).
- Expected: No hover effects or tooltips on touch devices.
- Metric: 9 Craft
- Severity: polish
- Fix: Wrap hover styles and tooltips in `@media (hover: hover)`.
- Effort: S
- Confidence: saw it myself twice (with touch emulation and mouse-driven taps)

### Email fields use a text keyboard
- Where: https://crm.profitpad.com/objects/contacts (create panel) and https://crm.profitpad.com/scan ("Type it in instead"), 375px
- Steps: 1. Tap "+" on Contacts. 2. Tap "Email".
- Saw: The email input is `type="text"` with placeholder "name@example.com". The same is true of the card scanner's Email field. Phone fields correctly use `type="tel"`.
- Expected: `type="email"` (or `inputmode="email"`), so phones show the @ keyboard.
- Metric: 12 Small screens
- Severity: minor
- Fix: Set `inputmode="email"` on email inputs. Keep autocomplete off, as house rule 10 asks.
- Effort: S
- Confidence: saw it once

### Email field in the create panel is too narrow on a phone
- Where: https://crm.profitpad.com/objects/contacts, create panel, 375px
- Steps: 1. Tap "+". 2. Type "uxt11.phone@example.test" in Email.
- Saw: The input is 210px wide next to "No label ⌄", a star and a trash icon, so the start of the address scrolls out of view ("ıxt11.phone@example.test"). The single default email row already shows a trash icon.
- Expected: The address uses the full width, with the label and primary controls on a second line, as the record editor does for Phone.
- Metric: 12 Small screens
- Severity: polish
- Fix: Stack the label, star and remove controls under the input below about 480px, and hide the remove icon while there is only one empty row.
- Effort: S
- Confidence: saw it once

### Call entries are titled with a raw ID
- Where: https://crm.profitpad.com/objects/contacts/<id>?tab=activity, 375px
- Steps: 1. Log a call on a contact. 2. Open Activity.
- Saw: The call's headline is "#000000007e", next to "Call 12:00 PM". The note right below has the headline "Note" and the label "Note".
- Expected: A human headline, for example "Call with UXT-11 Phone Rep, 5 min" or the first words of the notes.
- Metric: 3 Plain language
- Severity: minor
- Fix: Use the call's subject, else "Call" plus the direction and duration. Never show the record ID as a title.
- Effort: S
- Confidence: saw it myself twice (Calls tab and Activity tab)

### Search results cannot be told apart
- Where: https://crm.profitpad.com/, Search palette, 375px
- Steps: 1. Tap "Search" in the hotbar. 2. Type "an".
- Saw: Under "Tickets 3", three identical rows "Issue with panel". Contact rows show only a name, no email or company. Rows are 36px tall.
- Expected: A second line with the most useful detail (company or email for contacts, status or number for tickets, amount and stage for deals), and 44px rows.
- Metric: 2 Findability
- Severity: minor
- Fix: Add a muted subtitle line per result and raise row height to 48px on phones.
- Effort: S
- Confidence: saw it once

### Bulk delete copy is ungrammatical and the toast has no Undo
- Where: https://crm.profitpad.com/objects/contacts?s=UXT-11, 375px
- Steps: 1. Search for a contact you created. 2. "Select", tick it. 3. "Delete all".
- Saw: The dialog says "The selected contact are archived (moved to the recycle bin), not removed for good." After confirming, the toast says "1 record deleted", with no Undo. In select mode the bar labels are "Edit all", "Add to list" and "Delete all", although they act on the selected rows only, and the search box disappears while select mode is on.
- Expected: "The selected contact is moved to the recycle bin." A toast "1 contact moved to the recycle bin. Undo". Button labels "Edit selected" and "Delete selected". The search box stays visible.
- Metric: 3 Plain language (also 7 Forgiveness)
- Severity: minor
- Fix: Pluralize the message, add Undo to the toast, rename the buttons, and keep the search box above the selection bar.
- Effort: S
- Confidence: saw it once

### Create deal defaults to no pipeline and offers no association
- Where: https://crm.profitpad.com/objects/deals, create panel, 375px
- Steps: 1. Tap "+" on Deals.
- Saw: "Pipeline None" and "Currency None", although the only pipeline is "Sales pipeline". The Stage list shows stages before a pipeline is chosen. The panel has no field to associate a contact or company, so on a phone the rep has to create the deal and then do Associations, +, "Associate an existing contact" and search.
- Expected: Pipeline preset to the only (or default) pipeline, its first stage preselected, currency set to the workspace base currency, and an "Associated contact" picker in the panel (prefilled when started from a contact).
- Metric: 2 Findability (also 8 Speed for regulars)
- Severity: minor
- Fix: Default the pipeline and stage, default the currency, and add association pickers to the create panel.
- Effort: M
- Confidence: saw it once

### Deal shows a dollar amount while its currency is empty
- Where: https://crm.profitpad.com/objects/deals/<id>, 375px
- Steps: 1. Create a deal with amount 2500 and leave Currency as "None".
- Saw: "Amount $2,500.00", "Currency --", "Amount in base currency --".
- Expected: Either the currency defaults to the base currency and the base amount fills in, or the amount shows without a currency sign.
- Metric: 3 Plain language
- Severity: minor
- Fix: Default the currency on create, and work out the base amount from it.
- Effort: S
- Confidence: saw it once

### Table cards waste a line on Record ID and cut the record count
- Where: https://crm.profitpad.com/objects/contacts, 375px
- Steps: 1. Open Contacts on a phone.
- Saw: Each card's first detail line is "Record ID 00000f6363". The header count is cut to "108 re…" and, after a search, "0 reco…". Deal cards show both "Amount $5,363.04" and "Currency USD".
- Expected: Cards lead with what a rep scans for (company, email, phone), and the count shows in full (or as a short number).
- Metric: 4 Visual hierarchy
- Severity: polish
- Fix: Leave Record ID out of the phone card layout, fold Currency into Amount, and show the count as "108" under the title instead of beside it.
- Effort: S
- Confidence: saw it myself twice

### Card scanner form fields differ from the rest of the app
- Where: https://crm.profitpad.com/scan, "Type it in instead", 375px
- Steps: 1. Open /scan. 2. Tap "Type it in instead".
- Saw: Boxed inputs with borders, unlike the borderless "--" style in the create contact panel. "State/Province" comes before "Country". A large "No photo" box takes the top of the screen though the user chose to type.
- Expected: One input style for creating a contact, and Country before State/Province (the state list depends on it). No photo box in typing mode, or a small "Add photo" button.
- Metric: 5 Consistency
- Severity: polish
- Fix: Share the create-panel field components, reorder the address fields, and collapse the photo box when typing.
- Effort: S
- Confidence: saw it once

## 4. Already great

- House rule 9 holds: on the phone, contact and deal pages are tabbed, with Properties first and selected.
- The bottom hotbar is solid: real buttons and links, 75 x 56 targets, active state shown, hidden while the full-screen search is open.
- The full-screen phone search, with a 16px input (no iOS zoom), object chips with counts and "See all 22".
- Tables turn into readable cards on phones, with no horizontal page overflow anywhere at 375px.
- Each inline save shows a "Saved" toast, and Save stays greyed out until a value changes.
- Logging a note takes 2 taps: the tab strip scrolls itself to Notes and the cursor waits in the textarea.
- Confirmations use the app's modal with clear copy ("Remove this association?", "The records stay; only the association between them is removed.").
- Archived records show a clear banner with "Restore" and "Delete permanently".
- The card scanner's opening screen: friendly guidance, big buttons, the rear camera via `capture="environment"`, and a "Type it in instead" way out.
- Text contrast is strong (labels 7.69:1, values 18.72:1), and no console errors or failed requests.

## 5. Big ideas

1. A phone mode for record pages: tap a value to act (dial, email, open a map), long-press or pencil to edit, and edit in a bottom sheet with a 44px Save. This one change fixes most of the touch-target and page-jump findings.
2. A sticky action bar on phone record pages: Call (dials, then offers to log), Email, Note, Task, and on deals a stage chip that opens a stage sheet in one tap.
3. A rep "Today" home on phones: my open tasks, recent records, deals closing soon, and a big Scan card button, in place of the object counts list.
4. Make More a searchable full-screen sheet, and let users choose what the 4th hotbar slot holds instead of "Other".
5. Use native mobile pickers (date and time, select sheets) on touch devices, or a bottom-sheet version of the app's own controls, so pickers never cover the form.

## 6. Not covered

- The real camera and photo upload on /scan (no camera in the test browser; native file pickers cannot be driven), and so the parsing and the "Trade Show Mode" flow. I did not turn Trade Show Mode on, in case it is shared.
- Creating a task and completing it from the phone (not in my brief's list, and time).
- The email composer on the phone (sending is off limits, and UXT-10 covers it).
- Real touch gestures (swipe, long-press, pull to refresh) and the real on-screen keyboard. The emulation sends mouse clicks, so the stuck date picker and the stuck hover states should be checked once on a real phone.
- Dark mode at phone width.
- Whether the home count of 114 contacts versus "108 records" in the All contacts tab is a real mismatch. Other testers were creating and deleting records at the same time, so I did not report it.

## 7. Cleanup

- Created contact "UXT-11 Phone Rep" (uxt11.phone@example.test): moved to the recycle bin with bulk delete. Its call ("UXT-11 call from the phone, talked about pricing.") and note ("UXT-11 note written on the phone.") went with it.
- Created deal "UXT-11 Phone Deal": moved to the recycle bin with Archive. Its association to the contact was set up during the test.
- I did not delete either record permanently (that would need the owner's go-ahead). Both sit in the recycle bin.
- I did not change any table filter or sort. The "Stage = Qualified" filter on the Deals "All deals" tab was there before me and I left it alone. The contacts table search I typed was cleared.
- The tab was reset to the desktop preset and closed.
