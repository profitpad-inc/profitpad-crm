# UXT-08 Workspace admin

Tester: UXT-08. Target: https://crm.profitpad.com, desktop viewport 1440 by 900, light scheme. Signed in as an Admin. Date on screen: Dec 2, 2026.

Covered: Settings > Objects, Properties, Option lists, Association labels, Calculations, Currencies, Imports and exports, Knowledge base, Navigation menus, the settings area's own menu, and the contact import flow started from the Contacts table.

## 1. Scores

Scale 1 to 5. Metrics most relevant to this brief: 1, 2, 3, 5, 7. A dash means not judged.

| Page or flow | 1 Orientation | 2 Findability | 3 Plain language | 4 Hierarchy | 5 Consistency | 6 Feedback | 7 Forgiveness | 8 Speed | 9 Craft | 11 A11y | Reason |
|---|---|---|---|---|---|---|---|---|---|---|---|
| Settings menu (the left list) | 4 | 3 | 4 | 4 | 4 | 4 | - | 2 | 4 | 3 | Clear groups and active state, but 32 items in a 1416px list on a 900px screen, no filter, not reachable from global search, tab title never changes |
| Objects | 4 | 3 | 4 | 4 | 4 | 4 | 4 | 4 | 4 | 3 | Clean table, search in URL, good create dialog; row click leaves Settings for the record table |
| Properties (list, create, edit, archive, delete) | 4 | 4 | 3 | 4 | 4 | 4 | 4 | 3 | 4 | 3 | Strong flow and a great type-to-confirm delete; raw server errors, heavy jargon in the create form, filters not in URL |
| Option lists | 3 | 3 | 2 | 3 | 3 | 4 | 4 | 3 | 4 | - | A list cannot be given choices on its own page; dense explanations; inline form instead of the modal used elsewhere |
| Association labels | 4 | 4 | 2 | 3 | 3 | - | - | - | 3 | - | Form labels are hard to parse ("Most records per record"); row actions clipped off the right edge |
| Calculations | 4 | 4 | 2 | 4 | 4 | - | - | - | 4 | - | Reads like a queue monitor for engineers, not a settings page for an admin |
| Currencies | 5 | 4 | 4 | 5 | 4 | 5 | 2 | 4 | 5 | 4 | Best page in the area: sticky unsaved bar, clear status; but leaving the page drops unsaved changes silently |
| Imports and exports (history) | 4 | 2 | 3 | 4 | 3 | 4 | 2 | 3 | 4 | - | History only, no way to start an import here, no link to imported records, no undo, different date format |
| Import flow (from Contacts > Import) | 4 | 3 | 4 | 5 | 4 | 5 | 4 | 4 | 5 | 3 | Excellent: paste or file, auto mapping, fix-before-import step, dry-run counts, progress, summary |
| Knowledge base | 4 | 4 | 3 | 4 | 3 | 4 | 4 | 4 | 4 | - | Useful topic chips and version history; convoluted intro, new article lands out of sight |
| Navigation menus | 4 | 4 | 3 | 4 | 3 | 4 | 3 | 3 | 4 | 3 | Safe default (my own menu), live sidebar update; no Discard, two names for the default menu, flat chooser list |

House rule 5 (Save greyed out until changed): held everywhere I checked (property edit dialog, option list edit, knowledge article edit, Calculations, Currencies, Navigation menus "Save menu").

## 2. Measurements

- First load, `/settings`: `responseStart` 8 ms, `domContentLoadedEventEnd` 52 ms, `loadEventEnd` 53 ms.
- In-app navigation, Account to Objects (click to table present): 23 ms.
- Console errors: 4 on the Account page load ("Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set."). No others apart from the two I triggered on purpose.
- Failed requests: one 409 (duplicate property internal name) and one 400 (minimum above maximum), both provoked by me.
- Horizontal overflow at 1440: document, none. Association labels table: table 1093px wide inside a 1062px wrapper, so the row action button ("Actions for POC", right edge at 1416px) sits outside the visible card.
- Settings menu height: 1416px of content in a 900px viewport (scrolls; scroll position is kept across page changes, measured 516.5 before and after).
- Contrast (light): heading 18.72, body muted text 7.69 (rgb(71, 84, 103) on white), settings group label 6.79, table link 6.7, active menu item 5.65, internal name code 6.79, search placeholder 4.61 (rgb(117, 117, 117) on white). "Base" badge about 6.2 and "Pinned by hand" badge about 5.2 (computed by hand from the reported colours). All pass 4.5.
- Unlabelled inputs on the Properties list: 0. In the Create object dialog the "Internal name" and "Description" boxes had no accessible name, and the toggle's name was "on".
- Row action buttons: 24 by 24px.
- Two `h1` elements on every settings page ("Settings" and the page title). Tab title is "Settings · ProfitPad CRM" on every settings page.
- Keyboard: 25 Tab presses from page load to reach "Knowledge base" in the settings menu; focus ring visible (2px solid rgb(29, 78, 216)).
- Clicks versus shortest path:
  - Add a property to contacts: Settings > Properties > Create property > type label > Create = 4 clicks, the shortest possible.
  - Import contacts from a clean file: Contacts > Import > paste > Use pasted rows > Next > Import 5 rows > Done = 6 clicks, shortest possible. With one unmapped column and two bad values it took 13.
  - Start an import beginning at Settings > Imports and exports: no path on the page, one wrong turn, then 2 clicks elsewhere.
  - Remove a custom property for good: row menu > Archive > Active filter > Archived > row menu > Delete permanently > type internal name > Delete permanently = 7 clicks plus typing.
  - Find "Currencies" through the search palette: not possible ("No matches.").

## 3. Findings

### Unsaved settings are thrown away without warning when you leave the page
- Where: https://crm.profitpad.com/settings/currencies
- Steps: 1. Open Settings > Currencies. 2. Change "How often" from "Every day" to "Every 2 days". The bar "You have unsaved changes." with Discard and Save appears. 3. Click "Imports and exports" in the settings menu. 4. Go back to Currencies.
- Saw: The page changed at once with no question. On return "How often" read "Every day" again. Nothing said the change was dropped.
- Expected: The app's own confirm modal ("Leave without saving?" with Save, Discard, Stay), or the draft kept.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Guard in-app navigation and tab close while any settings form is dirty, using the existing confirm modal. Apply to every page that shows the unsaved bar.
- Effort: M
- Confidence: saw it myself twice (changed, left, came back, value was the old one; confirmed again by reading the value later)

### Server error text shown raw in the Create property dialog
- Where: https://crm.profitpad.com/settings/properties
- Steps: 1. Create a property with label "UXT-08 Text prop". 2. Click Create property again, type the same label, pick type Number, click Create. 3. Change the label, set Minimum 10 and Maximum 5, click Create.
- Saw: Step 2: `a property with api_name "uxt_08_text_prop" already exists on pc_0010`. Step 3: `min cannot be greater than max`. After I fixed the label, the old duplicate error stayed on screen until the next submit.
- Expected: Sentence case, the app's own terms, placed at the field: "Contacts already has a property with the internal name uxt_08_text_prop. Pick another." and "Minimum cannot be higher than Maximum."
- Metric: 3 Plain language
- Severity: major
- Fix: Map known errors to friendly copy; never show "api_name" (the UI calls it "Internal name") or internal IDs such as "pc_0010". Check the internal name for duplicates while typing and mark the field. Clear an error when its field changes.
- Effort: S
- Confidence: saw it myself twice (two different raw messages)

### An option list cannot be given choices on the Option lists page
- Where: https://crm.profitpad.com/settings/option-lists
- Steps: 1. Click "New option list". 2. Type a name, leave the dropdowns empty, click "Create list". 3. Open the new row's menu.
- Saw: The row shows Dropdowns "None yet" and Choices "--". The menu offers only "Link a dropdown", "Rename" and "Delete list". There is nowhere to add, reorder or recolour choices here; the intro says to do that "on any linked dropdown (under Properties)".
- Expected: The page named "Option lists" lets me open a list and edit its choices, and shows where it is used.
- Metric: 2 Findability
- Severity: major
- Fix: Make the row open a list editor (the same choices editor used in the property dialog), and offer "Add choices" on an empty list. If lists must stay derived from dropdowns, do not allow creating an empty one, or say what to do next in the empty row.
- Effort: M
- Confidence: saw it once

### Settings > Imports and exports has no way to start an import
- Where: https://crm.profitpad.com/settings/imports
- Steps: 1. Open Settings > Imports and exports looking for where to import contacts.
- Saw: Only a history table ("Every import and export, newest first. Click an import to see the rows it skipped.") with two filters. No Import or Export button, and no hint that imports start from an object's table.
- Expected: A primary "Import records" button (pick object, then the same wizard), or at least a line such as "Start an import from any table: Contacts > Import".
- Metric: 2 Findability
- Severity: major
- Fix: Add "Import" and "Export" buttons with an object picker that open the existing wizard, and an empty-state hint.
- Effort: S
- Confidence: saw it myself twice

### Association labels: row actions are clipped off the right edge
- Where: https://crm.profitpad.com/settings/association-labels
- Steps: 1. Open the page at 1440px wide. 2. Look for the row menu on the "POC" row.
- Saw: The table ends after the "Associations" column; no action button is visible. Measured: table 1093px in a 1062px wrapper, button "Actions for POC" ends at x 1416, outside the card.
- Expected: The actions column visible without sideways scrolling, as on Objects and Properties.
- Metric: 4 Visual hierarchy
- Severity: major
- Fix: Let the Label and Limits columns shrink or wrap, or pin the actions column to the right edge.
- Effort: S
- Confidence: saw it myself twice (screenshot and measurement)

### Global search does not find settings pages
- Where: any page, search palette
- Steps: 1. Click the search icon (or press the shortcut). 2. Type "currencies".
- Saw: "No matches."
- Expected: "Settings > Currencies" as a result. With 32 settings pages in a list that needs scrolling, search is the fast route for regulars.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Index settings pages (and their key terms) in the palette; add a small filter box at the top of the settings menu.
- Effort: S
- Confidence: saw it once

### Clicking an object row in Settings > Objects leaves Settings
- Where: https://crm.profitpad.com/settings/objects?s=deal
- Steps: 1. Search "deal". 2. Click the "Deals" row name.
- Saw: I landed on the Deals record table (`/objects/deals`, with a stage filter already applied), under a breadcrumb "Settings > Deals". The row menu holds "Open records" and "Edit properties".
- Expected: In a settings list, clicking a row opens that thing's settings (label, icon, description, properties, associations). Opening the records is the secondary action. Built-in objects also offer no way to see or edit their own details here.
- Metric: 1 Orientation
- Severity: minor
- Fix: Make row click open an object detail panel (details, properties, labels), keep "Open records" in the menu.
- Effort: M
- Confidence: saw it once

### Property label buttons announce the description, not the label
- Where: https://crm.profitpad.com/settings/properties
- Steps: 1. Read the page's accessibility tree.
- Saw: The button for "First name" is exposed as "The contact's first name."; "City" as "City of the contact's address."; "Created by" as a 100-character sentence that is cut off. In the Create object dialog, "Internal name" and "Description" had no accessible name and the toggle was named "on". The import paste box is named only by its placeholder.
- Expected: The button's name is its visible label; the description is a tooltip or `aria-describedby`.
- Metric: 11 Accessibility
- Severity: minor
- Fix: Move the description out of the name (use a real tooltip tied with `aria-describedby`), and associate every label with its input.
- Effort: S
- Confidence: saw it myself twice

### "Add choice" does not put the cursor in the new row
- Where: https://crm.profitpad.com/settings/properties, Create or Edit a Dropdown property
- Steps: 1. Create property, type a label, pick type Dropdown. 2. Click "Add choice". 3. Start typing.
- Saw: A blank row appeared but focus stayed elsewhere. In the create dialog my typed "Alpha" went into the property Label, and the property was saved as "UXT-08 Drop propAlpha" with internal name `uxt_08_drop_propalpha`, which cannot be changed later. In the edit dialog focus stayed on the "Add choice" button. Pressing Enter in a choice label does nothing.
- Expected: Focus moves to the new choice's Label; Enter adds the next row.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Focus the new row on add; Enter in the last row adds another; paste of several lines makes several choices.
- Effort: S
- Confidence: saw it myself twice (focus not moved, both dialogs); the text landing in Label, saw it once

### Association label form uses labels that are hard to understand
- Where: https://crm.profitpad.com/settings/association-labels, "New label"
- Steps: 1. Click "New label". 2. Read the form.
- Saw: "Label (what a record on the other side is to a record)", "Label from the other side (what a record is to a record on the other side, optional)", and two fields both called "Most records per record". Footer: "Needs an object, the other object and a label."
- Expected: Labels that use the chosen object names, for example "A contact's company is its…" and "Each contact can have at most … companies".
- Metric: 3 Plain language
- Severity: minor
- Fix: After both objects are picked, rewrite the four labels with the real object names, and show a live sentence preview ("Ada Lovelace is the Billing contact of Acme").
- Effort: S
- Confidence: saw it once

### Create property form leads with expert options and jargon
- Where: https://crm.profitpad.com/settings/properties, "Create property"
- Steps: 1. Click "Create property". 2. Read the default (Text) form, then pick Dropdown.
- Saw: For a plain text field the form shows "Health information (PHI): on a computer, values stay hidden until someone points at them", "Must be valid JSON", "Pattern (regular expression, optional)" with placeholder `^[A-Z]{2}[0-9]{4}$`. Dropdown adds "API writes may add new choices", "Fill choices with every active user", and the note "Removing a choice deletes it, which the database refuses while records still use it." The dialog title does not say which object the property is being added to. The type list has no yes/no type.
- Expected: Label, type and description first; the rest under an "Advanced" fold; the object named in the title ("Create contact property").
- Metric: 3 Plain language
- Severity: minor
- Fix: Fold validation, PHI and API options under "Advanced"; name the object in the title; reword the database sentence ("A choice that records still use cannot be removed. Archive it instead.").
- Effort: S
- Confidence: saw it myself twice

### Import wizard misses obvious column matches and never shows where you are
- Where: https://crm.profitpad.com/objects/contacts, Import
- Steps: 1. Import > paste rows with headings "First Name, Last Name, E-mail, Phone number, Favourite colour, Job". 2. Click "Use pasted rows".
- Saw: First name, Last name and Email were matched. "Phone number" was set to "Don't import" although a property "Phone" exists, and "Job" was not matched to "Job title". Unmatched rows look the same as matched ones. No step indicator across the four screens. No way to create a missing property from the mapping. On the fix screen "Next" is disabled with no reason given, the message reads "not a valid phone number (this does not look like a phone number)", and the red text stays after the value is fixed. Imported contacts had no Owner and the wizard never asked.
- Expected: Fuzzy matching on common synonyms, a visible "3 of 6 columns will be imported" count with unmatched rows marked, a step indicator, and an optional "Set owner for new records".
- Metric: 2 Findability
- Severity: minor
- Fix: Match on contains and synonyms; mark skipped columns in amber with a count; add a 4-step header (Source, Columns, Fix values, Review); say why Next is disabled.
- Effort: M
- Confidence: saw it once

### Import history has no link to the imported records and no undo
- Where: https://crm.profitpad.com/settings/imports?object=contacts
- Steps: 1. Run an import. 2. Click "Import history" on the success screen. 3. Expand the new row.
- Saw: "5 rows  Existing records found by email  Finished 12/2/2026, 1:48:56 AM  No rows were skipped." Source reads "Pasted rows or API". No "View these contacts" link, no "Undo this import".
- Expected: A link to a filtered table of the records that import created or changed, and an undo for a recent import.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Tag records with their import and link to `?filters=` on it; offer "Delete the 5 contacts this import created" (to the recycle bin). Split "Pasted rows" from "API" in Source.
- Effort: M
- Confidence: saw it once

### Filters on settings lists are not kept in the URL, and the pattern differs between pages
- Where: https://crm.profitpad.com/settings/properties
- Steps: 1. Type in "Search properties" (URL gains `?s=`). 2. Switch "Active" to "Archived (2)", or change the object from Contacts.
- Saw: URL stayed `/settings/properties?s=uxt`. A reload returns to Contacts and Active. On Imports and exports the object filter is in the URL (`?object=contacts`), and on Navigation menus the tab is (`?tab=groups`).
- Expected: Object, status, type and source in the URL so "Deals, archived properties" can be shared or bookmarked.
- Metric: 5 Consistency
- Severity: minor
- Fix: Put all four in the query string, the object first (`/settings/properties?object=deals`).
- Effort: S
- Confidence: saw it myself twice

### Create and edit use three different patterns and four different verbs
- Where: Settings > Objects, Properties, Option lists, Association labels, Knowledge base
- Steps: 1. Click the primary button on each page.
- Saw: Objects and Properties open a centred modal ("Create object", "Create property", button "Create"). Option lists, Association labels and Knowledge base open an inline card at the top of the page while the header button vanishes ("New option list" then "Create list"; "New label" then "Create label"; "New article" then "Add article"). Editing a list or article from a row at the bottom opens the form at the top, away from the row. The menu item "Rename" opens a form titled "Edit UXT-08 Test list" with a Description field. Titles: "Edit UXT-08 Test list" versus `Edit "UXT-08 Test article"`. Toasts: "UXT-08 Text prop created" versus "Article added". Navigation menus confirms with inline text "Menu saved." instead of a toast, and its unsaved bar has no Discard while Currencies has one.
- Expected: One create pattern, one verb ("Create"), one title style, one confirmation style.
- Metric: 5 Consistency
- Severity: minor
- Fix: Use the modal (or the create side panel) for all five, "Create …" on both buttons, toasts that name the item, and one shared unsaved bar with Discard and Save.
- Effort: M
- Confidence: saw it myself twice

### One thing, several names
- Where: across the settings area
- Steps: 1. Read the pages listed below.
- Saw: "Built in" (Objects, Properties) versus "Built-in" (Association labels). "Admin" and "Admins" (Account) versus "Super Admins" (property Access tab, Menu groups). "Pinned by hand" versus "Typed by hand" for the same CAD rate (Currencies). "Past imports" (import dialog) versus "Import history" (success screen) versus "Imports and exports" (the page). "Option lists", "Shared choices", "Choices", and in the form "internal_value". "Default (everyone not in a group)" (menu chooser) versus "Everyone else (default menu)" (Menu groups). "Colours" and "recolouring" in British spelling (I did not check whether the Theme page uses "colors"; unverified). Dates: "11/22/2026, 7:12:15 PM" on Imports and Security log versus "Dec 1, 2026, 7:14 PM" on Currencies, Calculations and Knowledge base. The Option lists intro says "any linked dropdown" and the row menu says "Link a dropdown" (this is a dropdown to list tie, not a record association, but it sits close to house rule 7).
- Expected: One term and one date format each.
- Metric: 3 Plain language
- Severity: minor
- Fix: Pick: "Built in", "Super Admin" or "Admin", "Set by hand", "Import history", "Default menu", one spelling, and the short month date format everywhere. Consider "Share with a dropdown" in place of "Link a dropdown".
- Effort: S
- Confidence: saw it myself twice

### Calculations page speaks in queue internals
- Where: https://crm.profitpad.com/settings/calculations
- Steps: 1. Open the page and read "Waiting".
- Saw: "Changed records and records one association away", "Records two or three associations away, and the nightly run", "Changes not yet followed through associations", "Every 30 seconds, the records two and three associations away from each change are queued." Under "Next run" the help text is "In your own time." (it means time zone).
- Expected: A plain status ("All calculations are up to date" or "312 records waiting, about 2 minutes"), with the detail under "Details".
- Metric: 3 Plain language
- Severity: minor
- Fix: Lead with one status line and a "Recalculate now" action; fold the three counters; change "In your own time." to "Shown in your time zone."
- Effort: S
- Confidence: saw it once

### A dialog with typed content ignores Escape and backdrop clicks without saying why
- Where: https://crm.profitpad.com/settings/objects, "Create object"
- Steps: 1. Click "Create object". 2. Type a singular label. 3. Press Escape, then click the dimmed backdrop.
- Saw: Nothing happened either time. An untouched dialog closes on Escape. "Cancel" closed the typed one at once with no question.
- Expected: Consistent handling: either Escape asks "Discard this object?" or closes; silence reads as a frozen dialog.
- Metric: 6 Feedback
- Severity: polish
- Fix: On Escape or backdrop click with typed content, show the confirm modal ("Discard changes?"), and have Cancel do the same.
- Effort: S
- Confidence: saw it once

### Archiving a property is instant, with no Undo in the toast
- Where: https://crm.profitpad.com/settings/properties
- Steps: 1. Row menu > Archive.
- Saw: The row vanished and a toast said "UXT-08 Text prop archived". The empty state then read "No matching properties. Try a different search or filter." To get it back: Active > Archived > row menu > Unarchive (4 clicks).
- Expected: "Undo" in the toast, and an empty state that says "2 archived properties match" with a link.
- Metric: 7 Forgiveness
- Severity: polish
- Fix: Add Undo to the toast; mention archived matches in the empty state.
- Effort: S
- Confidence: saw it myself twice

### Small copy and layout touches
- Where: several pages
- Steps: 1. Look at each item below.
- Saw: (a) Deleting an empty option list: "Its 0 dropdowns keep the choices they have now, but stop sharing them." (b) Knowledge base byline: "Updated Nov 22, 2026, 6:09 PM by Chris Becher by AI (MCP)". (c) Knowledge base intro: "the agent of someone who may edit it can add to it and keep it current when you tell it something new." (d) Every settings page title sits directly on its description with no gap, and the browser tab always reads "Settings · ProfitPad CRM". (e) A newly created property, option list or article is not scrolled to or highlighted; the new article lands at the bottom of the list. (f) The property edit dialog shows a Save button on the read-only "Usage" tab, and the disabled "Internal name" and "Type" boxes look the same as editable ones. (g) "Look up rates now" turns grey when the form has unsaved changes, with no reason shown. (h) Number fields in the property form show native browser spinners. (i) In the type-to-confirm delete, Enter does not submit once the name matches. (j) The navigation menu chooser is one flat list of "My menu", "Default", users and groups with no headings, and "Menu groups" is the first tab while "Desktop sidebar" is the one selected. (k) Move and remove controls on menu rows appear only on hover. (l) No skip-to-content link: 25 Tab presses to reach the settings menu.
- Expected: Each of these tidied.
- Metric: 9 Craft
- Severity: polish
- Fix: (a) "No dropdowns use this list." (b) "by Chris Becher, through an AI agent". (c) "AI agents can also add to it when someone with edit access asks them to." (d) 6 to 8px gap; set the tab title to the page name. (e) Scroll to and flash the new row. (f) Hide Save on Usage; style locked fields as plain text with a lock icon. (g) Tooltip "Save or discard your changes first". (h) Hide spinners. (i) Allow Enter. (j) Group headings in the chooser; put the selected tab first. (k) Show the drag handle's controls on focus as well, or always at low contrast. (l) Add a skip link.
- Effort: S
- Confidence: saw it once

## 4. Already great

- The import wizard. Paste or drop a file, auto-mapped columns with sample values, a searchable property picker that greys out properties already used, a "Fix it / Leave empty / Skip the row" step with the bad value prefilled and focused, a dry-run screen ("Nothing has been saved yet."), live progress ("Imported 0 of 5 rows…") and a summary with a link to history. Do not simplify this away.
- Permanent delete of a property: "Type uxt_08_text_prop to confirm", red button disabled until it matches, clear statement that every value on all records goes. Archive first, delete second is the right two-step.
- The sticky unsaved bar on Currencies and Navigation menus ("You have unsaved changes."), and Save greyed out on every pristine form I opened (house rule 5 holds).
- Disabled primary buttons that say why: "Needs a singular name, a plural name and an internal name.", "Needs a label and an internal name.", "Needs a title."
- Internal names fill in from the label as you type, and the note that they cannot be changed later is right at the field.
- Property "Usage" tab: "UXT-08 Text prop is used in 0 places", fill rate "0% 0 out of 109", and a "Review Contacts" link.
- Property "Access" tab: four plain choices with one-line consequences.
- Search on Objects, Properties and Knowledge base goes to `?s=` and survives Back.
- Navigation menus opens on "My menu (just me)" so the default menu is not edited by accident, and the sidebar updates the moment a menu is saved.
- Currencies status row: "Updated Dec 1, 2026, 7:14 PM · next Dec 2, 2026, 7:00 PM", the "Pinned by hand" badge and the rate history table.
- Knowledge base "More topics to cover" chips and per-article History.
- Every dropdown I opened was the app's own menu control (0 native `select` elements), every confirmation was the app's own modal, and loading showed a spinner.
- Speed: in-app page changes settle in a few tens of milliseconds.
- Contrast passes everywhere measured, and focus rings are clearly visible.

## 5. Big ideas

1. A data model home. Merge Objects, Properties, Option lists and Association labels into one "Data model" area: pick an object on the left, then tabs for Details, Properties, Associations and Lists. Today an admin hops between four menu items and re-picks the object each time.
2. Protect work in progress everywhere. One shared unsaved-changes guard (navigation, Escape, backdrop, tab close), one unsaved bar with Discard and Save, and Undo on every archive and delete toast.
3. Make settings searchable. Index all 32 settings pages and their key controls in the search palette, add a filter box to the settings menu, give each page its own tab title, and let the groups collapse.
4. An import centre. "Imports and exports" becomes the place to start, watch and undo imports and exports: an Import button with an object picker, a link from each run to its records, undo for recent runs, saved column mappings, and a downloadable sample file per object.
5. A plain-language pass with progressive disclosure. Lead every form with the two or three fields most people need, fold the expert options, rewrite labels with the real object names, and route every server error through friendly copy.

## 6. Not covered

- File upload in the import flow: the file picker cannot be driven from my tools, so I used "Or paste rows" instead. Drop zone, .xls and .xlsx parsing, and large files were not tested.
- Re-importing the same rows to see the "contacts updated" path, and the "Skip the row" choice.
- Creating a custom object (I filled the dialog and cancelled, since I could not confirm from the screen that an object can be deleted afterwards).
- Creating an association label (form judged, then cancelled). Linking a dropdown to an option list.
- Property types other than Text, Dropdown and Number (the Number one was not saved, see below). Date, File, Calculation, Email addresses and Phone numbers forms were not opened.
- The Number property: my browser viewport was reset by the tool mid-step and the page switched to the phone layout, so that create was abandoned. Two later steps were also repeated for the same reason. Nothing was saved by accident.
- Navigation menus: "Copy from", "Add", "Reset to default menu", "New group", the Mobile hotbar and More menu tabs, and the default menu (looked at only, as instructed).
- Settings > Theme, Automations and everything under People and access, Integrations and Security (other testers' areas).
- Dark mode, phone and tablet widths (other testers' areas).
- Whether a toast appears after bulk deleting contacts or creating an option list: my screenshot came two seconds later and showed none; unverified.

## 7. Cleanup

- Properties on contacts "UXT-08 Text prop" and "UXT-08 Drop prop" (saved at first as "UXT-08 Drop propAlpha"): archived, then deleted permanently. Verified: search "uxt" shows 0 active and "Archived (0)".
- Option list "UXT-08 Test list": deleted (toast "UXT-08 Test list deleted").
- Knowledge article "UXT-08 Test article": deleted (toast "Article deleted").
- Five imported contacts (UXT-08 Ana Importone, Ben Importtwo, Cy Importthree, Dee Importfour, Eli Importfive, all `@example.test`): deleted with bulk delete; they now sit in the recycle bin, not purged. Search "UXT-08" on Contacts shows 0 records.
- Import history row "12/2/2026, 1:48:56 AM, Contacts, Pasted rows or API, 5 new": remains; history cannot be removed.
- Personal navigation menu: moved Tasks above Deals, saved, then moved it back and saved. Order is as I found it. The default menu was not touched.
- Currencies "How often": changed on screen only, never saved; still "Every day".
- No object, association label or menu group was created. No email was sent. Browser tab closed and viewport reset.
