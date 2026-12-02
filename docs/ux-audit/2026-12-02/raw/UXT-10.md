# UXT-10 Communicator

Tester: UXT-10. Target: https://crm.profitpad.com. Viewport: 1440 by 900 (desktop), light theme. Date: 2026-12-02.

Covered: email composer on a contact I created (template, snippet, Send later, From aliases, Cc, Reply-to, Attach, signature, discard), Settings > Snippets, Email templates (table, record page, editor), Email signature (Settings > Account), Mentions inbox, global search palette, Files table, file record page with PDF and image preview, note with a self-mention and a comment with a self-mention.

Nothing was sent or scheduled. I never pressed Send or Schedule.

## 1. Scores

| Page or flow | 2 Findability | 6 Feedback | 8 Speed for regulars | 9 Craft | 10 Delight | Reason |
|---|---|---|---|---|---|---|
| Email composer (inline on the record) | 4 | 4 | 4 | 4 | 4 | One click from the record, opens in place, tidy layout, good discard guard. Loses points for raw merge code after picking a template and no recipient suggestions in Cc |
| Templates inside the composer | 3 | 2 | 3 | 2 | 2 | Template drops `{{ contact.first_name \| default: "there" }}` into a one-to-one email with no preview of the real values |
| Snippets (typing `#`) | 4 | 4 | 5 | 4 | 5 | Type `#`, Enter, done, and merge fields fill in at once. The best moment in my area |
| Send later | 4 | 3 | 3 | 3 | 3 | Clear switch between Send and Schedule, but no presets, no time zone, Escape does not close the calendar |
| Settings > Snippets | 4 | 4 | 3 | 3 | 3 | Good toast and delete wording. Edit and Delete sit off screen to the right, intro text is dense, browser bubble for validation |
| Email signature | 2 | 3 | 2 | 2 | 2 | Not in the settings menu, at the very bottom of Account, and HTML only |
| Email templates (table, record, editor) | 4 | 3 | 2 | 2 | 2 | Easy to find in the menu. Editing is raw HTML on one unwrapped line, with an "MCP connection" banner as the suggested way to edit |
| Mentions inbox | 4 | 2 | 3 | 3 | 2 | Easy to find. My self-mentions never showed, so the feature looked dead after I used it |
| Search palette | 4 | 3 | 2 | 3 | 2 | Fast (about 0.1 to 0.4 s). Bare result rows, Enter does nothing, "No matches." on two spaces or reversed names |
| Notes and comments on a record | 4 | 4 | 4 | 4 | 4 | Quick, mention pill reads well, comment count badge on the note. The note's own record page is rough |
| Files table | 2 | 3 | 3 | 2 | 2 | Three levels deep under More > Data. Default columns are "MIME type", "Size (bytes)", "Storage key", "Checksum" |
| File page and viewer | 4 | 4 | 3 | 4 | 4 | PDF preview with zoom and fit to width is good. Call, Email, Note and Task buttons on a file are odd |

## 2. Measurements

Clicks taken versus shortest path:

| Task | Clicks taken | Shortest possible | Note |
|---|---|---|---|
| Open the email composer from a contact | 1 | 1 | "Email" quick action |
| Apply a template | 2 | 2 | Template menu, pick one |
| Insert a snippet | 0 clicks, `#` plus Enter | same | Keyboard only |
| Switch to scheduled send | 1 | 1 | "Send later" |
| Find my email signature | 2 clicks plus a long scroll, after first looking for a "Signature" item in the settings menu (there is none) | 2 | One wrong guess |
| Find Files | 3 (More, hover Data, Files) | 3 | Not reachable from the palette |
| Find Email templates | 1 | 1 | In the main menu |
| Edit or delete a snippet | 1 after a sideways scroll of the table | 1 | Buttons start off screen |
| Open the Mentions inbox | 1 | 1 | |

Timing:

- First load of a contact record page (`/objects/contacts/00000f6372?tab=notes`), `performance.getEntriesByType('navigation')[0]`: responseStart 21 ms, domContentLoadedEventEnd 38 ms, loadEventEnd 39 ms. Record content was on screen inside my 2 second wait; I did not time it more finely.
- Search palette, time from input to settled results, polled every 100 ms over 28 queries: between about 100 ms and 410 ms.

Console and network:

- Console errors: 84 over the session, all the same text: "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set." They were marked as coming from earlier page loads. Which pages raise them is inferred, not proven: I had been on pages with HTML previews (composer signature, Email signature, email template preview).
- Failed network requests: none (no 4xx or 5xx) in the last 200 buffered requests, covering Settings, Snippets, Email templates, Files and two file pages. About 205 earlier requests were dropped from the buffer unread.

Overflow at 1440 px:

- Page level: none found (`document.documentElement.scrollWidth > clientWidth` was false on Settings > Snippets).
- Settings > Snippets table: its scroll container is 1062 px wide, content 1252 px. The Edit and Delete buttons start at x = 1477 and x = 1521, past the 1440 px viewport.

Contrast on the contact record page (white background):

| Text | Color | Size | Ratio |
|---|---|---|---|
| Record title "UXT-10 Comma Tester" | rgb(11, 18, 32) | 20px | 18.72 |
| Section header "Today", "Any time" | rgb(11, 18, 32) | 13px | 18.72 |
| Muted: email under the title, property labels, "--", "No companies yet.", "1:45 AM" | rgb(71, 84, 103) | 12 to 14px | 7.69 |

All pass WCAG 4.5. Placeholder and button text were not measured.

House rules seen in my area:

- Rule 1 (switches): pass. "Signature", "Track opens and clicks", "Shared with everyone", "Unread only" and "Contains PHI" are all switches.
- Rule 2 (dropdowns): pass. From, Template, "Any time" and "Log automatically" are the app's own menus.
- Rule 3 (own modals): pass for confirmations ("Discard this email?", "Discard this note?", "Move this record to the recycle bin?", "Delete "UXT-10 Follow up"?"). One browser-native validation bubble, see findings.
- Rule 5 (Save greyed until changed): pass on Edit snippet and on the Email signature editor. "Add snippet" is greyed until the form is complete, with the hint "Needs a name, a shortcut and the text."
- Rule 7 (associations): pass. The note shows "1 association".

## 3. Findings

### Picking a template fills a one-to-one email with raw merge code
- Where: https://crm.profitpad.com/objects/contacts/00000f6372?tab=emails (any contact, Emails tab)
- Steps: 1. Open a contact. 2. Click "Email". 3. Click "Template". 4. Pick "Welcome".
- Saw: Subject became `Welcome aboard, {{ contact.first_name | default: "friend" }}`. Body became `Hi {{ contact.first_name | default: "there" }},` ... `Talk soon,` `{{ owner.first_name | default: "The team" }}`, followed by my signature "Cheers, Chris", so the email signs off twice. There is no preview of what the contact will receive. A snippet inserted into the same email one line lower was filled in at once: "Hi UXT-10 Comma," and "My name is Becher. Chris Becher."
- Expected: When I write to one known contact, the template fills in that contact's values straight away, the same way snippets do, or shows filled values as chips with a "Preview as recipient" option. I should never have to trust that curly-brace code will turn out right.
- Metric: 6 Feedback (also 3 Plain language, 5 Consistency)
- Severity: major
- Fix: Resolve template merge fields against the current record when the template is applied in the one-to-one composer (as snippets already do). If they must stay live, draw them as labelled chips ("First name: UXT-10 Comma") and add a Preview button. Warn when a template ends with its own sign-off and the Signature switch is on.
- Effort: M
- Confidence: saw it once (the same raw code also shows on the template's own Preview tab)

### Two different merge-field languages: templates and snippets
- Where: https://crm.profitpad.com/settings/snippets and https://crm.profitpad.com/objects/email_templates/0000000008
- Steps: 1. Open Settings > Snippets and read the intro and the "Test snippet" row. 2. Open Email templates > Welcome.
- Saw: Snippets use `{{r.first_name|there}}` and `{{me.first_name}}`. Templates use `{{ contact.first_name | default: "there" }}` and `{{ owner.first_name | default: "The team" }}`. Both can end up in the same email.
- Expected: One way to write a merge field everywhere, picked from a menu, not memorised.
- Metric: 5 Consistency
- Severity: major
- Fix: Accept one syntax in both places (keep the other working as an alias if needed) and add an "Insert field" picker to the snippet form, the template editor and the composer so nobody types braces by hand.
- Effort: M
- Confidence: saw it myself twice

### Email templates and signatures can only be edited as raw HTML
- Where: https://crm.profitpad.com/objects/email_templates/0000000008 (Edit) and https://crm.profitpad.com/settings (Email signature > Edit)
- Steps: 1. Open Email templates > Welcome. 2. Click "Edit" above the preview. 3. Separately, open Settings > Account, scroll to "Email signature", click "Edit".
- Saw: Template: a dialog "Edit email body" with an "HTML" box holding the whole email on one unwrapped line starting `<table role="presentation" width="100%" cellpadding="0" cellspa...`, an "Add image" button, and a Preview cut off at the right edge ("we will set u"). Above it, a banner: "We recommend building and changing email templates by asking your AI through the CRM's MCP connection. What's that?". Signature: a dialog "Email signature" with the text "Write HTML or paste a signature's HTML. Scripts and forms are removed on save." and seven lines of `<p style="margin:0">` code.
- Expected: A rep can change a word in a template or their sign-off without reading HTML. A visual editor first, HTML as an advanced tab.
- Metric: 10 Delight (also 3 Plain language)
- Severity: major
- Fix: Reuse the composer's rich text editor (bold, lists, link, image) for signature and simple templates, with an "HTML" tab for advanced use. Wrap long lines in the HTML box. Let the preview pane scroll or scale to fit. Reword the banner without "MCP", for example "Tip: you can ask your connected AI assistant to write or change templates."
- Effort: L
- Confidence: saw it once each

### Edit and Delete for snippets are off screen at 1440 px
- Where: https://crm.profitpad.com/settings/snippets
- Steps: 1. Open Settings > Snippets at 1440 px wide. 2. Look for a way to edit or delete a snippet.
- Saw: Columns "Shortcut", "Name and text", "Added by", "Last used", "Updated", "Created" fill the width and "Created" is cut off ("Nov 23, 2026, 11:"). No actions are visible and rows are not clickable (cursor stays the default arrow). Only after scrolling the table sideways do "Edit" and "Delete" appear. Measured: container 1062 px, content 1252 px, Edit at x = 1477.
- Expected: Row actions are always visible, or the row opens the editor on click.
- Metric: 2 Findability
- Severity: major
- Fix: Pin the actions column to the right edge (sticky), drop "Created" or merge "Updated" and "Created" into one column, and make the row itself open Edit.
- Effort: S
- Confidence: saw it myself twice

### The palette says "No matches." for a doubled space or a reversed name
- Where: search palette (⌘K), any page
- Steps: 1. Press ⌘K. 2. Type `Joan Ritchie`: one result, "Joan Ritchie". 3. Type `joan  ritchie` (two spaces): "No matches." 4. Type `Ritchie Joan`: "No matches." 5. Type `issue bearing` (tickets are named "Issue with bearing"): "No matches."
- Saw: As above. The query seems to be matched as one exact run of characters. (Typos such as `jon ritchie` and `cyberdine` also gave "No matches."; that part was already reported.)
- Expected: Words matched one by one in any order, extra spaces ignored.
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Trim and collapse spaces, split the query into words and require each word to match somewhere in the record's searched fields.
- Effort: M
- Confidence: saw it once per query (three different queries showed the same pattern)

### Palette rows show only a name, so many results are unexplained or identical
- Where: search palette (⌘K)
- Steps: 1. Press ⌘K. 2. Type `be`. 3. Type `bech`.
- Saw: For `bech`: "Chris Test02", "Matthew Becher", "Rachel Skye", "Christopher Becher", "Chris Test03". Nothing on the row says why "Rachel Skye" or "Chris Test02" match. For `be`, Tickets lists "Issue with bearing" four times and Deals lists "Monarch Supply Bearing Mini deal" twice, with nothing to tell them apart. No part of any name is highlighted.
- Expected: A second line or right-hand detail (email, company, amount, stage, ticket number) and the matched text highlighted, including when the match is in a field other than the name.
- Metric: 8 Speed for regulars (also 4 Visual hierarchy)
- Severity: major
- Fix: Add one muted secondary field per object type, bold the matched characters, and when the match is in another field show it ("Email: cbecher+2@...").
- Effort: M
- Confidence: saw it myself twice

### Enter in the palette does nothing, and results are not real links
- Where: search palette (⌘K)
- Steps: 1. Press ⌘K. 2. Type `be`. 3. Press Enter. 4. Press Tab twice.
- Saw: Enter left the palette open on the same results and the URL unchanged. No row is highlighted by default. Tab moves to the filter chips first ("All", "Contacts 29", "Companies 5", "Deals 9", "Tickets 4", "Products 1"), so the first result is seven Tab presses away. The result rows contain no anchor elements (0 found inside the palette), so they cannot be opened in a new tab with ⌘-click. Also saw: arrow keys do nothing (already reported).
- Expected: First result highlighted, Enter opens it, ⌘-Enter or ⌘-click opens in a new tab.
- Metric: 8 Speed for regulars
- Severity: major
- Fix: Highlight the first row, wire Enter and the arrow keys, render rows as links.
- Effort: S
- Confidence: saw it once

### Files table leads with storage internals
- Where: https://crm.profitpad.com/objects/files
- Steps: 1. Click More. 2. Hover Data. 3. Click Files.
- Saw: Columns "Name", "MIME type", "Size (bytes)", "Storage key", "Checksum", "Upload status", then a created date. Example row: "pdf-sample.pdf | application/pdf | 13,264 | blobs/0e/000000000e | sha256:3df79d34abbca99308e79cb94461c1893582604d68329a41fd4bec1885e6adb4 | Ready". No thumbnails, no column for who uploaded it or which record it belongs to. Six files are all called "business-card-2026-11-20.jpg". The file page's own header shows the same size as "13 KB".
- Expected: A file list people recognise: thumbnail or type icon, name, type in words ("PDF", "Image"), size as "13 KB", attached to, uploaded by, date. Storage key and checksum hidden by default.
- Metric: 3 Plain language (also 9 Craft)
- Severity: major
- Fix: Change the default columns as above, format size in KB and MB everywhere, and move "Storage key" and "Checksum" to the System group.
- Effort: S
- Confidence: saw it once

### A note's own page shows raw mention code and a number for a title
- Where: https://crm.profitpad.com/objects/notes/0000000067 (reached with "Open" on a note)
- Steps: 1. On a contact, write a note that mentions someone with `@`. 2. Save. 3. Expand the note and click "Open".
- Saw: Page title "#0000000067". "Name: --". "Body: UXT-10 note for the communicator test. @[Chris Becher](0000000001)". "Owner: --" although I wrote it. Tabs include "Form submissions" and "Automations". On the contact's Notes tab the same mention is a tidy blue pill "@Chris Becher".
- Expected: The body rendered the same as in the activity stream, a title made from the first words of the note, and the author shown.
- Metric: 9 Craft (also 5 Consistency)
- Severity: minor
- Fix: Render the Body property with the same mention renderer, title the page with the first line of the note, fill Owner with the author, and hide tabs that make no sense for a note.
- Effort: S
- Confidence: saw it once

### The Notes table lists every row as "Note"
- Where: https://crm.profitpad.com/objects/notes
- Steps: 1. Open More > Activities > Notes (I landed here after archiving my note).
- Saw: Columns "Name", "Owner", "Created at". Every row in the Name column reads "Note". 50 records, none can be told apart without opening it.
- Expected: A preview of the note text and the record it is about.
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Default columns: first line of the body, associated record, author, created.
- Effort: S
- Confidence: saw it once

### Cc gives no contact suggestions
- Where: https://crm.profitpad.com/objects/contacts/00000f6372?tab=emails
- Steps: 1. Open the composer. 2. Click "Cc". 3. Type `May` (a contact "Maya Bennett" exists) and wait one second.
- Saw: Nothing appeared under the field. The To field holds the contact as a chip "UXT-10 Comma Tester", so chips exist, but I got no list to pick from.
- Expected: Typing a name offers matching contacts and users, as every mail client does.
- Metric: 8 Speed for regulars
- Severity: minor
- Fix: Add type-ahead on To, Cc and Bcc over contacts (name and email) and users.
- Effort: M
- Confidence: saw it once (I waited one second only; I did not test To or Bcc)

### Attach only opens the computer's file picker, with no way to pick a CRM file
- Where: email composer
- Steps: 1. Open the composer. 2. Look at "Attach".
- Saw: "Attach" is tied to a plain file input (multiple files allowed). I found no option to attach a file that is already in Files or on the record. I did not click it, because it opens the operating system dialog, which my tools cannot drive.
- Expected: "Attach" offers "From this computer" and "From CRM files", with files on the current record first.
- Metric: 2 Findability
- Severity: minor
- Fix: Turn Attach into a small menu with both sources.
- Effort: M
- Confidence: inferred (from the page structure, not from clicking)

### Send later: no presets, no time zone, and Escape does not close the calendar
- Where: email composer > "Send later"
- Steps: 1. Open the composer. 2. Click "Send later". 3. Click the "Send at" field. 4. Press Escape.
- Saw: A "Send at" row appears with "Dec 2, 2026, 2:00 AM" (it was 1:43 AM) and a link "Send now instead"; the main button changes from "Send" to "Schedule", which is clear and good. Clicking the field changes the text to "2026-12-02 02:00" and opens a calendar with hour and minute boxes. The field's hint is "YYYY-MM-DD HH:MM". Escape left the calendar open. No time zone is shown anywhere, and there are no quick choices.
- Expected: Quick choices ("In 1 hour", "Tomorrow 9:00 AM", "Monday 9:00 AM"), the time zone named, one date format, Escape closes the calendar only.
- Metric: 10 Delight (also 7 Forgiveness)
- Severity: minor
- Fix: Add three presets above the calendar, show "your time, GMT-x", keep the friendly format while editing, and close the calendar on Escape.
- Effort: M
- Confidence: saw it once

### Self-mentions never reach the Mentions inbox, and nothing says so
- Where: Mentions button in the side menu, any page
- Steps: 1. Write a note and a comment that each mention yourself. 2. Click "Mentions" in the side menu.
- Saw: The popover showed only "Mentions", "Mark all as read", a switch "Unread only" and "When someone tags you in a note or comment with @ and your name, it shows here." Both of my mentions were missing, with the switch off. Because of this I could not judge a filled inbox.
- Expected: Either self-mentions appear (handy as reminders), or the empty text says "Mentions from other people show here."
- Metric: 6 Feedback
- Severity: minor
- Fix: Reword the empty state, or include self-mentions marked as read.
- Effort: S
- Confidence: saw it once

### Three words for one action: "Mentions", "tag" and "@mentions"
- Where: Mentions popover, note composer, comment box, Settings > Account
- Steps: 1. Read the note composer placeholder. 2. Read the comment box placeholder. 3. Open Mentions. 4. Open Settings > Account > Notifications.
- Saw: "Write a note... (@ to tag someone, # for a snippet)", "Add a comment... type @ to tag someone", "When someone tags you in a note or comment with @ and your name, it shows here.", against the inbox title "Mentions" and "Someone @mentions you in a note or a comment."
- Expected: One word.
- Metric: 3 Plain language
- Severity: polish
- Fix: Use "mention" everywhere: "@ to mention someone", "When someone mentions you...".
- Effort: S
- Confidence: saw it myself twice

### Menu says "Archive", the dialog says "recycle bin"
- Where: Record actions menu on a contact and on a note
- Steps: 1. Open a record. 2. Click the three-dot "Record actions" button. 3. Click the red "Archive".
- Saw: Dialog "Move this record to the recycle bin?" with "You can restore it from the recycle bin later." and a red button "Move to recycle bin". The dialog does not name the record. The snippet delete dialog, by contrast, names it: "Delete "UXT-10 Follow up"?" with "Typing #uxt10 will no longer offer it to anyone."
- Expected: One term, and the record's name in the dialog.
- Metric: 3 Plain language (also 7 Forgiveness)
- Severity: minor
- Fix: Label the menu item "Move to recycle bin" and title the dialog "Move "UXT-10 Comma Tester" to the recycle bin?".
- Effort: S
- Confidence: saw it myself twice

### Breadcrumb reads backwards after archiving a record
- Where: https://crm.profitpad.com/objects/contacts and https://crm.profitpad.com/objects/notes, right after archiving a record
- Steps: 1. Open a record. 2. Record actions > Archive > "Move to recycle bin". 3. Look at the top-left of the table page you land on.
- Saw: After archiving the contact, the breadcrumb on the Contacts table read "UXT-10 Comma Tester > Contacts". After archiving the note, it read "#0000000067 > Notes". The first crumb is the record that no longer exists.
- Expected: No breadcrumb on a top-level table, or just "Contacts".
- Metric: 1 Orientation
- Severity: minor
- Fix: Clear the trail when the page it points to has been removed, and never show a record before its own table.
- Effort: S
- Confidence: saw it myself twice

### Unknown merge field in a snippet vanishes without a warning
- Where: https://crm.profitpad.com/settings/snippets and any note box
- Steps: 1. Create a snippet with the text `UXT-10 hello {{r.first_name|there}}, from {{me.first_name}}. Bad field: {{r.nonexistent_thing}}`. 2. On a contact, start a note, type `#uxt` and press Enter.
- Saw: The snippet saved with the toast "Snippet added" and no warning. Inserted text: "UXT-10 hello UXT-10 Comma, from Chris. Bad field: " (the unknown field became nothing).
- Expected: A warning on save ("{{r.nonexistent_thing}} is not a property"), or a visible marker when inserted.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Check merge fields against the schema on save and underline unknown ones; on insert, leave a highlighted placeholder instead of an empty gap.
- Effort: S
- Confidence: saw it once

### Snippet shortcut validation uses the browser's own bubble, and the auto-filled shortcut is easy to spoil
- Where: https://crm.profitpad.com/settings/snippets > "New snippet"
- Steps: 1. Click "New snippet". 2. Type the name `UXT-10 Follow up` (the shortcut fills itself with `uxt_10_follow_up`, a nice touch). 3. Click the Shortcut field and type `UXT 10!`. 4. Fill Text. 5. Click "Add snippet".
- Saw: The shortcut became `uxt_10_follow_upuxt 10!` (my text was added after the auto-filled one, and capitals were lowered). On submit, a browser tooltip with an orange icon: "Please match the requested format. Lowercase letters, digits, _ and -".
- Expected: The app's own inline message under the field, in its own style, and the auto-filled value selected when I click in so that typing replaces it.
- Metric: 5 Consistency (also 7 Forgiveness)
- Severity: minor
- Fix: Replace native validation with inline text ("Use lowercase letters, digits, _ and - only"), strip or convert bad characters as typed, and select the auto-filled text on focus.
- Effort: S
- Confidence: saw it once

### Email signature is hidden at the bottom of Account
- Where: https://crm.profitpad.com/settings
- Steps: 1. Click your photo (opens Settings). 2. Scan the settings menu for "Signature". 3. Scroll the Account page to the end.
- Saw: The menu has "Account", "Connected apps", "Calendars", "Snippets" under "Your account", and no signature item. "Email signature" is the last section of Account, below "Notifications" and "Email logging". The composer's "Signature" switch has no link to it. The signature preview box was empty for a moment before the signature appeared.
- Expected: A menu item "Email signature" under "Your account", and an "Edit signature" link beside the composer's Signature switch.
- Metric: 2 Findability
- Severity: minor
- Fix: Add the menu item (or anchor link) and the composer link.
- Effort: S
- Confidence: saw it once

### Snippets intro reads like developer documentation
- Where: https://crm.profitpad.com/settings/snippets
- Steps: 1. Open Settings > Snippets and read the paragraph under the title.
- Saw: "Saved text you can drop into any text box (notes, call notes, emails, long text properties and custom views that allow it) by typing # and the shortcut, then picking it from the menu. Merge fields fill in when the snippet goes in: {{r.first_name|there}} is the first name of the record you are on, or "there" when it has none, and {{me.first_name}} is yours. Any property's API name works after r. or me. . Snippets are shared with everyone unless you turn that off to keep one for yourself. The person who added a shared snippet, or an admin, can change it." One paragraph, seven lines, includes "API name".
- Expected: One sentence on what snippets are, with the merge-field help next to the Text box where it is needed.
- Metric: 3 Plain language (also 4 Visual hierarchy)
- Severity: minor
- Fix: Keep "Saved text you can drop into notes and emails by typing # and its shortcut." Move the rest into a short help line and an "Insert field" menu inside the form.
- Effort: S
- Confidence: saw it once

### Log call, Write email, Note and Task buttons on a file
- Where: https://crm.profitpad.com/objects/files/000000000e
- Steps: 1. Open any file from the Files table.
- Saw: The header card under "pdf-sample.pdf" has the four quick actions "Call", "Email", "Note", "Task", and tabs "Calls", "Emails", "Notes", "Tasks", "Form submissions", "Automations". The right column has a "Health information" card with a switch "Contains PHI" and the text "Opens for anyone who can see it in the CRM."
- Expected: Actions that fit a file: Download, Open, Rename, Replace, Copy link, Attach to a record. "PHI" spelled out.
- Metric: 5 Consistency used too literally (scored under 4 Visual hierarchy)
- Severity: minor
- Fix: Swap the quick actions on files for Download, Open and Copy link (they already sit above the preview), hide Calls and Form submissions tabs, and write "Contains protected health information (PHI)".
- Effort: M
- Confidence: saw it myself twice (PDF and image file)

### Small inconsistencies in the composers
- Where: contact record, Emails and Notes tabs
- Steps: 1. Open the email composer, then the note composer, then a comment box. 2. Mention yourself in the note box and in the comment box. 3. Look at the empty states of Emails and Notes.
- Saw: (a) In the note box the picked mention stays plain text "@Chris Becher"; in the comment box it becomes a blue pill at once. (b) The mention list shows only initials and a name ("CB Chris Becher"), with no email, in a workspace that also has a user shown as "Chris Personal". (c) "No notes yet" uses the same envelope icon as "No emails yet". (d) Expanding a note adds `&pc_0032=0000000067` to the URL, which means nothing to a person who shares the link. (e) The Template menu's first row is "Choose a template" with a tick, as if it were a template. (f) Once opened, the Cc and Reply-to rows have no way to hide them again. (g) Both the composer and its discard dialog have a "Cancel" button meaning opposite things ("stop writing" and "keep writing"). (h) The Record actions menu opens on top of the record's name.
- Expected: Same mention pill in both boxes, email shown in the mention list, a note icon for notes, a readable URL parameter such as `note=`, "No template" as the first row, and "Keep writing" in the discard dialog.
- Metric: 9 Craft
- Severity: polish
- Fix: As listed, one by one.
- Effort: S each
- Confidence: saw it once each

### Subject is hidden behind the Template button on a narrow screen
- Where: https://crm.profitpad.com/objects/contacts/00000f6372?tab=emails, phone layout (my tab's size was reset by the browser pane for one screenshot; exact width unknown)
- Steps: 1. Open the composer at phone width. 2. Pick the "Welcome" template.
- Saw: Subject showed "Welcome aboard, {{ contact.first_name" and then ran under the "Template" button on the same row.
- Expected: Template on its own row, or an icon-only button, at phone width.
- Metric: 12 Small screens
- Severity: polish
- Fix: Wrap the Template control under the subject below about 480 px.
- Effort: S
- Confidence: saw it once

## 4. Already great

- The composer opens inside the record, in the Emails tab, in one click, with the contact already in To as a chip, the signature already in place, and plain switches for "Signature" and "Track opens and clicks". It feels light.
- Snippets: type `#`, see a small list with shortcut, name and a preview line, press Enter, and the text lands with the names already filled in. Works the same in notes. This is the most pleasant thing I used.
- The snippet form fills the shortcut from the name as you type, and greys "Add snippet" with the hint "Needs a name, a shortcut and the text."
- "Send later" swaps the main button from "Send" to "Schedule" and offers "Send now instead". No doubt about what the button will do.
- Discard guards: "Discard this email?" with "What you wrote is not sent or saved." and "Discard this note?" with "What you wrote is not saved." Own modal, red button, honest wording.
- Snippet delete dialog: "Delete "UXT-10 Follow up"?" and "Typing #uxt10 will no longer offer it to anyone." It names the thing and states the consequence. Use it as the model for the record dialog.
- Toasts "Snippet added" and "Snippet deleted" are short and appear at once.
- Save is greyed until something changes on Edit snippet and on the signature editor.
- The comment thread under a note: avatar, name, "just now", mention pill, and a small comment count badge on the collapsed note.
- The palette is fast, groups results by object with counts ("Contacts 29", "Companies 5"), has filter chips with a clear focus ring, searches email addresses and phone numbers (`512-555` found Maya Bennett), and says "Type at least 2 characters." before searching.
- PDF preview: page count, zoom out and in, percentage, fit to width, plus "Open" and "Download". Image preview is clean.
- Text contrast is strong (18.72 body, 7.69 muted).
- The From menu lists every address I can send as, each marked "You:".

## 5. Big ideas

1. A "Preview as recipient" step in the composer. One button that shows the final email exactly as the contact will see it: fields filled, signature on, attachments listed, and warnings ("2 fields are empty for this contact", "this email signs off twice"). It would remove the worry that curly braces cause.
2. One merge-field system with a picker. A single "Insert field" menu used in snippets, templates, the composer and signatures, drawing fields as chips. No one types `{{ }}`.
3. A real visual editor for signatures and templates, with HTML as an advanced tab, and "Edit signature" and "Save as template" links inside the composer so these things are found where they are used.
4. Turn ⌘K into a true command palette: richer rows (second line, highlighted match), Enter and arrow keys, word-by-word matching, recent records on open, and actions and pages ("Snippets", "Files", "Create contact", "Email signature") alongside records. Also search note and email text.
5. A Files page that looks like a file library: thumbnails, friendly type and size, "attached to", a grid and list switch, and a home in the menu that does not need three levels. Then offer those files in the composer's Attach menu.

## 6. Not covered

- Sending or scheduling an email: forbidden. I stopped at the Send and Schedule buttons.
- Attaching a file in the composer and "Upload files" on the Files page: both open the operating system's file dialog, which my tools cannot drive. I judged them from what is on the page only.
- A filled Mentions inbox: I may mention only myself, and self-mentions did not appear, so read and unread states and "Mark all as read" are untested.
- Bcc and To type-ahead, composer formatting buttons (bold, lists, link), and the "Link" dialog: not tried.
- Composer Reply and Forward on an existing email, and how a sent email reads in the stream: my contact had no emails.
- "What's that?" link on the email templates banner: not opened.
- "Open" and "Download" on a file, "Make public link" and "Contains PHI": not pressed (they change sharing or leave the tab).
- Per-alias signatures: I saw one signature only and did not check whether it changes with the From address.
- Search by record ID in the palette: my two attempts returned empty readings from my measuring script, so I have no result to report.
- Dark mode, phone and tablet layouts: outside my brief, apart from the one phone-width screenshot noted above.
- Placeholder and button text contrast, and touch target sizes: not measured.

## 7. Cleanup

| Created | Status |
|---|---|
| Contact "UXT-10 Comma Tester" (uxt10.comma@example.test), `/objects/contacts/00000f6372` | Moved to the recycle bin |
| Note on that contact, `/objects/notes/0000000067`, with one comment | Note moved to the recycle bin (the comment went with it as far as I could see; I did not delete the comment separately) |
| Snippet "UXT-10 Follow up" (`#uxt10`) | Deleted, toast "Snippet deleted" |
| Email draft | Discarded, never sent or scheduled |

A final palette search for `uxt-10` returned "No matches." No filters, sorts or column changes were made on any shared table view. My browser tab is closed. The items in the recycle bin were not purged.
