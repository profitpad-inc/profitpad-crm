# UXT-06 Marketer

Tester: UXT-06. Viewport 1440 by 900, light theme. Target https://crm.profitpad.com. Date 2026-12-02.

Covered: form builder (created a form, fields, a condition, preview, save, no publish), a published seed form's public page, landing pages (table, a published seed page's record, preview, HTML editor, Changes tab, a new draft, draft preview, a published public page), email campaigns (table, new two-email campaign, audience, template, Preview tab, a sent seed campaign), marketing events (table, one record), booking pages (table, a published seed page's editor, a new draft, the public booking page up to the questions step, no booking).

## 1. Scores

| Page or flow | 1 Orientation | 3 Plain language | 4 Visual hierarchy | 6 Feedback | 9 Craft | Reasons |
|---|---|---|---|---|---|---|
| Forms table | 4 | 3 | 3 | 4 | 3 | Clear title and count, but columns "Public key" and "HTML" are builder internals and Status is plain text |
| Form builder | 4 | 4 | 4 | 3 | 4 | Friendly field cards, conditions and live preview; Save scrolls out of view, preview Submit gives no feedback, "live" wording on a draft |
| Public form | 5 | 3 | 5 | 4 | 4 | Calm, focused card with inline errors; a stray "Label" dropdown and one clumsy error sentence |
| Landing pages table and record | 3 | 2 | 3 | 3 | 3 | Record page is dominated by raw HTML dumps; the only manual edit path is a code editor; preview loads blank with no spinner |
| Public landing page | 5 | 5 | 5 | 4 | 5 | Fast, polished, tidy cookie banner |
| Email campaign editor | 4 | 3 | 4 | 4 | 4 | Excellent "Before it can go out" checklist and audience count; "Preheader" versus "Preview text", "Drawn for", "associate an email template" |
| Email campaign Preview tab | 4 | 3 | 3 | 3 | 3 | Real render for a real contact, but "Redraw" sits beside "Send a test" and the controls are misaligned |
| Sent campaign results | 4 | 5 | 4 | 4 | 4 | Clear tiles and an honest note on opens; counts only, no rates |
| Marketing events | 3 | 3 | 3 | 3 | 3 | A generic record page: participations read "Participation 1", no registered or attended summary |
| Booking page editor | 4 | 4 | 4 | 4 | 4 | Readiness banner, open times, hours chart and sticky save bar are strong; stale publish hint, long co-host list |
| Public booking page | 5 | 4 | 4 | 5 | 5 | Best screen in my area; step chips, availability bars, great accessible names; time list clipped, "Label" dropdowns |

## 2. Measurements

- Navigation timing, first load of `/objects/forms`: responseStart 73 ms, domContentLoadedEventEnd 149 ms, loadEventEnd 151 ms.
- Public form `/p/form/#newsletter-signup`: domContentLoadedEventEnd 33 ms. Public landing page `/p/page/profitpad-crm`: responseStart 15 ms, load 23 ms.
- In-app waits (wall clock, coarse, from my 1 to 3 second checks): create panel to new record page under 1 s for forms; landing page preview on `/objects/landing_pages/0000000002` was still blank white 2 s after load and painted by about 4 s.
- Horizontal overflow at 1440: false on `/objects/forms`, `/p/form/#newsletter-signup`, `/p/page/profitpad-crm`.
- Console errors: none on forms pages, public form, public landing page. Ten errors "Blocked script execution in 'about:srcdoc' because the document's frame is sandboxed and the 'allow-scripts' permission is not set." were logged during my email campaign, marketing event and booking session (the log marked them "from an earlier page load", so I cannot name the exact page; the campaign Preview tab is my guess, unverified).
- Failed network requests: none observed; the network buffer had dropped earlier entries, so this is not a full check.
- Contrast (measured): public form labels 18.72, "Subscribe" button text 6.7; public booking "Book" button 6.7, muted "Label" placeholder and inactive step chip 7.69; in-app muted labels (rgb 71,84,103 on white, 12px) 7.69, body text 18.72. All pass 4.5. Tinted chips ("A few questions", "Change") could not be measured reliably by my script because of a translucent background.
- Clicks versus shortest path: create a form with 4 fields and one condition, 12 clicks (felt minimal). Create a campaign with a list, a template and a second email, 9 clicks (minimal). Create a landing page draft with content, 4 clicks plus typing HTML.
- House rules checked: rule 1 (toggles in form builder, public form consent, co-hosts) holds; rule 2 holds (menu-style dropdowns everywhere I opened one, including public pages); rule 3 holds (delete confirmation is the app's modal); rule 4 holds on delete (spinner seen), not on landing page preview (blank, no spinner); rule 5 holds for "Save form", "Save draft", "Save email 1", breaks on a new booking page; rule 6 broken once ("Settings → Email"); rule 8 holds (`?s=UXT-06` on four tables).

## 3. Findings

### Create form accepts an empty name and makes a nameless record
- Where: https://crm.profitpad.com/objects/forms
- Steps: 1. Open the page. 2. Click "Create form". 3. Without typing anything, click "Create".
- Saw: A form was created at once and I landed on `/objects/forms/000000000b` with the title "#000000000b" and an avatar showing "#". No validation message.
- Expected: The Create button stays disabled, or the Name field shows "Name is required", until a name is typed.
- Metric: 7 Forgiveness
- Severity: major
- Fix: Require Name in the create panel for forms (and check the other marketing objects); disable Create until required fields are filled.
- Effort: S
- Confidence: saw it once

### Public forms and the booking form show an unexplained "Label" dropdown beside Email and Phone
- Where: https://crm.profitpad.com/p/form/#newsletter-signup and https://crm.profitpad.com/p/book/#chris (questions step), also the form builder preview
- Steps: 1. Open the public form. 2. Look to the right of the Email field. 3. Open the dropdown.
- Saw: A dropdown with the placeholder "Label" and options "No label", "Work", "Personal", "Other". On the booking form there is one beside Email and another beside Phone. On a failed submit it also gets a red border.
- Expected: A visitor signing up for a newsletter is asked for an email and nothing else. CRM bookkeeping (which kind of address) should not leak onto public pages by default.
- Metric: 3 Plain language
- Severity: major
- Fix: Hide the label picker on public forms by default; offer "Ask for email type" as an opt-in per field in the builder, and if shown, name it "Type" with "Work email / Personal email".
- Effort: S
- Confidence: saw it myself twice

### A blank landing page offers only "write HTML" or "ask your AI"
- Where: https://crm.profitpad.com/objects/landing_pages (new page record)
- Steps: 1. Click "Create landing page". 2. Type a name, press Cmd+Enter. 3. Read the Page card. 4. Click "Edit".
- Saw: "No HTML yet. Ask your AI to build this page through the CRM's MCP connection, or press Edit to write it." Edit opens a raw code editor with line numbers. The "What's that?" modal ("Build it with AI") says "Builders are clunky, annoying to use and restrictive, and they only do what their buttons allow."
- Expected: A marketer who does not code and has no AI connector set up still gets a first step: a few starter templates, "Duplicate an existing page", or a copyable example prompt right in the empty state.
- Metric: 2 Findability
- Severity: major
- Fix: Turn the empty state into three cards: "Start from a template", "Copy from another page", "Build with AI" (with the connect steps and a copy-prompt button inline). Soften the modal copy so it explains the choice without running down other tools.
- Effort: M
- Confidence: saw it myself twice

### Landing page record page is dominated by raw HTML dumps
- Where: https://crm.profitpad.com/objects/landing_pages/0000000002 and its `?tab=changes`
- Steps: 1. Open the page. 2. Read the left "About this landing page" card. 3. Click the "Changes" tab.
- Saw: The left card shows "Draft HTML" and "Published HTML" as grey code blocks starting "<!doctype html>" with "Show more", above useful fields such as "Search title". The Changes tab lists whole HTML blobs for "Draft HTML" and "Published HTML" with raw timestamps such as "2026-11-24T19:51:27-05:00" and "2026-11-25T00:51:27.314769+00:00". I found no version list with a restore button in the UI.
- Expected: Code stays in the HTML tab. History reads like "Published by Chris Becher, Nov 24, 7:51 PM" with "View" and "Restore this version", and dates use the same format as the rest of the app.
- Metric: 4 Visual hierarchy
- Severity: major
- Fix: Hide the two HTML properties from the About card and from the Changes feed (or collapse them to "HTML changed, 412 lines"); add a Versions list with preview and restore; format all timestamps like "Nov 24, 2026, 7:51 PM".
- Effort: M
- Confidence: saw it once

### Form preview: Submit with a missing required answer silently wipes the answers
- Where: https://crm.profitpad.com/objects/forms/<id> (Preview mode)
- Steps: 1. Build a form with Email (required), a dropdown and a conditional field. 2. Click "Preview". 3. Pick a dropdown value, leave Email empty. 4. Click "Submit".
- Saw: The preview returned to its empty state: the dropdown was cleared and the conditional field hidden again. No error under Email and no success message. The caption says "Preview. Conditions work; sending only checks the answers."
- Expected: The same inline errors the public form shows ("Email is required."), or on success a visible "This is what visitors see after sending" state with the thank-you message.
- Metric: 6 Feedback
- Severity: major
- Fix: Make the preview run the public form's validation and show the "Message after sending" on success, with a "Start again" link.
- Effort: S
- Confidence: saw it myself twice

### Marketing event page cannot answer "who came?"
- Where: https://crm.profitpad.com/objects/marketing_events/0000000007
- Steps: 1. Open Marketing events. 2. Open "Spring Workshop". 3. Read the right column.
- Saw: "Contacts 0, No contacts yet." directly above "Marketing event participations 8" listing "Participation 1", "Participation 2", "Participation 3", "Participation 6" and so on. No names, no registered or attended state, no totals.
- Expected: An event page that leads with registered, attended and no-show counts and lists people by name with their status.
- Metric: 4 Visual hierarchy
- Severity: major
- Fix: Name each participation by its contact ("Ada Lovelace, attended"), add a summary strip of counts at the top of the middle column, and hide the empty Contacts card or fill it from participations.
- Effort: M
- Confidence: saw it once

### Three different save models across the marketing editors
- Where: form builder, landing page editor, email campaign editor, booking page editor
- Steps: 1. Edit a form: "Save form" sits in the card header and scrolls out of view on a long form. 2. Edit a landing page: "Save draft" and "Discard" sit under the code editor. 3. Edit a campaign email: each email has its own "Discard" and "Save email 1". 4. Edit a booking page: a sticky bottom bar reads "Unsaved changes" with "Save".
- Saw: Four patterns for the same job. In the form builder, after adding four fields the Save button was off screen while I worked on the last field.
- Expected: One pattern. The booking page's sticky bar is the best of the four.
- Metric: 5 Consistency
- Severity: minor
- Fix: Use the sticky "Unsaved changes, Discard, Save" bar in all four editors.
- Effort: M
- Confidence: saw it myself twice

### New booking page says "Hours not saved yet" with Save enabled before anything is changed
- Where: https://crm.profitpad.com/objects/booking_pages (new record)
- Steps: 1. Click "Create booking page". 2. Type a name, press Cmd+Enter. 3. Look at the bottom of the middle column.
- Saw: A bar "Hours not saved yet" with an enabled blue "Save", although I had touched nothing.
- Expected: House rule 5: Save is greyed out until the form changes. Default hours should be saved with the record.
- Metric: 5 Consistency
- Severity: minor
- Fix: Persist the default weekly hours at creation so the page opens clean.
- Effort: S
- Confidence: saw it once

### Stale or contradictory status hints on forms and booking pages
- Where: https://crm.profitpad.com/objects/forms/<draft id> and https://crm.profitpad.com/objects/booking_pages/0000000001
- Steps: 1. Save a draft form. 2. Read the line under the header. 3. Open the published booking page "Meet with Chris" and read the "Taking bookings" block.
- Saw: On a form marked "Not live": "Saved. The live form uses it right away." On a booking page marked "Live": "Visitors can book once the page is published (Publish in the Booking link card)."
- Expected: Hints that match the current state.
- Metric: 3 Plain language
- Severity: minor
- Fix: Draft form: "Saved. Publish to make it live." Live booking page: drop the publish hint. Also warn clearly on a live form that Save changes the public form at once (there is no draft step, unlike landing pages).
- Effort: S
- Confidence: saw it once

### Email campaigns table shows raw JSON in the Audience column
- Where: https://crm.profitpad.com/objects/email_campaigns
- Steps: 1. Open the page. 2. Read the "Audience" column of the last row.
- Saw: `{"filter_groups": [{"filters": [{"property": "pc_0010_id", "operator": "in", "values": ["000000000e", "0000000010"]}]}]}`. The default columns also omit Status, Sent at and any result numbers.
- Expected: Columns a marketer scans: Name, Status (as a colored pill), Sent at, Recipients, Opened, Clicked.
- Metric: 4 Visual hierarchy
- Severity: minor
- Fix: Hide Audience from the default columns (or render it as list names), and make Status, Sent at, Recipients, Opened and Clicked the defaults. Same idea for Forms (drop "Public key" and "HTML", add Submissions) and Booking pages (drop "Public key").
- Effort: S
- Confidence: saw it once

### "Redraw" and "Send a test" sit side by side in the campaign preview
- Where: https://crm.profitpad.com/objects/email_campaigns/<id>?campaign_tab=preview
- Steps: 1. Open a campaign. 2. Click the "Preview" tab.
- Saw: Two small buttons of equal weight, "Redraw" and "Send a test", stacked beside an oversized "Email 1" dropdown; below, a field labeled "Drawn for" holding a contact's address. No desktop or mobile switch, no From line or preheader shown.
- Expected: A harmless refresh is not a neighbor of a button that sends mail; preview shows the inbox line (from, subject, preheader) and a phone width.
- Metric: 7 Forgiveness
- Severity: minor
- Fix: Rename "Drawn for" to "Preview as", refresh automatically when it changes (drop "Redraw"), move "Send a test" to the right edge with a confirm that names the recipient, and add Desktop and Mobile toggles like the landing page preview.
- Effort: M
- Confidence: saw it once

### Mixed terms in the campaign editor
- Where: https://crm.profitpad.com/objects/email_campaigns/<id>
- Steps: 1. Create a campaign. 2. Read the checklist, the Audience card and the Email 1 card.
- Saw: "Add a contacts list to the campaign" next to "Add a contact list"; sidebar property "Preview text" versus field "Preheader"; "Email 1: associate an email template with the campaign."; placeholders "The template's subject" and "Settings > Postmark Email sender" instead of the real values; on a sent campaign "Sent 11/27/2026, 11:25:05 PM" beside "Nov 27, 2026, 11:25 PM".
- Expected: One term per thing, real fallback values shown greyed, one date format.
- Metric: 3 Plain language
- Severity: minor
- Fix: Use "contact list" and "Preview text" everywhere; checklist line "Email 1: choose an email template"; show the actual template subject and sender as the greyed placeholder; format the sent time like other dates.
- Effort: S
- Confidence: saw it once

### Tooltip uses an arrow instead of " > " for a menu path
- Where: https://crm.profitpad.com/objects/email_campaigns/0000000005
- Steps: 1. Open a campaign. 2. Inspect the hints on "From name" and "From address" in the left card.
- Saw: "Empty: the marketing from name in Settings → Email." and "Empty: the marketing from address in Settings → Email. Must be on a domain confirmed in Postmark."
- Expected: House rule 6: "Settings > Email".
- Metric: 5 Consistency
- Severity: minor
- Fix: Replace "→" with " > " in both hints.
- Effort: S
- Confidence: saw it once

### Landing page preview loads blank with no spinner, and the "Draft preview" badge covers the page's own button
- Where: https://crm.profitpad.com/objects/landing_pages/0000000002
- Steps: 1. Open the page. 2. Watch the preview area for the first seconds. 3. Look at the top right of the preview, then click "Mobile".
- Saw: An empty white box for at least 2 s with no loading indicator. Once painted, a dark "Draft preview" pill sits on top of the page's "Let's talk" button in both Desktop and Mobile previews.
- Expected: A spinner while the frame loads (house rule 4), and the badge outside the page canvas.
- Metric: 6 Feedback
- Severity: minor
- Fix: Show the standard spinner until the frame's load event; move "Draft preview" into the toolbar row next to the Draft and Published tabs.
- Effort: S
- Confidence: saw it once

### Required consent toggle produces a clumsy error sentence
- Where: https://crm.profitpad.com/p/form/#newsletter-signup
- Steps: 1. Open the page. 2. Click "Subscribe" with everything empty.
- Saw: "Yes, I'd like to receive the ProfitPad newsletter and marketing emails. I can unsubscribe at any time. is required."
- Expected: "Please turn this on to subscribe." or "This is required."
- Metric: 3 Plain language
- Severity: minor
- Fix: For on/off fields use a fixed message ("This is required.") instead of label plus " is required."
- Effort: S
- Confidence: saw it once

### Delete confirmation has a grammar slip, and the bulk bar says "Delete all" for one row
- Where: https://crm.profitpad.com/objects/forms?s=UXT-06 (same on landing pages)
- Steps: 1. Tick one row. 2. Read the bar. 3. Click "Delete all".
- Saw: Bar: "1 selected", "Edit all", "Add to list", "Delete all". Modal: "Delete 1 form?" with "The selected form are archived (moved to the recycle bin), not removed for good." On landing pages: "The selected landing page are archived".
- Expected: "Delete" in the bar; "The selected form is moved to the recycle bin. You can restore it from there."
- Metric: 3 Plain language
- Severity: polish
- Fix: Pluralize the verb; rename bar actions to "Edit" and "Delete".
- Effort: S
- Confidence: saw it myself twice

### Co-hosts is a flat list of 22 toggles
- Where: https://crm.profitpad.com/objects/booking_pages/0000000001
- Steps: 1. Open the page. 2. Scroll to "Co-hosts".
- Saw: Every user in the workspace as its own row with a switch, more than a full screen of scrolling before "Round robin" and "Available hours".
- Expected: A compact people picker showing only chosen co-hosts, with search to add.
- Metric: 4 Visual hierarchy
- Severity: polish
- Fix: Replace with "Add a co-host" search dropdown plus chips for those selected.
- Effort: S
- Confidence: saw it once

### Public booking page clips the time list inside a short card
- Where: https://crm.profitpad.com/p/book/#chris
- Steps: 1. Open the page at 1440 by 900. 2. Look at the bottom of the times column.
- Saw: The card is about a third of the viewport tall; the Afternoon times are cut mid-row ("2:30 PM", "3:00 PM" half visible) and scroll inside the card while the lower half of the screen is empty.
- Expected: The card grows to show a day's times, or a soft fade hints at more.
- Metric: 9 Craft
- Severity: polish
- Fix: Let the card height follow the viewport (for example min 560px) and add a bottom fade on the scrolling list.
- Effort: S
- Confidence: saw it once

### Small craft and accessibility notes in the builders
- Where: form builder, create panels, landing page editor, tables
- Steps: 1. Open the create panel and read the accessibility tree. 2. Open "Contact property" in the form builder. 3. Open a dropdown question in preview. 4. Save a landing page draft.
- Saw: Create panel text boxes are announced as "--" (their placeholder), not by their label. The "Contact property", "Question" and "Add a contact list" pickers list their own label as a ticked first option. A dropdown question's empty choice is a blank row with a tick. The "Wrap lines" switch is announced as "on". Table column header buttons have no accessible name. Relabeling "Question 1" to "Company size" leaves the key as `question_1`. Public pages show the tab title "Form" or "Book a meeting" before the real title, and the public email input is `type="text"`. Status columns are plain text ("Published", "Draft") rather than colored pills. The HTML editor has a grey background that reads as disabled.
- Expected: Labeled inputs, action menus without a ticked placeholder row, "Choose…" for empty dropdowns, status pills.
- Metric: 11 Accessibility
- Severity: polish
- Fix: Tie labels to inputs with `aria-label`; render add-pickers as button menus; add a "Choose…" placeholder; name the switch "Wrap lines"; derive the key from the label until first save; use `type="email"`; add status pills to tables.
- Effort: M
- Confidence: saw it once

## 4. Already great

- The campaign checklist "Before it can go out:" updates as you work ("The audience has no contacts who can be emailed."), "Send now" stays disabled until it is clear, and the audience line "0 contacts can be emailed." is honest.
- The contact list picker shows size and kind: "Leads and MQLs (40, dynamic)".
- Form builder: adding First name also added a required Email automatically; "Shown on the form: Yes, ask it"; the condition row turned "Required" into "Required when shown"; preview honors unsaved changes and conditions; the Page URL bar for testing prefills is clever.
- Public form validation: inline messages under each field, focus moved to the first error.
- Booking editor: "Ready: checks Google Calendar (…)", the "Next open times" chips, the weekly hours chart, and "Now Wed, 1:43 AM EST" under the time zone.
- Public booking page: step chips "Time > A few questions > Booked", availability bars under dates, day buttons announced as "Wednesday, December 2, 12 open times", and the summary bar with "Change".
- Sent campaign: result tiles plus "Opens are a rough signal: some mail apps load images for the reader. Clicks and replies are the reliable ones."
- Page address is auto-made from the name ("uxt-06-test-page"); "Done" becomes "Discard" once the HTML is dirty; toasts "Saved", "Draft saved", "Email 2 added."; empty search state "No forms match "UXT-06"" with "The search looks at name." and "Clear search".
- Cmd+Enter in create panels, and search text kept in `?s=`.

## 5. Big ideas

1. A Marketing home: one page with tiles for Forms, Landing pages, Campaigns, Events and Booking pages, each showing live numbers (submissions this week, last campaign's click rate, upcoming bookings), instead of five separate tables reached through More > Marketing.
2. One shared "builder shell" for all four editors: title and status pill at the top, Edit and Preview tabs, a sticky "Unsaved changes" bar, and a single right-hand "Go live" card with the same checklist wording everywhere.
3. Landing page starters: a small template gallery and "Duplicate", with the AI path presented as the power option and a copy-ready prompt, so the page is never a blank code box.
4. Results where the work is: submissions count and conversion on each form, registered and attended on each event, rates (not only counts) and a per-email funnel on campaigns, with those numbers as default table columns.
5. Relative timing for follow-up emails ("3 days after email 1") alongside the fixed date, and a simple vertical timeline of the sequence so a drip reads at a glance.

## 6. Not covered

- Publishing anything, sending or test sending, "Send to more", booking a meeting, submitting a public form: forbidden by the rules.
- A/B variant setup ("A/B test it"), scheduling a campaign, and campaign Activity tab: ran out of budget.
- "Customize HTML" in the form builder, ticket property fields, date and on/off conditions.
- Form submissions list and booking page "Calls" records.
- Embedding snippets on an external site, and the unsubscribe page.
- Whether Escape cancels an inline property edit: I pressed Escape while editing "Public name" on the form and the typed value ended up saved, but I clicked elsewhere right after, so I cannot say which action saved it.
- Dark mode, phone and tablet widths (other testers).
- My first tab was closed mid-session by something outside my control; I reopened a tab and continued, nothing was lost.

## 7. Cleanup

Created and then deleted (moved to the recycle bin through the bulk "Delete all" action, each confirmed gone by searching `?s=UXT-06`):

- Form "UXT-06 Webinar signup" (`/objects/forms/000000000b`), never published
- Landing page "UXT-06 Test page" (`/objects/landing_pages/0000000004`), never published
- Email campaign "UXT-06 Webinar drip" (`/objects/email_campaigns/000000000b`), never sent; it had the seed list "test" and the seed template "Webinar invite" associated, both seed records left untouched
- Booking page "UXT-06 Demo call" (`/objects/booking_pages/0000000006`), never published

The four records remain in the recycle bin (not purged). No seed record was edited. No email was sent, nothing was published, no booking was made. Browser tab closed and viewport reset.
