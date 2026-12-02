# VERIFY-2, verification of earlier findings

Verifier 2, 2026-12-02, https://crm.profitpad.com at 1440x900, seed data. Tag VER-2. Everything created was removed (see Cleanup).

## 1. Tables: sort and filter saved silently into the "All" tab

**Verdict: CONFIRMED** (sort removal: confirmed it cannot be removed; filter: can be removed)

What I did: on /objects/tickets ("All tickets" tab, "25 records", Created at sorted descending), clicked the Priority header (sort ascending), then Filters > Add filter > Priority "is any of" High. The URL became `?filters=...priority...high`, header "10 records". Waited 2 s, then loaded the bare URL /objects/tickets.

What I saw: the page came back as "All tickets", "10 records", Priority still sorted ascending, and the app rewrote the URL to add `?filters=...` again. No "unsaved changes", "reset" or "revert" text anywhere on the page (checked page text). The tab's ⋮ menu offers only "Save as new view" and "Rename".

Sort removal: clicking the header cycles ascending, descending, ascending (aria-sort never goes back to none). The column ⋮ menu offers only "Sort ascending", "Sort descending", "Remove column". No "clear sort". The only way back was to sort another column (I used Created at > Sort descending to restore the original look).

Filter removal: the × next to "Filters 1" clears it (URL went to `?filters=%5B%5D`, then bare).

State left: bare /objects/tickets reloads as "All tickets", "25 records", no filter, Created at descending (same as when I arrived).

## 2. Tables: no "select all N matching records"

**Verdict: COULD NOT REPRODUCE**

What I did: /objects/contacts shows "109 records", 100 rows loaded. Clicked the header checkbox.

What I saw: a bar reading "100 selected", "Select all 109", "Edit all", "Add to list", "Delete all", "Clear selection". So a select-all-matching option does exist. Cleared the selection.

## 3. Lists: new dynamic list stuck on "Working out its members…"

**Verdict: CONFIRMED** (with a nuance)

What I did: Lists > Create list, name "VER-2 Dynamic test", object Contacts, type Dynamic, Create. On the list page added one filter, Lifecycle stage is any of Customer, and clicked "Save filters". Watched for about 25 s.

What I saw: right after creation the header read "0 contacts" and "Working out its members…" (before any filter). After saving the filter, the Members tab table filled in at once ("13 contacts", 13 rows), but the header kept saying "0 contacts" and "Working out its members…" for the whole 25 s. After a manual reload the header read "13 contacts" and "Refreshed just now". So the header contradicts the table until reload.

Deleted the list afterwards (Settings tab > Delete list > confirm; dialog says it goes to the recycle bin).

## 4. Settings: unsaved changes thrown away on navigation

**Verdict: CONFIRMED**

What I did: Settings > Currencies, changed "How often" from "Every day" to "Every 2 days" (did not save), then clicked "Properties" in the settings menu.

What I saw: on Currencies a sticky bar appeared at the bottom of the viewport: "You have unsaved changes." with "Discard" and "Save" (position: sticky, Save enabled). Clicking Properties navigated immediately, no prompt or warning. Returning to Currencies showed "Every day" again and no bar, so the change was silently discarded.

Which pages have a bar: Currencies has the sticky "You have unsaved changes." bar. Settings > Theme does not: it has "Reset to defaults" and "Save theme" buttons at the bottom of the form (Save theme at about y=1501 px, below the fold at 900 px, not sticky, disabled until changed). I did not change Theme values. On neither page does leaving ask first.

## 5. Create property: raw server messages

**Verdict: CONFIRMED** (both messages)

What I did: Settings > Properties (Contacts) > Create property, label "VER-2 text" (internal name auto-filled "ver_2_text"), type Text, Create. Toast "VER-2 text created". Then opened Create property again with label "VER-2 text" and clicked Create.

What I saw: red box in the dialog: `a property with api_name "ver_2_text" already exists on pc_0010`. No inline hint before submit.

Then changed the label to "VER-2 num", type Number, Minimum 10, Maximum 1, Create. Message: `min cannot be greater than max`. Also noticed: after changing label and type, the old api_name error stayed on screen until the next submit. The number property was not created.

Cleanup: archived "VER-2 text" (row ⋮ > Archive, no confirmation), then filtered to "Archived (1)" > ⋮ > "Delete permanently", typed `ver_2_text` to confirm. Property list no longer contains VER-2.

## 6. Option lists: choices cannot be added on this page

**Verdict: CONFIRMED**

What I did: Settings > Option lists > "New option list" (opened, read, cancelled).

What I saw: the form has only "Name", "Description (optional)", "First dropdown: object" ("Pick an object"), "Dropdown" ("Pick an object first"), "Add another dropdown", and the note "The first dropdown's choices start the list." No field to type choices. The page intro says choices are added, renamed, reordered etc. "on any linked dropdown (under Properties)". So choices come from an existing dropdown property and are edited in Settings > Properties, never on this page.

## 7. Association labels and Users tables at 1440

**Verdict: CONFIRMED** (both)

Association labels (measured): viewport 1440, table width 1093 px inside a wrapper with clientWidth 1062 px (overflow-x: auto). Wrapper right edge at 1400 px, last (actions) column ends at 1430 px, so the actions column is about 30 px past the visible edge and only reachable by sideways scroll. Columns: Objects, Label, Limits, Associations, (actions). The document itself does not scroll sideways (scrollWidth 1440).

Users (measured): table width 1395 px in a 1062 px wrapper (overflow-x: auto, scrollWidth 1395). Columns: Name, Email, Status, Connected, Roles, (actions). The Name header is position: static (not sticky); after scrolling the wrapper 200 px, the Name column's left edge moved to 137 px, left of the wrapper's 336 px edge, so it scrolls out of view. The Roles column is visibly cut at the right edge on first load.

## 8. Postmark Email: webhook URL with password in plain text

**Verdict: CONFIRMED**

What I saw on /settings/email (menu item "Postmark Email"), under "Events webhook": a URL of the shape `https://postmark:****MASKED****@crm.profitpad.com/v1/postmark/webhook`, where the masked part is a 32 character password shown in clear text on the page (not in an input, not hidden behind a reveal control). Text just above it says "It includes a password, so treat it as a secret." and there is a "New password" control nearby. I did not click anything on this page.

## 9. Security: "No backups" is a quiet grey line

**Verdict: CONFIRMED**

Text: "**No backups reported.** The server admin sets them up with PCRM_BACKUP_TARGET in the install settings (.env). Until then nothing is backed up here."

Styling: grey text rgb(154, 164, 180), 13 px; only "No backups reported." is bold. No background, no border, no icon, no warning or danger color. Position: in the "Backups" section, the seventh of eight sections (Strict mode, Outside services, Allowed domains, Apps and tracking, Sign-in, Reporting login, Backups, Record views), at about y=2409 px on a page that starts with a 900 px viewport, so far below the fold. Section heading "Backups" with grey description "Nightly encrypted backups of the database and stored files, to the bucket the server admin set up."

## 10. Users: Create user dialog says nothing about an invite email

**Verdict: CONFIRMED**

What I did: Settings > Users > "Add a user" (the button is labelled "Add a user", the dialog title is "Create user"). Looked, then Cancel. Never submitted.

Full dialog text: "Create user / First name * / Last name * / Email * / No label / Add email / Phone / No label / Add phone / Role * / Pick a role / Needs a first name, a last name, an email and a role. / Cancel / Create". Nothing about an invite or email being sent. (The Users page intro, outside the dialog, says "People sign in with Google or Microsoft when their email matches a user here whose Status is not Deactivated.")

## 11. Imports and exports; Security log

**Imports: CONFIRMED.** /settings/imports reads "Every import and export, newest first. Click an import to see the rows it skipped." then an "Imports" table filter, "All objects" filter and a table of past imports (two rows, "Pasted rows or API"). No button to start an import anywhere on the page.

**Security log: CHANGED (partly).** Details are raw JSON: CONFIRMED, for example a "Signed in" row's Details cell is `{"email":"...","provider":"google"}`, and "Role given" shows `role 2 {"default":tru...`. Page far wider than the viewport: not as described. Measured: document scrollWidth 1440 (equals the viewport), main 1376 px; the table itself (div.access-table) is 2359 px wide inside its own scroll container, so the page does not scroll sideways but the table needs about 1000 px of sideways scrolling and Details is cut off at the right edge on load.

## 12. Unknown addresses

**Verdict: CONFIRMED** (both)

/objects/contacts/zzzz999999: page title "Contact · ProfitPad CRM", the content area shows only one line in a small red-tinted box at the top, "contacts record zzzz999999 not found", and nothing else (no links or buttons in the content area, no way back other than the nav rail).

/nonexistent-page: silently redirected to https://crm.profitpad.com/ (Home, "Welcome back, Chris"), no not-found message.

## Extra

- Lists table: the "test" list's "Member columns" cell shows raw JSON `[{"type":"property","property":"owner"},{"ty...`.
- List page > Settings tab shows "Filters" as raw JSON `{"match":"all","groups":[{"conditions":[...]}]}`.
- Create property: a server error stays visible after the fields that caused it are changed (seen with the api_name error after switching label and type).
- Archiving a property from the row menu happens at once with no confirmation (permanent delete does ask).
- /settings/account rendered an empty content area (only the settings menu) on two loads, about 3 s each.

## Cleanup

- List "VER-2 Dynamic test": deleted (to recycle bin, per the app's dialog). Lists page no longer shows VER-2.
- Property "VER-2 text": archived then permanently deleted. "VER-2 num" was never created.
- /objects/tickets: filter removed; sort set back to Created at descending; bare URL reloads as "All tickets", 25 records.
- Currencies change was never saved (discarded by navigation). Create user dialog cancelled. Nothing changed on Postmark Email, Security, Users or Theme.
