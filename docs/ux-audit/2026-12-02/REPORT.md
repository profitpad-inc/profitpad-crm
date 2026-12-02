# UX audit of the live CRM, 2 December 2026

Fifteen testers clicked through https://crm.profitpad.com (seed data) and scored it against the 12 metrics in [RUBRIC.md](RUBRIC.md), following the briefs in [TESTERS.md](TESTERS.md). Three verifiers then tried to reproduce the single-source major findings. Each tester's full report is in [raw/](raw/).

How to read this: "confirmed" means a verifier or a second tester reproduced it. "Reported" means one tester saw it and nobody rechecked. Scores are the testers' own 1 to 5 marks, quoted as ranges, not averaged.

## The short version

The bones are good. Navigation is fast (in-app page changes took 57 to 190 ms), the Settings area is clearly written, tables and URL state are solid, no page scrolls sideways at phone or tablet width, and the public booking and landing pages look finished. The house rules mostly hold.

What keeps it from feeling modern and elegant falls into six themes:

1. **Editing can lose or corrupt data quietly.** Wrong dates saved with a "Saved" toast, dropdown picks not saved until focus leaves, blank records created, settings changes dropped on leaving the page.
2. **Raw internals leak into the screen.** JSON, code, ISO timestamps, storage keys, server error text, API names.
3. **One idea, several names and patterns.** View, archive and recycle bin, create and new and add, three save models, several date formats.
4. **The home page and search palette do not help you get going.** Home repeats the menu; search finds records only.
5. **Deals and quotes lack the shape people expect.** No stage bar, totals that can disagree, anonymous customer documents.
6. **Small screens are sound in layout but small in touch.** Tiny targets, no click-to-call, a clipped tablet title.

## Scorecard (baseline for re-runs)

Scores are 1 to 5. The range is across the pages or flows each tester scored.

| Area | Tester | Range | Weakest spot | Strongest spot |
|---|---|---|---|---|
| First impressions, Home, menu | UXT-01 | 2 to 5 | Home (findability 2, hierarchy 2, delight 2), search palette (findability 2) | Settings and import dialog (orientation 5, hierarchy 5) |
| Sales rep's day | UXT-02 | 2 to 5 | Create panel and inline editing (forgiveness 2), tasks and deal stages (speed 2, delight 2) | Notes (findability 5, speed 5), association cards |
| Tables and lists | UXT-03 | 2 to 5 | View tabs (feedback 2, speed 2), lists (feedback 2) | Search, selection and bulk bar, export and column dialogs (5s) |
| Record pages | UXT-04 | 2 to 5 | Deal record (hierarchy 2, feedback 2), inline editing (consistency 2, forgiveness 2), history (craft 2) | Clone (5 on four of five metrics) |
| Quote to cash | UXT-05 | 1 to 4 | Document template page (plain language 1), public pages (orientation 2) | Line items editor, live quote preview |
| Marketing | UXT-06 | 2 to 5 | Landing page record (plain language 2) | Public landing page and public booking page (craft 5) |
| Automations and views | UXT-07 | 1 to 5 | Versions tab (feedback 1), "About" column (plain language 1) | "Build it with AI" explainer, automations table |
| Workspace settings | UXT-08 | 2 to 5 | Option lists, association labels, calculations (plain language 2); currencies and import history (forgiveness 2) | Currencies (orientation 5), import wizard |
| Access and integrations | UXT-09 | 2 to 4 | Security page (plain language 2, hierarchy 2, forgiveness 2) | Settings shell, Postmark setup checklist |
| Email, search, files | UXT-10 | 2 to 5 | Templates, signature, files table (2s) | Snippets with `#` (speed 5, delight 5) |
| Phone rep | UXT-11 | 1 to 5 | Contact record touch targets (accessibility 1), menu drawer (2s), log a call (small screens 2) | Home, hotbar, card scanner (5s) |
| Tablet and other phone pages | UXT-12 | 2 to 5 | Quote record (small screens 2, consistency 2), automation page (accessibility 2) | Public booking page (small screens 5) |
| Wording | UXT-14 | 1 to 4 | Error and empty states (plain language 1), Settings (2s) | Sidebar and More menu (plain language 4) |
| Consistency and accessibility | UXT-15 | 2 to 5 | Create panel, new booking page, not-found states (2s); modals (accessibility 2) | Object tables (consistency 5) |
| Dark mode | UXT-13 | 1 to 4 | Email composer (craft 1), modals and menus (accessibility 2) | Home, search palette, More menu (craft 4) |

## Top 10 changes that would most lift the feel

Ranked by how many people they touch and how much they change the impression. Effort is a guess: S under a day, M a few days, L a week or more.

| # | Change | Why | Effort | Status |
|---|---|---|---|---|
| 1 | Make inline editing trustworthy: save a dropdown the moment it is picked, validate before saving, and decide what Escape does | Three testers lost a value or saved a wrong one. Trust in editing is the core of a CRM | M | Dates and dropdown saving fixed in the worktree; Escape waits on you |
| 2 | Turn Home into a daily workspace: my tasks, my open deals, recently viewed, mentions, and a first-day checklist | Home scored 2 for findability, hierarchy and delight, and it is the first screen everyone sees | M | Proposal |
| 3 | Make the search palette "go anywhere": pages, settings and actions as well as records, tolerant of typos and word order | Four testers hit its limits; "theme", "settings" and "import" all gave "No matches." | M | Keyboard control fixed in the worktree; the rest is a proposal |
| 4 | Give deals a stage bar and a board view, and mark a win | Deal record scored 2 for hierarchy; "all deals in one stage" takes five clicks | M to L | Proposal |
| 5 | Hide the internals: friendly editors or read-only summaries in place of JSON, code and storage columns | Raised by eight testers across automations, landing pages, quotes, lists, files, security log | M to L | Proposal, piece by piece |
| 6 | One vocabulary pass, using the terms table in [raw/UXT-14.md](raw/UXT-14.md) | "View" means two things; archive has three names; create has three verbs; dates have several formats | S to M | A few strings fixed in the worktree |
| 7 | Make customer documents complete: seller identity, number and dates on public quotes and invoices; totals the system owns | A customer page can show a discount that is not applied, and never says who it is from | M | Proposal |
| 8 | Warn before losing unsaved settings, and use one save model | Confirmed: leaving Currencies drops the change with no prompt; Theme has no unsaved bar | S to M | Leave prompt added in the worktree; one save model is a proposal |
| 9 | Phone touch: 44px targets on record pages, click-to-call and click-to-email, a shorter More list | 74 of 79 controls on the phone contact page are under 44px; no `tel:` links exist | M | Proposal |
| 10 | Fix the three overflowing settings tables and the clipped tablet title | Row actions are off screen on Snippets, Association labels and Users at 1440px; "Contacts" reads "C…" on tablets | S | Proposal |

## Security and safety items (not just polish)

- **Postmark webhook address shows its password in plain text** at Settings > Postmark Email, as `https://postmark:<32 characters>@crm.profitpad.com/v1/postmark/webhook`. Confirmed. Fixed in the worktree: the password is covered until Show is pressed.
- **"No backups reported"** is grey 13px text in section 7 of 8 on Settings > Security, about 2,400px down. Confirmed. A missing backup deserves warning styling at the top.
- **Create user does not say an invite email will be sent.** Confirmed by reading the dialog; not submitted.
- **Archiving a property from its row menu is instant**, with no confirmation. Reported by a verifier in passing.
- **Signing evidence fields** on an accepted quote (responder name, signed at, customer IP) show Edit buttons. Reported; nobody tried saving one.

## Findings by theme

Sources are tester numbers; V1 to V3 are the verifiers.

### 1. Editing and data safety

| Finding | Status | Sources |
|---|---|---|
| Typed date 12/31/2026 saves as "Jan 1, 2026"; 2026-13-45 saves as "Feb 14, 2027"; "next friday" wipes the existing date; all show "Saved" | Confirmed, fixed in worktree | 02, 04, 05, 15, V1 |
| A picked dropdown value on a record page is not saved until focus leaves, and is lost on reload | Reported by two testers, fixed in worktree | 02, 04 |
| Escape does not cancel an inline edit once text has changed; clicking away then saves it | Confirmed. Deliberate in the code, so your call | 02, 04, 15 |
| Three different commit models for inline editing | Reported | 02, 04 |
| Create accepts a completely blank form for companies, deals, products, quotes, invoices, forms, automations | Confirmed, fixed in worktree | 02, 05, 06, 07, 15, V1 |
| Leaving a settings page drops unsaved changes with no prompt; Theme has no unsaved bar | Confirmed; a leave prompt is added in the worktree | 08, V2 |
| Filters, sorts and column widths save silently into the tab, so "All tickets" stops showing all tickets; no reset; a sort can never be removed | Confirmed | 03, V2 |
| Invalid number in a property or date filter is dropped or becomes 0 with no message | Reported | 03, 04, 15 |
| Bulk edit can blank a property on every selected record with one click; an outside click discards the dialog | Reported | 03 |
| No Undo after moving a record to the recycle bin | Reported; a toast is added in the worktree, Undo is not | 02, 04, 05 |
| Dropped: "form preview Submit wipes answers" did not reproduce | Not reproduced | 06, V1 |
| Dropped: "no way to select every matching record": a "Select all 109" option exists | Not reproduced | 03, V2 |

### 2. Internals on screen

| Finding | Status | Sources |
|---|---|---|
| Quote signing fields are typed as JSON; error reads "signing_fields must be valid JSON" | Reported by three testers | 04, 05, 14 |
| Automation page: "About" column dumps code, JSON and Markdown; settings are JSON with no Edit; Versions rows do nothing | Confirmed | 07, V3 |
| Landing page record is mostly raw HTML; a blank page offers only "write HTML" or "ask your AI" | Reported | 06 |
| Email templates and signatures can only be edited as raw HTML | Reported | 10 |
| Picking a template in a one-to-one email fills raw `{{ contact.first_name ... }}` tags and a second sign-off | Confirmed | 10, V1 |
| Create property shows raw server text: `a property with api_name "..." already exists on pc_0010`, `min cannot be greater than max` | Confirmed | 08, V2 |
| Missing record shows "contacts record zzzz999999 not found" on a blank page; unknown address jumps to Home silently | Confirmed, fixed in worktree | 04, 14, 15, V2 |
| Changes tab shows ISO timestamps and "system:calculation" | Confirmed. Actor names fixed in worktree; the raw timestamp is deliberate, so your call | 02, 04, 05, 07, 14 |
| Security log details are raw JSON with dotted event codes in a 2,359px-wide table | Confirmed | 09, 14, V2 |
| Files table leads with "MIME type", "Size (bytes)", "Storage key", "Checksum" | Reported by two testers | 01, 10 |
| Lists table shows raw JSON in "Member columns"; campaigns table shows JSON in Audience | Confirmed for lists | 03, 06, 14, V2 |
| Tables carry technical default columns ("Public key", "Record ID", "Duration (minutes)", "Attendance (seconds)") | Reported | 01, 05, 14 |
| Integration and security pages read like install notes (env vars, SQL, "PHI", keep(), S3) | Reported | 01, 09, 14 |
| Seed form "Contact us" shows blank fields with Type "undefined" | Confirmed | 12, V1 |

### 3. One idea, several names

The full terms table (22 rows) and a proposed wording guide are in [raw/UXT-14.md](raw/UXT-14.md).

| Finding | Status | Sources |
|---|---|---|
| "View" means both a saved table tab and a custom page, on the same screen | Reported | 01, 14 |
| "Archive" in menus, "recycle bin" in dialogs, "archived" on tables | Confirmed; record menu now says "Move to recycle bin" in the worktree | 01, 02, 04, 05, 07, 10, 15 |
| Three verbs for making something (Create, New, Add) and four create patterns in Settings | Reported | 08, 09, 14 |
| Three save models across settings and the marketing editors | Reported | 06, 08, 09 |
| Several date formats ("11/22/2026, 7:12:15 PM", "Dec 2, 2026, 1:29 AM", "2026-07") | Reported | 01, 07, 14 |
| "Publish" on a quote toasts "Quote sent"; on an invoice "Invoice opened" | Confirmed in code, fixed in worktree | 05 |
| "Live" badge beside "No link yet" or "No key yet" | Confirmed, fixed in worktree | 04, 05, 12, V1 |
| "Theme" (brand) against "Appearance" (light or dark); "portal", "workspace" and "CRM" | Reported | 01, 14 |
| "Status" and "State" columns side by side on Automations | Reported | 01 |
| "field" in the filter picker where the app says "property" | Fixed in worktree | 01 |
| "Connect a Outlook calendar for them"; "The selected form are archived" | Fixed in worktree | 06, 09, 11 |
| Public forms and the booking form show visitors an unexplained "Label" picker beside Email and Phone | Reported by three testers | 06, 12, 14 |
| Two merge-field languages, one for templates and one for snippets | Reported | 10 |

### 4. Getting started: Home, menu, search

| Finding | Status | Sources |
|---|---|---|
| Home is a list of nine object counts that repeats the sidebar, with a third of the width empty | Reported | 01 |
| Search palette ignores arrow keys and Enter | Confirmed, fixed in worktree | 01, 02, 10, 15, V3 |
| Palette finds records only: "theme", "settings", "import", "automations" give "No matches." | Reported by three testers | 01, 08, 10 |
| Reversed name or doubled space gives "No matches."; no typo tolerance; tasks not searched | Confirmed. Doubled space fixed in worktree | 01, 02, 10, V3 |
| Palette rows show only a name, so identical results cannot be told apart | Reported by two testers | 10, 11 |
| No sidebar item is highlighted on a page reached through More | Fixed in worktree | 01, 04 |
| No recycle bin by any name a new person would guess; it is a one-item menu on each table | Reported | 01 |
| Email signature is at the bottom of Account with no menu entry | Reported by two testers | 01, 10 |
| Settings > Imports and exports cannot start an import | Confirmed | 01, 08, V2 |
| The avatar is a plain link to Settings; there is no user menu and no shortcut help | Reported | 01 |
| Breadcrumb follows where you came from, so a deleted record can appear as the parent of its table | Reported by five testers | 04, 05, 07, 10, 11 |
| Record tab strip clips "Changes" at 1440px with no fade or arrow | Confirmed | 02, 04, 12, V1 |

### 5. Deals, quotes and money

| Finding | Status | Sources |
|---|---|---|
| Deal stage is a plain dropdown in the property list; no stage bar, nothing marks a win | Reported by three testers | 02, 04, 11 |
| A deal cannot be associated with a company or contact in the create panel | Reported | 02, 11 |
| Completing a task takes five clicks | Reported | 02 |
| After cancelling "Update amounts?", the customer preview shows "Discount (10%) -$344.43" beside "Total $3,444.25" | Confirmed | 05, V1 |
| Public quote and invoice pages show no seller name, logo, number or issue date | Reported | 05 |
| A new invoice has no invoice number, though all 20 seed invoices do; it can be published without a due date | Confirmed for the number | 05, V1 |
| Publish has no confirmation and no unpublish | Reported | 05 |
| Invoices have no preview, template or PDF, unlike quotes | Reported | 05 |
| Quotes and invoices do not appear on the contact page; no "create invoice from quote" | Reported | 05 |
| No tax anywhere; no per-line discount in the editor | Reported | 05 |
| Amount keeps a plain "$" after the currency is set to CAD | Reported | 05, 11 |
| Logged calls are titled with a raw ID such as "#000000007d"; notes table lists every row as "Note" | Reported by three testers | 02, 10, 11 |
| Corrected: the one-cent mismatch did not appear on recheck | Not reproduced | 05, V1 |

### 6. Small screens

| Finding | Status | Sources |
|---|---|---|
| No page scrolls sideways at 375, 768 or 1024px | Good news, two testers | 11, 12 |
| Phone contact page: 74 of 79 controls are under 44px; smallest are 22 by 22; Save is 27px tall | Confirmed | 11, V3 |
| No `tel:` or `mailto:` links; "Call" only opens the log form | Confirmed | 11, V3 |
| "More" in the phone drawer opens 39 links below the fold; 11 repeat pinned items | Confirmed | 11, V3 |
| Tablet: table page title shrinks to "C…" (42px wide, needs 93px) | Confirmed | 12, V3 |
| Tablet: Settings keeps three columns, leaving a 390px strip for a 792px table | Confirmed | 12, V3 |
| Quote record on phone opens on Preview, not Properties (house rule 9) | Confirmed | 12, V3 |
| Phone date picker in the call form did not close on tapping outside or picking a day; Escape closes it | Seen under touch emulation; check on a real phone | 11, V3 |
| Public form inputs are 15px, so iPhones zoom on focus | Reported | 12 |
| Create panel squeezes a record's center column to 264px, about four words per line | Confirmed, milder than first reported | 02, 04, V1 |
| Dropped: "quote preview cuts off the Amount column" did not reproduce on two seed quotes | Not reproduced | 12, V3 |

### 7. Settings tables and admin pages

| Finding | Status | Sources |
|---|---|---|
| Snippets: Edit and Delete sit past the right edge at 1440px (table 1,247px in 1,062px) | Confirmed | 10, V1 |
| Association labels: actions column ends 30px past the visible edge | Confirmed | 08, V2 |
| Users: table is 1,395px in 1,062px and the Name column scrolls away | Confirmed | 09, V2 |
| An option list cannot be given choices on the Option lists page | Confirmed | 08, V2 |
| A new dynamic list header says "0 contacts" and "Working out its members…" until reload, while the table already shows members | Confirmed | 03, V2 |
| Risky one-click actions look like ordinary ones; only "Deactivate" is red | Reported | 09 |
| Admin-wide controls live under "Your account" (Connected apps) | Reported | 09 |
| Browser tab title never names the settings page | Reported | 09 |
| /settings/account showed an empty content area on two loads | Reported once by a verifier; worth a look | V2 |

### 8. Custom views

| Finding | Status | Sources |
|---|---|---|
| Views are half-drawn at about 1 second with no spinner; complete by about 3 seconds | Confirmed, milder than first reported | 01, 07, V3 |
| View page heading differs from its menu label; margins and heading size differ slightly from built-in pages | Reported | 01, 07 |
| Chart axis labels run together; a line chart smooths four points into a curve | Reported by three testers | 01, 07, 12 |
| A floating "Show view tools" button covers view content | Reported by two testers | 07, 12 |
| Console fills with "Blocked script execution in 'about:srcdoc'" errors from preview frames (up to 94 in one session) | Reported by six testers; harmless to users, noisy for debugging | 01, 05, 06, 09, 10, 12 |

### 9. Accessibility

| Finding | Status | Sources |
|---|---|---|
| Focus leaves the confirm modal, the mailbox modal and the create panel; dialogs do not set aria-modal | Reported, with one case confirmed by a second tester | 09, 15 |
| Create-panel inputs sit inside labels, but the Phone label also wraps other buttons, so its name is muddled | Partly confirmed | 05, 06, 07, 15 |
| Table search placeholder contrast was 4.07 (needs 4.5) | Fixed in worktree | 01 |
| Three Tab stops per property on record pages; focus drops to the page body after an inline save | Reported | 04, 15 |
| Dropped: "record actions menu cannot be reached by keyboard": Tab and Enter work | Not reproduced | 15, V3 |

## House rules check

| # | Rule | Result |
|---|---|---|
| 1 | Checkboxes drawn as switches | Held on every page checked (09, 15) |
| 2 | No native select lists | Broken in two places: the date picker's month control (fixed in worktree) and the public booking page's time zone control (reported, 12) |
| 3 | App's own confirm modal | Held. One browser validation bubble on the snippet shortcut field (10, 15) |
| 4 | Spinner for loading | Broken on custom views and the landing page preview, which show nothing while loading (01, 06, 07) |
| 5 | Save greyed out until changed | Held on every settings form (08, 09). A new booking page shows Save at once; deliberate in the code, because a new page has no saved hours |
| 6 | Menu paths with ` > ` | Held in Settings. One tooltip reported with "Settings → Email" (06); I could not find it in the web source, so it may come from data |
| 7 | Associations, never links | Held everywhere (14) |
| 8 | Search and filters in the URL | Held on tables. Broken on the Security log filter (fixed in worktree) and on settings list filters (08) |
| 9 | Phone record pages tabbed, Properties first | Held on contacts. Broken on quotes, which open on Preview (confirmed) |
| 10 | No autofill | Not tested |

## Already great, do not sand these off

- **Speed:** first load under 60 ms to DOM ready, in-app navigation 57 to 190 ms, settings pages 13 to 20 ms.
- **Settings:** grouped menu and a one-sentence explanation on every page; the Postmark setup checklist; type-to-confirm property delete; disabled buttons that say why.
- **Import:** drop or paste, a fix-before-import step and dry-run counts.
- **Tables:** search, selection and bulk bar, export and column dialogs, URL state.
- **Records:** the three-column contact page, clone, association cards, inline "Saved" toasts, locked fields on accepted quotes.
- **Quotes:** the live preview "As the customer sees it", and the keyboard-friendly line items editor.
- **Writing:** snippets with `#`, notes and comments, the email composer.
- **Public pages:** booking page and landing page scored 5 for craft; strong contrast throughout (body 18.7, muted 7.7).
- **Phone:** Home, the hotbar and the card scanner.
- **Explainers:** the "Build it with AI" dialog.

## Fixed in the worktree

Branch `worktree-ux-audit`. The web build passes. None of these has been tried in a browser, and nothing is committed or deployed.

| Fix | Files |
|---|---|
| Search palette: arrow keys, Home, End and Enter; doubled spaces ignored; friendlier empty message; input has a name | `web/src/components/SearchPalette.tsx`, `web/src/styles.css` |
| Typed dates parsed strictly: 12/31/2026 and "Dec 31, 2026" read correctly; impossible or unreadable text keeps the date that was there. No message is shown yet when text is rejected | `web/src/components/DatePicker.tsx` |
| Date picker month control is no longer a native select (arrows change the month) | `web/src/components/DatePicker.tsx` |
| Create is greyed out on a blank form for every object, with the hint "Fill in at least one of these." | `web/src/components/CreateRecordPanel.tsx` |
| Customer link card shows "No link" or "No key" instead of "Live" when there is none | `web/src/components/PublicLinkCard.tsx` |
| Publish toasts say "Quote published" and "Invoice published" | `web/src/components/PublicLinkCard.tsx` |
| Record menu says "Move to recycle bin", and a toast confirms it | `web/src/pages/RecordPage.tsx` |
| A missing record shows "This record is not here" with a way back; an unknown address shows "This page does not exist" instead of jumping to Home | `web/src/pages/RecordPage.tsx`, `web/src/main.tsx` |
| Changes tab: system actors read "Automatic (calculation)" | `web/src/pages/RecordPage.tsx` |
| Sidebar: More is highlighted on a page reached through it | `web/src/components/Sidebar.tsx` |
| Security log filter kept in the URL (`?event=`) | `web/src/pages/SecuritySettings.tsx` |
| Wording: "All property types"; "Connect an Outlook calendar"; bulk delete sentence agrees in number | `AdvancedFilters.tsx`, `AccessSettings.tsx`, `ObjectTable.tsx` |
| Placeholder text uses the muted text colour, for contrast | `web/src/styles.css` |
| A single-choice dropdown on a record page saves the moment a choice is picked, as table cells already did (phones still save with the button) | `web/src/pages/RecordPage.tsx` |
| Leaving a page with unsaved changes asks "Leave without saving?" first, for any form that uses `useDirty`; closing or reloading the tab gets the browser's own question. Only link clicks are caught, not buttons that navigate | `web/src/lib/use-dirty.ts`, `web/src/components/UnsavedGuard.tsx`, `web/src/main.tsx` |
| Secrets in copy fields are covered until Show is pressed; an address with a password in it covers only the password. Copy still copies the real value. This covers the Postmark webhook addresses, new API keys and webhook signing secrets | `web/src/components/settings.tsx` |

## Implemented by the worker crew (second pass)

After the report, ten workers (W1 to W10) and three follow-up workers (F1 to F3) implemented the findings, each in its own set of files. The brief is `IMPLEMENT.md`; every worker's change log, with what was done, partly done, skipped and what it is unsure of, is under `impl/`.

Checks run on the combined result: web typecheck and `npm run build` pass, API typecheck passes, API tests 308 of 308, `db/test-local.sh` passes with the two new migrations. **Nothing is committed, deployed or applied to any real database.**

### Tried in a browser (local preview)

Five checkers (C1 to C5) then tried the changes in a local preview (`web-local-copy` on :5174, `api-local-copy` on :3001, the throwaway test database with sample data) and fixed small breakages as they went; a last worker (G1) fixed twelve leftovers, and those twelve typecheck but were not tried in a browser afterwards. Each checker's item-by-item table is in `impl/C1.md` to `impl/C5.md`, G1's log in `impl/G1.md`.

| Checker | Tried | Worked as built | Broken, fixed | Still broken | Could not check |
|---|---|---|---|---|---|
| C1 record pages | 26 | 21 | 3 | 0 | 2 |
| C2 tables, Home, search, navigation | 37 | 31 | 4 | 0 | 1, plus 1 that partly works |
| C3 settings (all 32 pages opened) | 47 | 37 | 8 | 1, fixed by G1 | 1 |
| C4 quotes, invoices, marketing, automations | 46 | 40 | 2 | 1, fixed by G1 | 3 |
| C5 dialogs, create panel, date picker, dark mode | 40 | 31 | 7 | 1 | 1 |

Bugs the browser found that typechecking could not: the create panel's contact and company pickers always said "No matches", Escape after typing in the create panel did nothing, Create was enabled on an untouched deal, Home's "See all" opened the whole table, a rejected typed date closed the editor silently, property errors showed at the bottom of the dialog, and the security log scrolled sideways. All fixed.

**Changed back or added after the user looked at the preview** (all three tried in the browser)

- The table's three dots menu ("View archived contacts only") and the "Archived only" chip are back; the labelled "Recycle bin" toggle is gone. The user prefers the menu.
- The top bar shows the path you came through again (C5 test deal > Hedy Thompson > Hooli Health). Only a page opened straight from a link, with no path yet, falls back to Object > Record.
- Settings > Account > Email signature: a Light and Dark toggle on the preview box and in the editor, for that box alone, starting on the app's own mode, so a signature can be checked for email apps in dark mode.

**Not tried in a browser**

- Custom views: the Browser pane blocks their sandboxed frame from localhost, so view loading and the chart wrapper are untried.
- Public form submit (localhost is not an allowed origin) and public booking (needs a connected calendar).
- Signing evidence on an accepted quote; amounts in a second currency and large file sizes (the sample data has neither; the formatting function was checked).
- Pinned columns on Connections (no sample connections); the phone hotbar "More" label (no such section in the sample workspace).
- G1's twelve fixes.

**Known and left open**

- Typo search finds "Jonson" but misses a typo in a short first name, and adds loose matches (`FUZZY_MIN_LENGTH` and the threshold in `api/src/search.ts`).
- A signature with dark inline text is unreadable in dark mode.
- Shared menus have no `menu` role on the popup for screen readers.
- The sample data's ticket "Closed" stage is not marked closed, so it never gets the closed look on the stage bar.

| Area | What changed | Log |
|---|---|---|
| Record pages | Escape cancels an inline edit; Changes shows friendly dates (stored value on hover); stage bar on deals and tickets; `tel:` and `mailto:` values; scrollable activity tabs; 44px phone targets; readable call and note titles; one-click task complete; Undo on the recycle bin and task toasts; quote pages open on Properties on phones; amounts in the record's currency; file sizes as "302 KB" | `impl/W1.md`, `impl/F1.md` |
| Tables and lists | Clear sort; "Reset view" on the default tab; no-results message names the cause; tablet title no longer squeezed; dynamic list count updates by itself; filters and member columns as words; view tabs reorder by dragging; "Create a new list" from the bulk bar; text filters apply as you type; `?import=1` opens the import dialog | `impl/W2.md`, `impl/F2.md` |
| Home, search, navigation | Home as a daily workspace (tasks, open deals, recently viewed, first-day card); palette "Go to" and "Actions" groups, second detail per row, recently viewed, tasks; avatar menu; shortcuts sheet on "?"; breadcrumbs for a page opened straight from a link; phone drawer tidy-up | `impl/W3.md` |
| Workspace settings | Plain property errors on the right field; "Create import"; Theme renamed "Branding" with contrast warning and save bar; Account section links; tab titles per settings page; tablet settings menu; archive confirm; "Sending email" naming; plain-language pass | `impl/W4.md`, `impl/F2.md` |
| Access and security settings | Backup warning callout; readable security log; pinned columns on wide tables; Create user says whether an email goes out; danger styling and confirms; server details behind "For the person running the server"; API key scope hints | `impl/W5.md` |
| Quotes and invoices | Signing fields row editor; publish asks first, Unpublish; line items editor polish; empty preview prompt; overridden-amount warning with Recalculate; public page wording and 44px buttons; quote template prints Subtotal and Discount only when they add up (migration 0185) | `impl/W6.md`, `impl/W10.md` |
| Marketing, composer, automations | Merge tags filled in one-to-one email, no double sign-off; public forms lose the CRM-only Label picker, 16px inputs, "Send"; booking time zones as places; form builder handles missing properties; automation versions open and restore, settings in words, tab in the URL; co-host picker; send-later presets | `impl/W7.md` |
| Views, dark mode, global styles | Dark contrast to 4.5 to 1 (table in the log); views paint once behind the spinner; chart ticks and gaps; date picker closes on outside tap, shows its own message for bad text, Escape closes only the calendar first; one set of date and number helpers; focus rings; no sticky hover on touch | `impl/W8.md`, `impl/F2.md` |
| Shared components | Dialogs trap and return focus and ask before discarding changes; create panel can associate a contact and company, sensible defaults, overlays record pages; number boxes keep bad text with "Enter a number."; merge confirm; keyboard menus | `impl/W9.md` |
| API | Plain error sentences (codes unchanged, raw text in `details.raw`); invoice numbers and base currency by default; search in any word order with one-letter typos; default columns; impossible dates rejected; names for calls and notes; readable history actors; menu names in setup, MCP and stored descriptions (migration 0186) | `impl/W10.md`, `impl/F3.md` |

**Left out on purpose**

- Rich text editor for email templates and signatures: the existing editor has no tables, inline styles or images, so it would strip content.
- Read-only signing evidence in the property list: quote accept, decline and countersign write through the same path that rejects read-only properties. The Signing card shows the evidence as read-only text instead.
- Typing choices when creating an option list, and an exact "records this import created" link: both need a data model change.
- Naming a contact on the "link not valid" public page: the API's 404 carries no sender details.
- Tax support, and renaming "view".

**Behavior changes worth trying first in a browser**

1. Email and phone values are links on desktop too: a click opens the mail app or dialer, the pencil edits.
2. Number boxes are text boxes now (no browser spinner arrows).
3. Risky ghost and icon buttons are red at rest across the app; menu and dropdown rows are 44px on phones.
4. The create panel traps Tab and overlays record pages.
5. Fuzzy search can add near matches for queries of 5 or more characters, with no relevance ranking.
6. "Unpublish" sets a sent quote or open invoice back to draft, including an invoice with a partial payment.
7. Public forms no longer send a label with Email and Phone.
8. View charts go through a wrapper around the chart library; if a view's chart comes up empty, look there first.
9. Light mode input borders and off switches are still 1.46 to 1 (dark is fixed); changing light colors is a one-line decision noted in `impl/W8.md`.
10. The live workspace's saved dark page background (`#1c1d22`) overrides the new palette; resetting it in Settings > Branding is workspace data, not code.

## Decisions for you

Decided in the second pass, since you approved every suggestion: Escape cancels an inline edit; Changes shows friendly dates; shared tabs get "Reset view"; "view" keeps its name; the "does not exist" page stays. Still yours: the ten items under "Behavior changes worth trying first in a browser" above.

## Not covered

- Autofill blocking (house rule 10), file upload, address autocomplete, the PDF files themselves.
- Accept, sign, decline and pay on public pages; booking a meeting; sending anything.
- The public quote page on small screens (no seed quote has a customer link).
- The Defense and Health CRMs.
- Real people. Two or three people thinking aloud for 15 minutes would show what confuses someone who has never seen a CRM like this.

## Dark mode

Reported by one tester (UXT-13), not rechecked by a verifier. Full detail and the contrast table are in [raw/UXT-13.md](raw/UXT-13.md).

The verdict: light feels more finished than dark. The earlier note that the app "stays light" was the account's Appearance being set to Light, not a bug. "Match device" exists and follows the device live, both ways, with no reload.

| Finding | Severity |
|---|---|
| The email signature shows as a bright white block in the dark composer (composer craft scored 1) | major |
| Primary blue fails contrast in dark: about 4.0 to 4.2 for buttons, links and badges, 3.58 for role pills (needs 4.5) | major |
| The danger button "Move to recycle bin" is 3.4 to 1 in dark | major |
| Custom view charts took 5 to 10 seconds to appear with no loading state. A verifier measured about 3 seconds in light, so the time is uncertain; the missing loading state is not | major |
| Off switches (1.39) and input edges (1.25) nearly disappear in dark | minor |
| The dark palette mixes a neutral grey page with a navy sidebar; menus and modals are the same colour as the page, so they do not lift off it | minor |
| Landing page preview is a blank white box for three seconds or more | minor |
| A wrong public form or booking address silently opens the CRM home page | minor |
| Settings > Theme never mentions Match device and gives no contrast warning for a chosen brand colour | minor |
| Focus does not return to the menu button after cancelling the confirm modal | minor |
| Selected Appearance segment is hard to see in dark; its buttons are 28px tall on a phone | polish |
| Code viewer has no syntax highlighting | polish |

Scores in dark, 1 to 5: Home, search palette, More menu and /scan scored 4 for craft; tables, record pages, the create panel and Settings scored 3; modals, menus and the date picker scored 2 for accessibility; the landing page record scored 2; the email composer scored 1. Public form and booking pages are always light.

Suggested first step for dark: lighten the primary and danger colours for dark mode until they pass 4.5, give menus and modals a surface one step lighter than the page, and raise the switch and input border colours. These are all in the dark block of `web/src/styles.css`.
