# VERIFY-3

Verifier 3, 2026-12-02. Live site https://crm.profitpad.com, seed data. Nothing was created or saved (every form opened was cancelled), so there is nothing tagged VER-3 to delete. The first tab was lost partway through item 12; item 12 was finished in a new tab.

## Phone, 375 by 812

### 1. Contact record: no tel: or mailto: links, Call only logs
**Verdict: CONFIRMED**
What I did: opened contact Christopher Becher (/objects/contacts/000000000c), ran `document.querySelectorAll('a[href^="tel:"]')` and `a[href^="mailto:"]`, then tapped the "Call" quick action.
What I saw: 0 tel: links and 0 mailto: links, although the page shows "czbecher@gmail.com" and "+1 613-222-0328" as plain text. "Call" (accessible name "Log call") switches to the Calls tab (?tab=calls) and opens a form with "Call notes... (# for a snippet)", Type, Direction, Status, "Started at", "Duration (seconds)", "Cancel" and "Log call". There is no dial option and still no tel: link anywhere on the page.

### 2. Contact record: touch targets under 44px
**Verdict: CONFIRMED**
What I did: counted visible interactive elements (links, buttons, inputs, tabs, focusable items) and measured them.
What I saw: 74 of 79 are smaller than 44px in at least one dimension. The five smallest are all 22x22: "History of Name", "Copy Name", "Edit First name", "History of First name", "Copy First name" (every Edit, History and Copy icon on the Properties card is 22x22). Inline edit of Email shows "Cancel" at 58x27 and "Save" at 46x27. The Log call form's "Cancel" is 58x27 and "Log call" is 63x27. Record tabs are 41px tall.

### 3. Menu drawer: "More" is a long list below the fold, with duplicates
**Verdict: CONFIRMED (with detail)**
What I did: tapped Menu in the bottom bar, then expanded "More", and read the drawer's items.
What I saw: on open, "More" is the last item, at y 608 to 644 in a drawer scroll area 611px tall, so it sits right at the bottom edge. Expanding it adds 39 links below the fold (the scroll area grows to 2256px tall). They are grouped under headings "CRM", "Activities", "Marketing", "Data", "Custom views", so the list is not strictly flat, but it is long and scrolls a long way. 11 entries appear both in the pinned section above and again inside More: Contacts, Companies, Deals, Tasks, Contacts with metrics, Closed won by week, Users, Landing pages, Email campaigns, Email templates, Automations.

### 4. Log a call: date picker cannot be closed and covers the form
**Verdict: CHANGED**
What I did: opened Log call, tapped the calendar icon in "Started at", then tried Escape, a tap on the form footer outside the picker, a tap on the record header, picking a day, and tapping the calendar icon again.
What I saw: the picker ("December 2026", a month grid, "12 : 00", "Clear") opens above the field and covers Type, Direction and Status. Escape closes it. Tapping outside (form footer, record header) does not close it. Picking a day fills the field ("Dec 16, 2026, 12:00 PM") but the picker stays open. Tapping the calendar icon again does not close it. So on a phone, with no Escape key, there is no tap that closes it. Only Escape works.

### 5. Email and phone input types
**Verdict: CHANGED**
What I did: read the attributes of the inputs in the Create contact panel and in the record page's inline edit.
What I saw: Create panel: Email is `type="text" inputmode="email"` (placeholder "name@example.com"), Phone is `type="tel"`, no inputmode (placeholder "888-234-5678 ext9"). Record page inline edit: Email is `type="text" inputmode="email" autocomplete="off"`, Phone is `type="tel" autocomplete="off"`. So email is type text but it does have inputmode email, and phone does have type tel. Both parts of the claim are wrong.

### 6. Quote record on phone: opens on Preview; Amount column cut off
**Verdict: Preview first: CONFIRMED. Amount cut off: COULD NOT REPRODUCE**
What I did: opened seed quotes Q-FC98-000 (/objects/quotes/0000000011) and Q-FC98-003 (/objects/quotes/0000000014).
What I saw: the tabs are "Preview", "Properties", "Associations 3", "Activity", and Preview is first and selected. In the preview iframe (313px wide) the document is 311px wide with no horizontal scroll (scrollWidth 311). The line items table ends at x 273. Amounts "$4,692.66", "$1,650.32" and "$5,162.99" are fully visible, right-aligned at x 273.

## Tablet, 768 by 1024

### 7. Table page title shrinks to "C…"
**Verdict: CONFIRMED**
What I did: loaded /objects/contacts and measured the h1.
What I saw: the h1 "Contacts" shows as "C…", 42px wide (it needs 93px), with `text-overflow: ellipsis`. It sits next to "109 records", "Scan card", "Import", "Export" and "Create contact".

### 8. Settings > Properties: three columns, narrow content, Type and Source hidden
**Verdict: CONFIRMED (columns scroll, they are not removed)**
What I did: loaded /settings/properties and measured the layout.
What I saw: icon rail 64px, settings menu 232px, content section 392px. The intro text wraps to about 3 words per line. The table is 792px wide inside a 390px wrapper with `overflow-x: auto`. Visible headers are "Label" (337 to 559) and "Internal name" (559 to 785). "Type" (785 to 998) and "Source" (998 to 1077) are off screen to the right and only reachable by scrolling the table sideways. The page itself does not scroll sideways (document width 768).

## Desktop, 1440 by 900

### 9. Automation: Versions rows do nothing; settings are read-only JSON
**Verdict: CONFIRMED**
What I did: opened "Example: proposal task for qualified deals" (/objects/automations/0000000001), opened the "Versions" tab, clicked a row, then opened the "Settings" tab. I clicked nothing named Test, Run, Enroll, Turn on, Turn off or Publish.
What I saw: Versions is a table with columns Version, Kind, By, When, Runs and rows "4 published Chris Becher 11/30/2026, 10:36:43 AM 2" and "1 draft Unknown 11/30/2026, 5:46:12 AM 2". The rows have no buttons or links and an `auto` cursor. Clicking a row changed nothing: same URL, no dialog, no DOM change. The Settings tab shows a line-numbered JSON block (triggers, enrollment, callable) with only a Copy button and Draft/Published toggles, and no Edit. In the left properties panel, "Draft settings" and "Published settings" ("Triggers, enrollment, scopes and history settings (JSON).") have only History and Copy, no Edit (by contrast Name, Description, Key and Folder do have Edit). The "How it works" tab does show the trigger as a plain-language diagram ("When a record in deals is updated (stage) and matches filters").

### 10. /view/#reporting load
**Verdict: CHANGED (half-drawn with no spinner is true, "several seconds" is not)**
What I did: loaded it once from another page, then reloaded with location.reload() twice (two same-URL navigations did not really reload and were ignored). I took screenshots at about 1, 3 and 6 seconds. The timings are approximate because the tab was in the background.
What I saw: Load 1 at about 1s: header "Reporting", the four KPI tiles drawn ("109", "28", "$149,446.7…", "2…"), and the "Weekly…" and pipeline chart panels showing only their titles with empty bodies. No table, no spinner, no skeleton. At 3s: everything drawn (bar chart, horizontal bars, table). At 6s: unchanged. Reload 2 at 1s: KPIs and the table drawn, charts showing only axes and labels with no bars. Complete at 3s. Reload 3 at 1s: KPIs drawn, chart panels showing only axes, no table. Complete at 3s and 6s. No loading indicator was seen at any point. Content is in an iframe I cannot inspect, so the spinner check is visual only.

### 11. Contact record: record actions menu by keyboard
**Verdict: COULD NOT REPRODUCE**
What I did: on /objects/contacts/000000000c, focused the "Contacts" back link, pressed Tab, then Enter, then ArrowDown, then Escape.
What I saw: Tab moved focus to the button "Record actions" (a native `<button>`, tabIndex 0, 19th in the tab order, 2px solid focus outline, matches :focus-visible). Enter opened the menu: "Merge", "Clone", "Download personal data", "Erase this person", "Archive". ArrowDown did not move focus into the menu (focus stayed on "Record actions"), but Tab would reach the items. Escape closed the menu and left focus on "Record actions".

### 12. Search palette: arrow keys and name matching
**Verdict: CONFIRMED**
What I did: pressed Cmd+K, typed "Chris", pressed ArrowDown, then Enter, then Tab and Enter. Then I searched "Becher Christopher", "Christopher  Becher" (two spaces) and, as a control, "Christopher Becher".
What I saw: "Contacts 5" with Chris Test02, Christopher Becher, Chris Test03, Chris Fake01, Chris Test04. ArrowDown left focus in the input ("Search records") with no row highlighted. Enter did nothing: the palette stayed open, the value stayed "Chris", the URL did not change. Tab focused the button "Chris Test02", and Enter then opened /objects/contacts/0000000003. "Becher Christopher" gave "No matches.". "Christopher  Becher" gave "No matches.". The control "Christopher Becher" gave "Contacts 1 | Christopher Becher".

## Extra
- None.
