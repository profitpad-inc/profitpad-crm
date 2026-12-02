# UXT-13 Dark mode and theme judge

Run on 2026-12-02 against https://crm.profitpad.com, desktop at 1440 by 900, phone at 375 by 812. My tab closed itself once mid-run (the browser pane restarted); I opened a new one and carried on.

Appearance setting: I found Settings > Account > Appearance set to **Light**. I tried **Match device**, then used **Dark** for the pass, and at the end set it back to **Light**. I checked it afterwards: aria-pressed on "Light" is true, and the app stays light after a reload even with the tab's color scheme set to dark.

Match device test: with Match device chosen, the app went dark (body rgb(28, 29, 34)) when resize_window colorScheme was dark, went light (rgb(255, 255, 255)) when I switched the scheme to light, and went dark again when I switched back. It follows the device live, with no reload. With Light or Dark chosen, the device scheme is ignored, as designed. So the earlier "app stays light" report comes from this account being set to Light, not from a broken Match device.

## 1. Scores

| Page or flow | Metrics and scores (1 to 5) | Reasons |
|---|---|---|
| Appearance setting (Settings > Account) | 3 Plain language 4, 6 Feedback 4, 9 Craft 3, 11 Accessibility 2, 12 Small screens 2 | Clear three-way choice that switches instantly. In dark the selected segment is hard to tell apart, and the buttons are 28px tall on a phone |
| Home (dark) | 4 Visual hierarchy 4, 9 Craft 4, 5 Consistency 4 | Calm and clean, icons adapt, nothing leaks. Tinted icon tiles read well |
| Contacts table, Filters panel, Edit columns (dark) | 9 Craft 3, 11 Accessibility 3, 5 Consistency 3 | Body and muted text are fine, but the search placeholder is the browser's default grey, off switches nearly vanish, and the blue button text fails contrast |
| Contact, deal and quote record pages (dark) | 4 Visual hierarchy 4, 9 Craft 3, 11 Accessibility 3 | Good three-column structure, borders hold. The "Primary" badge and accent links fail contrast. The quote preview stays a white sheet, which is right for a document |
| Automation page, flowchart, code (dark) | 9 Craft 3, 5 Consistency 4 | The flowchart adapts well. The code viewer is one flat color with no syntax highlighting |
| Landing page record (dark) | 6 Feedback 2, 9 Craft 2 | The preview sits as a blank white box for more than 3 seconds with no spinner. The avatar initials read "W(" |
| Create side panel (dark) | 9 Craft 3, 11 Accessibility 3 | Styled placeholders pass. Input boxes have almost no visible edge (border ratio 1.25 against the panel) |
| Confirm modal, menus, dropdowns, date picker (dark) | 9 Craft 3, 11 Accessibility 2, 7 Forgiveness 4 | They look right, but the red "Move to recycle bin" button is 3.4:1, and focus does not go back to the trigger after Cancel |
| Search palette, More menu (dark) | 9 Craft 4, 8 Speed 4 | Fast and tidy. The "See all 29" link is 4.02:1 |
| Email composer (dark) | 9 Craft 1, 5 Consistency 2 | The signature is drawn as a bright white slab inside the dark editor |
| Custom views (Reporting, Closed won by week, Contacts and companies) | 6 Feedback 2, 9 Craft 3, 5 Consistency 3 | Charts adapt to dark, but they take 5 to 10 seconds to appear with no loading state. A smoothed line implies values where none exist |
| Settings pages (Account, Theme, Security log, Roles, Users, Properties, Currencies, Navigation menus) | 4 Visual hierarchy 4, 9 Craft 3, 11 Accessibility 3 | Consistent and readable in dark. Blue role pills fail contrast. The Security log shows raw event names and JSON |
| Card scanner /scan (dark) | 9 Craft 4 | Clean, centered, adapts |
| Public form and booking pages | 5 Consistency 3, 9 Craft 4 | They always stay light whatever the device. They look polished |
| Phone, 375 dark (Home, contacts, contact, Reporting, Settings) | 12 Small screens 3, 9 Craft 4 | No overflow, and the dark mode carries over well. The count is truncated to "108 re...", and Reporting shows a long blank area while it loads |

## 2. Measurements

- Appearance control: Light / Dark / Match device are `button` elements with aria-pressed. The original value was Light. Saving shows no toast; the instant theme change is the feedback.
- Match device follows `prefers-color-scheme` live: dark, then light, then dark, matching each resize_window colorScheme change with no reload.
- Theme colors seen (computed): light page #ffffff, text rgb(11,18,32), muted rgb(71,84,103), primary rgb(29,78,216). Dark page rgb(28,29,34) (#1c1d22, a neutral grey), panels rgb(15,19,28), sidebar rgb(10,15,26) (#0a0f1a, navy), text rgb(230,234,240), muted rgb(154,164,180), primary rgb(59,118,239) (#3b76ef), danger rgb(240,87,75). Neither scheme uses pure black or pure white text on its page background.
- Dark `color-scheme` on the root is "dark", so native controls (row checkboxes, scrollbars, the date input) adapt.
- Horizontal overflow at 375 in dark: none on Home, contacts, the contact record or Settings (scrollWidth 375).
- Phone touch targets: the Appearance buttons are 51x28, 49x28 and 104x28 (all below 44 tall).
- Reporting view: the cards draw at once, but the charts and the table appear only between 5 and 10 seconds after load (seen in dark desktop, dark phone and light desktop). No failed resource requests were recorded on the Reporting page.
- The landing page preview frame stayed blank white for more than 3 seconds and had rendered after 7 seconds.
- Console and network: I did not log 4xx or 5xx on the pages I measured. I did not check the console on every page.
- Unknown public URLs: `/p/form/0cTnwI0ybMnqWwSQDc_0LA` and `/p/book/C-H1baJ-0iwsIJzGZ6LNvQ` (the key from the table) silently redirected to the CRM home page `/`. The working URLs use a hash (`/p/form/#newsletter-signup`, `/p/book/#chris`).

### Contrast table

Ratios were computed with page JavaScript from computed colors, walking up the tree for the effective background. WCAG AA: 4.5 for normal text, 3 for large text and UI parts.

| Element | Light | Dark | Pass or fail |
|---|---|---|---|
| Body text (table cell, 13.5px) | 18.72 | 13.93 | Pass, pass |
| Muted text ("109 records", labels, empty states) | 7.69 | 6.68 | Pass, pass |
| Table header text | 7.69 | 6.68 | Pass, pass |
| Table search placeholder "Search contacts" (browser default rgb(117,117,117)) | 4.07 | 4.03 | Fail, fail |
| Record activity search placeholder "Search…" | 4.61 | 3.65 | Pass, fail |
| Filters property search placeholder | not measured | 3.65 | n/a, fail |
| Import paste-area placeholder | not measured | 3.65 | n/a, fail |
| Create panel placeholders (styled, e.g. "name@example.com") | not measured | 6.68 | n/a, pass |
| Primary button text ("Create contact", 14px) | 6.70 | 4.18 | Pass, fail |
| "Publish" button on the automation page (12px) | not measured | 4.18 | n/a, fail |
| Danger button "Move to recycle bin" | 6.57 | 3.40 | Pass, fail |
| Danger menu items "Archive", "Erase this person" | 6.57 | 4.94 | Pass, pass |
| Accent text links and buttons ("Scan card", "See all 29") | 6.70 | 4.02 | Pass, fail |
| "Primary" email badge (11px) | 5.56 | 4.17 | Pass, fail |
| Blue role pill "Super Admin" and avatar initials (11 to 12px) | not found in light | 3.58 | n/a, fail |
| Green status pill "Active" | 5.11 | 6.28 | Pass, pass |
| Grey pill "No email" | 7.36 | 7.89 | Pass, pass |
| Disabled button ("Apply", "Create") | opacity 0.5 | opacity 0.5 | Exempt (disabled) |
| Off toggle-switch track vs dialog background (UI part, needs 3) | not measured | 1.39 | n/a, fail |
| Text input border vs panel (create panel) | not measured | 1.25 | n/a, fail (fields have no visible edge) |
| Keyboard focus ring (2px outline rgb(226,232,240) on the navy sidebar) | not measured (programmatic focus shows no ring) | well above 3 | n/a, pass |
| Focused input ring (#3b76ef border plus a 25% glow, vs rgb(28,29,34)) | not measured | 4.02 | n/a, pass (UI part) |

## 3. Findings

### Email signature renders as a bright white block in the dark composer
- Where: https://crm.profitpad.com/objects/contacts/000000000b?tab=emails
- Steps: 1. Set Appearance to Dark. 2. Open contact Rachel Skye. 3. Click "Email" in the action row.
- Saw: The editor is dark, but the signature ("Cheers, Chris" plus the ProfitPad logo) sits inside a full-width pure white rectangle under the "Write your email… (# for a snippet)" placeholder.
- Expected: The signature preview blends into the editor in dark (or sits in a clearly framed "as sent" preview card), with no flash of white.
- Metric: 9 Craft
- Severity: major
- Fix: Render the signature preview on the editor background in dark, or wrap it in a framed card labelled "Signature (shown as recipients see it)". Keep the white only in the sent HTML.
- Effort: S
- Confidence: saw it once

### Primary blue fails contrast in dark mode everywhere it carries text
- Where: https://crm.profitpad.com/objects/contacts, and any page with a primary button, accent link or blue badge
- Steps: 1. Set Appearance to Dark. 2. Open Contacts. 3. Measure "Create contact", "Scan card", and the "See all 29" link in the search palette.
- Saw: White on #3b76ef is 4.18:1 ("Create contact", "Apply", "Create", "Publish"). #3b76ef text on #1c1d22 is 4.02:1 ("Scan card", "See all 29"). "Primary" badge 4.17:1, "Super Admin" pill 3.58:1. All pass in light (6.7 and 5.56).
- Expected: AA 4.5:1 for normal-size text in both schemes.
- Metric: 11 Accessibility
- Severity: major
- Fix: Split the dark accent into two tokens: a darker fill for buttons that carries white text (about #2f62d6 or deeper), and a lighter tint for text and links on dark (about #6b9bff). Use the lighter tint for pills and badges too.
- Effort: S
- Confidence: saw it myself twice

### Danger button is 3.4:1 in dark
- Where: https://crm.profitpad.com/objects/contacts/000000000b
- Steps: 1. Dark Appearance. 2. Open the record's ⋮ menu. 3. Click "Archive". 4. Look at "Move to recycle bin".
- Saw: White text on rgb(240,87,75) measures 3.40:1. In light the same button is 6.57:1.
- Expected: 4.5:1 or more for the most consequential button on screen.
- Metric: 11 Accessibility
- Severity: major
- Fix: Use a deeper red fill in dark (around #c9372c) with white text, and keep the brighter red for danger text on dark backgrounds.
- Effort: S
- Confidence: saw it once

### Custom view charts take 5 to 10 seconds to appear, with no loading state
- Where: https://crm.profitpad.com/view/#reporting (also at 375 wide)
- Steps: 1. Open Reporting. 2. Watch for 10 seconds.
- Saw: The stat cards render at once, but "Won by month" and "Open deals by stage" show empty frames (in dark, empty axes at 3 seconds; in light, blank cards at 5 seconds). The "Biggest open deals" table is missing until the charts fill in. On the phone at 5 seconds, everything below the "Won by month" heading was blank.
- Expected: Charts appear within about a second, or show a spinner or skeleton bars while loading.
- Metric: 6 Feedback
- Severity: major
- Fix: Show the app's spinner or a skeleton in each chart card until its data arrives, and look into why the view's queries take this long.
- Effort: M
- Confidence: saw it myself twice

### Landing page preview is a blank white box while it loads
- Where: https://crm.profitpad.com/objects/landing_pages/0000000002
- Steps: 1. Dark Appearance. 2. Open "Website build pitch (Sunset)". 3. Look at the Preview tab.
- Saw: A large pure white rectangle with only a "Draft preview" badge for more than 3 seconds. The page had drawn by 7 seconds. The "Draft preview" badge then overlaps the page's own "Let's talk" button in the top right corner.
- Expected: A dark placeholder with a spinner until the frame loads, and a badge that does not cover page content.
- Metric: 6 Feedback
- Severity: minor
- Fix: Give the iframe container the panel background and the standard spinner until the load event fires. Move the badge outside the frame, into the toolbar next to "Desktop / Mobile / HTML".
- Effort: S
- Confidence: saw it once

### Weekly chart draws a smooth line through weeks with no data
- Where: https://crm.profitpad.com/view/#closed-won-by-week
- Steps: 1. Open "Closed won by week". 2. Compare the line with the "By week" table below it.
- Saw: The table lists four weeks (Jul 6 $19,837.35, Aug 3 $21,402.83, Sep 7 $1,582.66, Nov 2 $2,228.53), but the line stays near $20K across July and August and glides down through September as if every week in between had wins.
- Expected: Weeks with no wins drawn at zero (or as bars), so the shape matches the table.
- Metric: 9 Craft
- Severity: minor
- Fix: Fill missing weeks with 0, and use straight segments or bars instead of a smoothed curve for sparse counts.
- Effort: S
- Confidence: saw it myself twice

### Search placeholders use the browser's default grey and fail contrast
- Where: https://crm.profitpad.com/objects/contacts (table search), the record activity search, Filters > Add filter search, and the Import paste area
- Steps: 1. Open Contacts in either scheme. 2. Measure the "Search contacts" placeholder.
- Saw: Placeholder color rgb(117,117,117), the browser default: 4.07:1 in light and 4.03:1 in dark. 3.65:1 in the Filters picker, record search and Import paste area in dark. The create panel's placeholders are styled with the muted token and reach 6.68:1, so the two kinds look different.
- Expected: One placeholder token, themed per scheme, passing 4.5:1.
- Metric: 5 Consistency
- Severity: minor
- Fix: Set `::placeholder { color: var(--muted) }` globally (rgb(154,164,180) in dark and rgb(71,84,103) in light both pass).
- Effort: S
- Confidence: saw it myself twice

### Off switches and input edges almost disappear in dark
- Where: https://crm.profitpad.com/objects/contacts > Edit columns dialog, and the Create contact side panel
- Steps: 1. Dark Appearance. 2. Open Edit columns and look at the "Created by" and "Updated by" switches. 3. Open Create contact and look at the "Last name" field.
- Saw: The off switch track rgb(46,54,70) on the dialog's rgb(28,29,34) is 1.39:1, so only the white knob shows. Input borders are 1.25:1, so the fields read as plain text ("--") rather than boxes.
- Expected: UI parts at 3:1 or more, so a switch and a field are recognisable at a glance.
- Metric: 11 Accessibility
- Severity: minor
- Fix: Lighten the off track in dark (about rgb(82,92,112)) or give it a 1px border, and lift the input border token to about rgb(70,80,98).
- Effort: S
- Confidence: saw it once

### Dark palette mixes neutral grey content with a navy sidebar and menus
- Where: https://crm.profitpad.com/objects/contacts, and the More menu
- Steps: 1. Dark Appearance. 2. Compare the sidebar and More menu with the page.
- Saw: The page is a neutral grey (#1c1d22). The sidebar (#0a0f1a), the More menu, the panels (rgb(15,19,28)) and the table borders are blue-tinted. Dialogs and dropdowns use the same rgb(28,29,34) as the page, so they are separated from it only by a border and a shadow.
- Expected: One temperature family, with elevated surfaces (menus, modals, popovers) a step lighter than the page.
- Metric: 9 Craft
- Severity: minor
- Fix: Tint the page background slightly blue (about #151a24) to match the sidebar, and give menus and modals a surface token one step lighter (about #1e2532).
- Effort: S
- Confidence: saw it myself twice

### Selected Appearance segment is hard to see in dark
- Where: https://crm.profitpad.com/settings (Account)
- Steps: 1. Choose Dark. 2. Look at the Light / Dark / Match device control.
- Saw: The selected "Dark" segment differs from the others only by a faint lighter fill. On the phone the buttons are 28px tall.
- Expected: A clearly raised selected segment, and at least 44px touch height on phones.
- Metric: 11 Accessibility
- Severity: polish
- Fix: Give the selected segment the panel surface plus a border or the accent underline, and increase the height at phone widths.
- Effort: S
- Confidence: saw it myself twice

### Focus is not returned to the trigger after cancelling the confirm modal
- Where: https://crm.profitpad.com/objects/contacts/000000000b
- Steps: 1. Open ⋮ > Archive. 2. Click Cancel. 3. Press Tab twice.
- Saw: Focus landed on the sidebar's second item (the search button), not near the ⋮ menu that opened the dialog.
- Expected: After closing, focus returns to the ⋮ button.
- Metric: 11 Accessibility
- Severity: minor
- Fix: Store the opener element when the dialog opens and call focus() on it when the dialog closes.
- Effort: S
- Confidence: saw it once

### Code viewer has no syntax highlighting
- Where: https://crm.profitpad.com/objects/automations/0000000003 > Code tab
- Steps: 1. Open "Example: RFP emails to contacts". 2. Click Code.
- Saw: Every token is the same text color rgb(230,234,240), with only grey line numbers.
- Expected: Light syntax coloring tuned for each scheme, as in modern editors.
- Metric: 9 Craft
- Severity: polish
- Fix: Add a small highlighter with one theme per scheme.
- Effort: M
- Confidence: saw it once

### Date fields switch from "Oct 9, 2026" to "2026-10-09" when edited
- Where: https://crm.profitpad.com/objects/deals/000004940a (Close date), and the date filter in https://crm.profitpad.com/view/#closed-won-by-week
- Steps: 1. Click the Close date value.
- Saw: The display "Oct 9, 2026" becomes the text "2026-10-09". The picker opens upward and covers the Name to Pipeline fields. The view's date field does the same ("Jan 1, 2026" becomes "2026-01-01").
- Expected: The same human date format while editing.
- Metric: 5 Consistency
- Severity: polish
- Fix: Keep the display format in the input and parse it, or show the picker only.
- Effort: S
- Confidence: saw it myself twice

### Wrong public form or booking URL silently opens the CRM home page
- Where: https://crm.profitpad.com/p/form/0cTnwI0ybMnqWwSQDc_0LA and https://crm.profitpad.com/p/book/C-H1baJ-0iwsIJzGZ6LNvQ
- Steps: 1. Open either URL (built from the key shown in the Forms and Booking pages tables).
- Saw: Redirected to "/" with "Welcome back, Chris". A visitor without a session would presumably hit the sign-in page instead (inferred, not tested).
- Expected: A public "This page isn't available" message.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Give unknown /p/ routes a public not-found page. Also show the full public URL in the tables so nobody has to build it from a key.
- Effort: S
- Confidence: saw it myself twice

### Landing page avatar shows "W(" as initials
- Where: https://crm.profitpad.com/objects/landing_pages/0000000002
- Steps: 1. Open "Website build pitch (Sunset)".
- Saw: The record avatar reads "W(".
- Expected: Letters only ("WS" or "WB").
- Metric: 9 Craft
- Severity: polish
- Fix: Strip non-letters before taking initials.
- Effort: S
- Confidence: saw it once

### Theme page says nothing about Match device or contrast
- Where: https://crm.profitpad.com/settings/theme
- Steps: 1. Open Settings > Theme (look only).
- Saw: "Each person picks light or dark in Settings > Account." There is no mention of Match device, and no contrast warning, even though the stock dark Primary #3b76ef fails with white text.
- Expected: The copy names all three choices, and each color row warns when text on it would fall below 4.5:1.
- Metric: 3 Plain language
- Severity: minor
- Fix: Change the copy to "Each person picks Light, Dark or Match device in Settings > Account", and add a live contrast badge next to Primary, Text and Secondary text.
- Effort: M
- Confidence: saw it once

## 4. Already great

- Match device works properly and switches live with no reload.
- `color-scheme: dark` is set, so native checkboxes, scrollbars and date inputs adapt. No white native controls leak in the CRM.
- The flowchart, date picker, dropdown menus, Filters panel, search palette and card scanner all look native to the dark theme.
- Body and muted text pass comfortably in both schemes (13.93 and 6.68 in dark), and there is no pure black page or pure white text.
- Charts in views re-color for dark (blue bars, green bars, readable axes once loaded).
- Keyboard focus ring on dark is a clear 2px light outline with an offset.
- The quote preview stays a white document inside the dark page, which is the right choice for something printed or sent.
- The phone layout in dark has no overflow and tabbed record pages that read well.

## 5. Big ideas

1. Make Match device the default for new users, and say so on the Theme page. That is what users of modern tools expect.
2. Split the brand color into "fill" and "text" tokens per scheme, and add a live contrast checker to Settings > Theme, so admins cannot pick a failing palette.
3. Define a dark elevation scale (page, panel, raised, overlay), so modals, menus and popovers lift off the page instead of sharing its color.
4. Give views and preview frames a shared loading skeleton, and make them load fast enough that charts appear with the page.
5. Offer an optional dark style for public pages (forms and booking), driven by the visitor's device, to match the CRM's polish.

## Light versus dark, same five pages

Pages compared: Home, Contacts, the Rachel Skye contact, Settings > Account and Reporting. Light feels more finished. Every measured text element passes in light, the single navy-sidebar and white-content pairing is coherent, and buttons read crisply. Dark is close behind and well built structurally, but it loses on accent contrast (buttons, links, badges, danger), the grey-versus-navy mix, surfaces that do not lift, and one obvious white leak in the email composer.

## 6. Not covered

- Toasts in dark: I found no harmless action that triggers a toast without creating data (saving Appearance shows none), so toasts are unjudged.
- Contrast inside custom view iframes: the frame is cross-origin, so I judged chart text by eye only.
- Light-scheme values for some elements (Filters picker placeholder, off switch, input borders, "Publish", blue role pill): not measured because of the budget.
- Console errors were not checked on every page.
- The Appearance control on a second device (whether "for you on this device" really stays per device) was not tested.

## 7. Cleanup

- I created no records. I opened the email composer and cancelled it (nothing sent), opened the Archive modal twice and cancelled both times, and opened the Close date and Stage editors and pressed Escape both times (the values were unchanged per the page text afterwards).
- I set a temporary localStorage key `__uxt13` and removed it straight away.
- Appearance: found Light, used Match device and Dark during the test, and restored Light (verified).
- I did not touch Settings > Theme. I reset the tab viewport to the desktop preset and closed my tab.
