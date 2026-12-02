# UXT-12 Small screens, everything else

Tester: UXT-12. Date: 2026-12-02. Target: https://crm.profitpad.com. Widths: 375 by 812, 768 by 1024, 1024 by 768 (reloaded after each change). UXT-11 covered the phone hotbar, contact record, activities and card scanner, so those are left out here.

## 1. Scores

| Page or flow | 12 Small screens | 4 Visual hierarchy | 11 Accessibility | 5 Consistency | Reason |
|---|---|---|---|---|---|
| Object tables, filters, view tabs (contacts, forms, quotes, automations) | 4 | 4 | 3 | 4 | Phone turns rows into tidy cards and the filter panel goes full screen. At 768 the page title shrinks to "C…". Toolbar icons are 32px on phone and row checkboxes are 15px on tablet |
| Create side panel | 4 | 4 | 3 | 3 | Full screen on phone, floating panel on tablet. It has both "Close" and "Cancel", and its star and trash icons are 22px |
| Settings pages | 3 | 3 | 3 | 4 | Phone gets a good scrolling strip plus a list button. Tablet keeps three columns, so the page text wraps two or three words per line. The Properties table hides its Type and Source columns at every width tested |
| Form builder | 3 | 3 | 3 | 3 | Stacks cleanly on phone. The "Add" buttons cut off to "Contact …" and "Ticket pr…". The seed form "Contact us" shows blank fields with Type "undefined" |
| Automation page | 3 | 3 | 2 | 3 | The flowchart at 60% and 50% has tiny text. On phone, the Runs and Versions tabs and the Draft/Published switch sit off screen. "Turn off" is a 27px button right next to "Test (dry run)" |
| Email campaign editor | 3 | 3 | 3 | 3 | Usable when stacked. Record tabs are cut off at the right edge, "Campaign" sits inside "Campaign", and the placeholders get cut off |
| Custom view (Closed won by week) | 4 | 4 | 3 | 3 | The cards and chart fit. A floating "Show view tools" button (28px) covers content. The chart draws in pieces |
| Quote record and preview | 2 | 3 | 3 | 2 | On phone the Preview tab opens first, not Properties. On phone and tablet the preview cuts off the Amount column. It is fine at 1024 |
| Public form | 4 | 4 | 3 | 4 | Clean card. Inputs are 15px (iOS zooms in when one gets focus), and visitors see an unexplained "Label" picker |
| Public booking page | 5 | 4 | 4 | 4 | The best page in my area: it stacks well on phone, slots are 45px tall, days 42 by 38. At 1024 the slot list scrolls inside a short box |

## 2. Measurements

- Horizontal page overflow (`scrollWidth > clientWidth`): **none** on any page at 375, 768 or 1024. Content that does not fit is clipped inside its own scroller.
- Hidden overflow inside containers:
  - Settings > Properties table: 752px of content in a 341px box at 375, 792 in 390 at 768, 792 in 646 at 1024.
  - Quote preview frame: 325px of content in 311 at 375 and in 316 at 768; fits at 1024 (572 in 572).
  - Contacts table at 768: 2252px wide.
  - Record tab strips with tabs past the right edge: form ("Changes"), automation ("Runs", "Versions", Draft/Published switch), email campaign ("Emails", "Automations", "Changes").
- Clipped text: contacts title at 768, `h1` 42px visible of 93px ("C…"); "114 records" count cut to "114 re…" on phone; "Record …" column header at 768; form builder buttons "Contact …", "Ticket pr…"; campaign placeholders "What happens after you get in touc".
- Touch targets under 44 by 44 at 375:
  - Contacts table toolbar: 11 of them. "View options" 20x20; Search, Filters, Sort, Edit columns and More options 32x32; "Add view" 91x27; "Scan card" 115x36; Create 36x36.
  - Create panel: "Primary" star and "Remove email 1" 22x22, "No label" 67x23, "Add email" 94x28, Cancel and Create 36px tall.
  - Form builder: 27 targets in main, with Move up, Move down and Remove field all 22x22.
  - Automation page: "Record actions" 26x26; "Test (dry run)", "Enroll records" and "Turn off" 27px tall; zoom controls 28px; "What's that?" 78x18.
  - Filter property options 345x34.
  - Booking page: day cells 42x38, month arrows 36x36, "30 min" and "1 hr" 35px tall.
  - At 768 (touch tablet): contacts row checkboxes 15x15, table rows 38px, rail icons 44x40.
- Input font size: CRM inputs are 16px. Public form inputs are **15px**, which makes iOS Safari zoom in when one gets focus.
- Contrast: muted text rgb(71, 84, 103) on white is 7.69:1 for card labels, the record count, the hotbar labels and "Add view". All pass.
- House rules:
  - Native `select`: 0 on the CRM pages I checked. The campaign editor has 2 hidden zero-size month selects from the date picker (not visible). The public booking page has 1 transparent (opacity 0) native `select` with 418 time zones, laid over the styled "Times are shown in" box.
  - Autofill: create panel inputs have `autocomplete=off`.
  - Form builder "Save form" was disabled on a pristine form.
- Navigation timing (first load, contacts at 768): domContentLoaded 37 ms, load 37 ms. Public form: domContentLoaded 25 ms.
- Console: 24 errors in my tab, all reading "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set." (they come from preview frames).
- Network: no 4xx or 5xx responses among the requests I could read (the tab buffer dropped the older ones).

## 3. Findings

### Tablet table pages squeeze the page title to one letter
- Where: https://crm.profitpad.com/objects/contacts at 768 by 1024
- Steps: 1. Set the viewport to 768 by 1024 and reload. 2. Open Contacts.
- Saw: The page heading reads "C…" while "109 records", "Scan card", "Import", "Export" and "+ Create contact" all show in full. The `h1` shows 42px of its 93px width. The "Record …" column header is cut off too.
- Expected: The page name is the most important label on the page and should never truncate. Secondary buttons should shrink first.
- Metric: 12 Small screens (also 1 Orientation, 4 Visual hierarchy)
- Severity: major
- Fix: Give the title `flex-shrink: 0`. Below about 900px, turn Import and Export into icon buttons or move them into the "More options" menu, and drop the record count onto its own line.
- Effort: S
- Confidence: saw it myself twice

### Quote record on phone opens on Preview, not Properties (house rule 9)
- Where: https://crm.profitpad.com/objects/quotes/0000000015 at 375
- Steps: 1. Set the viewport to 375 by 812 and reload. 2. Open Quotes > "Quote Q-FC98-004".
- Saw: The tabs read "Preview, Properties, Associations 4, Activity, …". Preview comes first and is selected. Properties is second and has to be tapped.
- Expected: House rule 9 says every record page on phones is tabbed, with Properties first and selected by default.
- Metric: 5 Consistency (also 12 Small screens)
- Severity: minor
- Fix: Put Properties first and make it the default on phones, with Preview second. If the owner wants quotes to open on Preview, write that into the rule as an exception.
- Effort: S
- Confidence: saw it myself twice

### Quote preview cuts off the Amount column on phone and tablet
- Where: https://crm.profitpad.com/objects/quotes/0000000015 at 375 and at 768
- Steps: 1. Set the viewport to 375 by 812 (or 768 by 1024) and reload. 2. Open "Quote Q-FC98-004". At 768 the Preview tab is on the right.
- Saw: The line-item table header ends in "Amou", and line totals show as "$3,713.:" and "$3,977.!", cut off at the frame edge. The frame is 313px (phone) and 318px (tablet), with 325px of content. SKUs wrap to three lines ("SKU / SKU- / FC98- / 007"). At 1024 the frame is 574px and everything fits.
- Expected: A preview of the customer's document should show every amount, scaled down or reflowed, and should use the tablet's width.
- Metric: 12 Small screens (also 4 Visual hierarchy)
- Severity: major
- Fix: Scale the preview to fit its frame (CSS transform from a fixed 600 to 800px page width), or give the quote template a narrow layout that stacks Qty, Unit price, Discount and Amount under each item. At 768, put the preview full width above the properties column.
- Effort: M
- Confidence: saw it myself twice

### Tablet settings keep three columns and crush the content
- Where: https://crm.profitpad.com/settings/properties at 768 by 1024 (also 1024 by 768)
- Steps: 1. Set the viewport to 768 by 1024 and reload. 2. Open Settings > Properties.
- Saw:
  - The icon rail, the full settings sidebar and the content all share 768px. The content column is about 390px wide.
  - The intro "Properties are the fields stored on each record. Archiving hides a property everywhere…" wraps into a strip of two or three words per line, squeezed next to the "Contacts" picker and the "Create property" button.
  - The properties table is 792px wide in a 390px box. Type, Source and the row actions are hidden with no scroll hint.
  - At 1024 the table is still 792 in 646, so the Source column is still hidden.
  - Phone (375) handles this better, with a scrolling section strip and a list button.
- Expected: At tablet widths the settings sidebar should collapse into the phone-style strip or a drawer, and the description should sit under the title, not beside the buttons.
- Metric: 12 Small screens (also 4 Visual hierarchy)
- Severity: major
- Fix: Use the phone settings navigation below about 1100px. Stack the header (title, description, then actions). Below 800px, show the properties table as cards like the object tables do, or at least add an edge fade so the hidden columns are discoverable.
- Effort: M
- Confidence: saw it myself twice

### Record tab strips hide tabs past the right edge with no hint
- Where: https://crm.profitpad.com/objects/email_campaigns/0000000008 at 375 (also forms/0000000007, automations/0000000001 at 375; forms/0000000001 at 768)
- Steps: 1. Set the viewport to 375 by 812 and reload. 2. Open Email campaigns > "Lead nurture".
- Saw:
  - The strip reads "Properties, Campaign, Associations 3, Activit…", cut through the word "Activity". "Emails", "Automations" and "Changes" are off screen with no fade, arrow or "More" item.
  - On the automation page's inner tab bar, "Runs" and "Versions" and the "Draft / Published" switch sit past the edge.
  - On the form record at 768, the last tab reads "Chang…".
- Expected: Hidden tabs should be obviously reachable: an edge fade, a "More" menu, or the active tab scrolled into view.
- Metric: 12 Small screens (also 2 Findability)
- Severity: minor
- Fix: Add a gradient mask and a chevron at the overflowing edge, or collapse the overflow tabs into a "More" item. Also stop the automation's Draft/Published switch from sharing a row with the tab bar on phones.
- Effort: S
- Confidence: saw it myself twice

### Seed form "Contact us" shows blank fields and Type "undefined"
- Where: https://crm.profitpad.com/objects/forms/0000000007?tab=editor at 375
- Steps: 1. Open Forms > "Contact us". 2. Tap Builder. 3. Tap field 1 to expand it. 4. Tap Preview.
- Saw:
  - The record shows a green "Live" badge and Status "Published", but the Public form card says "No key yet. Publish, or make one to host or embed this form."
  - In the builder, fields 1, 2 and 3 show only a number and a chevron, with no name.
  - Expanded, field 1 has an empty Label, an empty Key, and Type showing the literal text "undefined".
  - Preview shows three input boxes with no labels.
- Expected: Every field should show its label and type. A form that is not reachable should not show a green "Live" badge. A missing type should show a clear "Pick a type" state, never "undefined".
- Metric: 3 Plain language (also 9 Craft, 4 Visual hierarchy)
- Severity: major
- Fix: Fall back to "Untitled field" and "Pick a type" in the builder. Only show "Live" when the form is published and has a key. Fix or reseed the "Contact us" form data.
- Effort: S
- Confidence: saw it once

### Same "Live but no link" contradiction on quote customer link
- Where: https://crm.profitpad.com/objects/quotes/0000000015?tab=properties at 375
- Steps: 1. Open "Quote Q-FC98-004". 2. Tap Properties.
- Saw: The "Customer link" card shows a green "Live" badge, and the quote Status is "Sent". Directly below, it says "No link yet. Publish, or make one to share this quote with the customer." No quote in the seed data has a customer link, so the public quote page could not be opened.
- Expected: The badge should match reality, for example "Published, no link yet".
- Metric: 3 Plain language
- Severity: minor
- Fix: Use three states for the badge: Draft, Published (no link) and Live (link exists).
- Effort: S
- Confidence: saw it myself twice

### Public form inputs are 15px, so iPhones zoom in on focus
- Where: https://crm.profitpad.com/p/form/#(key of "default contact form") at 375
- Steps: 1. Open Forms > "default contact form" and copy the Page address. 2. Open it at 375 by 812. 3. Measure the inputs with page JavaScript.
- Saw: Every input and the textarea compute to `font-size: 15px`. The CRM's own inputs are 16px.
- Expected: Public pages are the ones most likely to be opened on a phone. Inputs at 16px or more stop iOS Safari zooming the page on focus.
- Metric: 12 Small screens (also 11 Accessibility)
- Severity: minor
- Fix: Set public form inputs, textareas and pickers to 16px at least below 600px.
- Effort: S
- Confidence: saw it myself twice

### Visitors see an unexplained "Label" picker under Email and Phone
- Where: https://crm.profitpad.com/p/form/#(key of "default contact form"), all widths
- Steps: 1. Open the public form.
- Saw: Under "Email *" and next to the Phone field there is a dropdown reading "Label", with no heading or help text. Its accessible names are "Email label" and "Phone label".
- Expected: A visitor filling in a contact form should never meet CRM bookkeeping such as labelling their own email. It should be hidden, or worded as "Work / Personal" with a clear caption.
- Metric: 3 Plain language (also 4 Visual hierarchy)
- Severity: minor
- Fix: Hide the label picker on public forms by default, with a builder setting to show it. When shown, give it a visible caption and an option list a person would recognise.
- Effort: S
- Confidence: saw it myself twice

### "Turn off" is a small button right next to "Test (dry run)"
- Where: https://crm.profitpad.com/objects/automations/0000000001?tab=editor at 375
- Steps: 1. Open Automations > "Example: proposal task for qualified deals". 2. Tap the Automation tab.
- Saw: "Test (dry run)" (114x27), "Enroll records" (115x27) and "Turn off" (81x27) sit together as identical outline buttons. "Turn off" is styled the same as the harmless test button. At 768, "Test (dry ru…" is cut off at the panel edge and "Turn off" is out of view. I did not press any of them.
- Expected: A switch that stops a live automation should look different (state toggle or danger style), be at least 44px tall on touch, and sit apart from routine actions.
- Metric: 11 Accessibility (also 7 Forgiveness, 12 Small screens)
- Severity: minor
- Fix: Turn "On / Off" into a labelled switch beside the "On" status pill. Move "Test" and "Enroll" into a separate action row, and make them 44px tall on phones.
- Effort: S
- Confidence: saw it once

### Automation flowchart text is unreadable on phone and tablet
- Where: https://crm.profitpad.com/objects/automations/0000000001?tab=editor at 375 and 768
- Steps: 1. Open the automation's Automation tab at 375 (or 768).
- Saw: The chart opens at "60%" on phone and "50%" on tablet. The trigger text "When a record in deals is updated (stage) and matches filters" renders at a few pixels high. The chart box is short (about 160px of chart at 768) with empty page below. The zoom buttons are 30x28.
- Expected: On narrow screens, show the steps as a vertical list or fit the chart to the width at a readable size.
- Metric: 12 Small screens (also 11 Accessibility)
- Severity: minor
- Fix: Below 600px, show "How it works" as a stacked list of step cards. At tablet, open the chart at 100% with page scrolling, and make the zoom controls 44px.
- Effort: M
- Confidence: saw it myself twice

### Form builder "Add" buttons and row icons are cut off and tiny on phone
- Where: https://crm.profitpad.com/objects/forms/0000000001?tab=editor at 375 (also 768)
- Steps: 1. Open "default contact form" > Builder. 2. Scroll to Fields.
- Saw: The two add buttons read "+ Contact …" and "+ Ticket pr…" (at 768: "Contact pr…", "Ticket pro…"). Each field row's Move up, Move down and Remove field buttons are 22x22 and sit next to each other.
- Expected: Full labels such as "Contact property" and "Ticket property", and row controls a thumb can hit without removing a field by mistake.
- Metric: 12 Small screens (also 11 Accessibility)
- Severity: minor
- Fix: Stack the three add buttons one per row on phones. Replace the arrow and trash icons with a drag handle plus a "⋯" menu (Move up, Move down, Remove) that is 44px.
- Effort: S
- Confidence: saw it myself twice

### Create panel has both "Close" and "Cancel", and 22px icons
- Where: https://crm.profitpad.com/objects/contacts at 375 (also 768)
- Steps: 1. Tap "+" (Create contact).
- Saw: The header has a "Close" button and the footer has "Cancel"; both do the same thing. The email and phone rows have a "Primary" star and a "Remove email 1" trash icon at 22x22, and a "No label" chip at 67x23, even on the only, empty row. At 768 the footer reads "⌘+Enter to create", a keyboard hint on a touch tablet.
- Expected: One dismiss control (an X icon in the header, or Cancel only), no primary or remove controls until a second row exists, and 44px targets on touch.
- Metric: 5 Consistency (also 11 Accessibility)
- Severity: polish
- Fix: Replace "Close" with a 44px X, hide star and trash on a single empty row, and only show the keyboard hint on pointer devices (`@media (hover: hover)`).
- Effort: S
- Confidence: saw it myself twice

### Floating "Show view tools" button covers custom view content on phone
- Where: https://crm.profitpad.com/view/#closed-won-by-week at 375
- Steps: 1. Open the view at 375 by 812. 2. Scroll to the "By week" card.
- Saw: A 28x28 button with a sliders icon (accessible name "Show view tools") floats at the bottom left above the hotbar and sits on top of the "By week" card.
- Expected: Tools should live in the page header or behind the "⋯" menu, and not cover content.
- Metric: 12 Small screens (also 4 Visual hierarchy)
- Severity: polish
- Fix: Move the view tools into the header next to the title, or reserve a bottom margin so the floating button never overlaps cards. Make it 44px if it stays.
- Effort: S
- Confidence: saw it once

### Chart smooths four data points into a misleading curve
- Where: https://crm.profitpad.com/view/#closed-won-by-week at 375
- Steps: 1. Open the view and look at "Closed won amount per week".
- Saw: With "Deals won 4" over "4 weeks", the USD line is drawn as a smooth curve that swoops from about 20K down to about 2K between Aug 3 and Nov 2, 2026. This suggests continuous values in weeks with no wins. The first paint also showed the chart cut off at the top with white below for about 2 seconds.
- Expected: Weekly totals with gaps should show as bars or as a straight line with markers, with zero weeks shown as zero.
- Metric: 4 Visual hierarchy (also 9 Craft)
- Severity: minor
- Fix: Use bars for weekly amounts, or a linear line with point markers, and fill empty weeks with 0.
- Effort: S
- Confidence: saw it once

### Small toolbar targets on phone tables
- Where: https://crm.profitpad.com/objects/contacts at 375
- Steps: 1. Open Contacts at 375 by 812.
- Saw: The view tab's "View options" kebab is 20x20. Search, Filters, Sort, Edit columns and More options are 32x32. "Add view" is 91x27. The title's record count is cut to "114 re…".
- Expected: Toolbar controls at 44px on touch screens.
- Metric: 11 Accessibility (also 12 Small screens)
- Severity: minor
- Fix: Raise icon buttons to 44px hit areas (visual size can stay 32px with padding). Make the tab kebab 44px or open the view menu with a long press on the tab. Move the count under the title on phones.
- Effort: S
- Confidence: saw it myself twice

### Campaign editor placeholders are paths and get cut off
- Where: https://crm.profitpad.com/objects/email_campaigns/0000000008?tab=editor at 375
- Steps: 1. Open "Lead nurture" > Campaign. 2. Scroll to Emails.
- Saw:
  - The "From name" and "From address" placeholders read "Settings > Postmark Email sender".
  - The Preheader placeholder is cut off to "What happens after you get in touc".
  - The email template picker is cut off to "The campaign's template (wh…".
  - The schedule field "YYYY-MM-DD HH:MM" sits half under the bottom hotbar when scrolled to the end.
  - The tabs nest "Campaign" inside "Campaign".
- Expected: Placeholders show the actual inherited value ("Chris at ProfitPad"), with the settings path as help text below. Nested tabs should have different names.
- Metric: 3 Plain language (also 12 Small screens)
- Severity: minor
- Fix: Show the inherited sender as greyed text, with a "Change in Settings > Postmark Email" link underneath. Rename the inner tabs "Setup" and "Preview". Add bottom padding equal to the hotbar height.
- Effort: S
- Confidence: saw it once

### Escape does nothing while focus sits on "Add filter"
- Where: https://crm.profitpad.com/objects/contacts at 375
- Steps: 1. Tap Filters. 2. Tap "+ Add filter" (the property picker opens, focus stays on the button). 3. Press Escape twice.
- Saw: Neither the picker nor the panel closed. After I clicked into the search box, Escape closed the picker, and a second Escape closed the panel.
- Expected: Escape should close the top-most layer wherever focus is.
- Metric: 5 Consistency (also 11 Accessibility)
- Severity: polish
- Fix: Move focus into the picker's search box when it opens, or handle Escape at the document level for the top-most popover.
- Effort: S
- Confidence: saw it once

### Booking page time zone is a transparent native select
- Where: https://crm.profitpad.com/p/book/#chris, all widths
- Steps: 1. Open the public booking page. 2. Inspect the "Times are shown in" control.
- Saw: The styled "America/Toronto" box has a native `select` with opacity 0 laid over it, with 418 options. Tapping it would open the browser's own list.
- Expected: House rule 2 (app's own menu-style control). Note that on phones a native wheel may well be the better choice here, so this could become a stated exception instead.
- Metric: 5 Consistency
- Severity: polish
- Fix: Either use the app's searchable menu (search by city), or record public time zone pickers as an exception to rule 2.
- Effort: S
- Confidence: inferred (seen in the page's markup; I did not open the native list)

### Booking slot list scrolls inside a short box at 1024
- Where: https://crm.profitpad.com/p/book/#chris at 1024 by 768
- Steps: 1. Open the booking page at 1024 by 768.
- Saw: The times column scrolls inside its own box. The "Afternoon" row "2:30 PM" is cut off at the bottom edge of the card, while the page below the card is empty.
- Expected: The slot list shows more times or grows with the page, with a fade at the bottom edge if it must scroll.
- Metric: 12 Small screens
- Severity: polish
- Fix: Let the card fill the viewport height, and add a bottom fade to the slot list.
- Effort: S
- Confidence: saw it once

## 4. Already great

- No horizontal page scroll anywhere at 375, 768 or 1024. The layout never breaks the viewport.
- Object tables become clean labelled cards on phones, and the filter panel becomes a full-screen sheet with a clear footer note ("Filters in a group must all match; any group can match.").
- The phone settings navigation (scrolling section strip plus a list button that opens grouped sections) is excellent and should be reused at tablet width.
- The tablet icon rail (44x40 targets) is a sensible middle step between hotbar and sidebar.
- CRM inputs are 16px with `autocomplete=off`, and muted text contrast is 7.69:1 everywhere I measured.
- The public booking page is polished at every width: clear step pills ("Time > A few questions > Booked"), 45px slot buttons and readable day cells.
- The form builder and campaign editor reflow into one sensible column on phones, and "Save form" stays disabled until a change.
- The quote preview at 1024 is clean and professional.

## 5. Big ideas

1. **A real tablet tier.** Today 768 mostly gets the desktop layout squeezed: three-column settings, record pages split into half-width properties and builder columns, desktop keyboard hints. Define a tablet layout: collapsible settings navigation, builders and previews full width with properties in a drawer, and 44px targets.
2. **One overflow pattern for every tab strip and table.** Edge fades plus a "More" menu for tabs, and card mode for every table under 800px (settings tables included), so nothing silently hides past the edge.
3. **Previews that scale.** Quote, invoice and email previews should render at their true page width and scale down to fit the frame, like a PDF thumbnail, so customers' documents always look right in the CRM.
4. **Touch-first sizing token.** A single `--hit` size (44px) applied to every icon button, row action and chip when `(pointer: coarse)`, while visuals stay compact on desktop.
5. **Honest status badges.** One shared status component for forms, quotes and booking pages that reads Draft, Published (no link), or Live (link exists), so "Live" never sits above "No link yet".

## 6. Not covered

- **Public quote page:** no quote in the seed data has a customer link (the "Customer link" card says "No link yet" on every quote I opened, and none of the 16 has a key), and I may not publish or make a link. So I could not judge the public quote at any width.
- **Quote line-item editor:** I found no line-item editing surface on the quote record at any width. Only the Preview, the Template picker and the Signing JSON box were visible. I did not open Associations to edit line items.
- **Public form and booking pages:** I did not submit or book anything, so validation and success states are untested.
- **Native picker behavior:** the transparent booking time zone select was not opened.
- **Out of scope for me:** the phone hotbar, contact record, activities and card scanner (UXT-11).
- **Dark mode:** not checked (UXT-13).
- **Viewport emulation kept resetting:** the browser pane cleared my emulated size once mid-run (it reverted to 800px wide). I set it again and reloaded before every measurement.

## 7. Cleanup

- Created nothing. No records, views, filters or sorts were saved. The contacts filter panel was opened and closed without adding a condition. Both create panels were cancelled without creating. No form, automation, campaign or quote was saved, published, enabled or sent.
- My tab was reset to the desktop preset and closed.
