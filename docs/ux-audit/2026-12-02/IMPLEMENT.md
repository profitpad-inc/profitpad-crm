# Implementation brief (shared by every worker)

Ten workers implement the audit's findings at the same time, in one checkout. Read this whole file, then your own section, then the parts of `REPORT.md` and the `raw/` reports your section points to.

Repository root: `/Users/riipen/Desktop/profitpad_crm/.claude/worktrees/ux-audit` (a git worktree). Web app in `web/src` (React, TypeScript, plain CSS files), API in `api/src` (Fastify, TypeScript, Postgres), public pages in `web/p` and `web/src/public`.

## Rules for working side by side

- **Edit only the files your section lists as yours.** Other workers are editing the rest right now. If a fix needs a change in someone else's file, do not make it: write it under "Needs another owner" in your change log, with the exact file, place and change.
- New files are fine if they sit beside your own files and nobody else would create the same one.
- Use absolute paths. Do not `cd` out of the repository root. Never run `git commit`, `git stash`, `git checkout`, `git reset` or any other git command that changes state (`git diff` and `git status` are fine).
- Do not start dev servers, do not open a browser, do not run `npm run build` (it writes one shared `dist/`). Check your work with `npm --prefix /Users/riipen/Desktop/profitpad_crm/.claude/worktrees/ux-audit/web run typecheck` (web) or `npm --prefix /Users/riipen/Desktop/profitpad_crm/.claude/worktrees/ux-audit/api run typecheck` (API). Typecheck errors in files that are not yours may be another worker mid-edit: wait a minute and rerun, and only fix your own.
- `HANDOFF.md` is 670KB: never read it whole; grep it if you need history. Do not edit `HANDOFF.md`, `FEATURES.md` or `REPORT.md`.
- No database changes and no migrations unless your section says you may.
- Never touch the live CRM or its database.

## House rules of this codebase (must hold in everything you write)

1. A checkbox is always drawn as a switch (global CSS does it); only table row picking is a plain checkbox.
2. Dropdowns use `web/src/components/Select.tsx` (or `enhanceSelect` on public pages), never a native `<select>` list.
3. Confirmations use `confirmDialog` / `alertDialog` from `web/src/components/confirm.tsx`, never `window.confirm` or `alert`.
4. Loading states use `web/src/components/Loading.tsx`, never plain "Loading…" text.
5. Every Save button is disabled until the form changes (`web/src/lib/use-dirty.ts`).
6. Menu paths in text are joined with ` > ` ("Settings > Connected apps").
7. Connections between records are "associations", never "links".
8. Page search boxes keep their text in the URL with `useUrlSearch` (`?s=`); table filters in `?filters=`. Pickers inside modals stay local.
9. On phones every record page is tabbed, Properties first and selected.
10. Custom views are "views"; do not rename that term.
11. Code style: 2 space indentation, comments in the plain explanatory style already in the files, no em dashes in any text (use commas), American spelling in UI text unless the file already uses British consistently.

## Wording decisions (apply inside your own files)

- Removing a record: "Move to recycle bin" (action), "recycle bin" (place), "Restore". Not "Archive" for records. (Properties, currencies and rotations may still be "archived".)
- Making something: the button is "Create <thing>" for records and settings items; "Add" only for adding a row or an item to an existing thing.
- "property", never "field", for CRM properties. "workspace", never "portal".
- Dates read "Dec 2, 2026" and "Dec 2, 2026, 1:29 AM" everywhere (`web/src/lib/date-format.ts` has `friendlyDate`); never raw ISO text or `toLocaleString()` defaults.
- Validation messages say what is wrong and how to fix it: "Enter a date like 2026-12-31." Never raw server text.
- Empty states: one plain sentence saying what will appear here, plus the action when there is one (`EmptyState` in `web/src/components/settings.tsx`).
- The full terms table and wording guide are in `raw/UXT-14.md`.

## Already done (do not redo)

Search palette arrow keys and Enter; strict typed-date parsing and the non-native month control (`DatePicker.tsx`); Create disabled on a blank form; "No link" badge; "published" toasts; "Move to recycle bin" in the record menu with a toast; not-found states for a missing record and an unknown address; "Automatic (calculation)" actors; More highlighted for its pages; security log filter in `?event=`; placeholder contrast; dropdown picks on record pages save at once; the "Leave without saving?" guard (`UnsavedGuard.tsx`, any `useDirty` form); `CopyField secret` covered until Show.

## What to hand back

1. Write a change log to `docs/ux-audit/2026-12-02/impl/<your id>.md`: for each finding you took on, one line saying done, partly done (what is missing) or skipped (why); then "Needs another owner"; then anything you are unsure about. Be exact and honest: nothing here has been tried in a browser, so say "typechecks, not tried in a browser", never "works".
2. Final message under 300 words: the change log path, counts of done, partly done and skipped, and the top three things a reviewer should look at.

Work through your list in the order given (most valuable first). Prefer small, safe, well-commented changes that follow the patterns already in the file. If an item turns out to be large or risky, do the safe part and log the rest. Stop when your list is done or when you have made roughly 120 tool calls.

---

## W1: record pages

Yours: `web/src/pages/RecordPage.tsx`, `web/src/record.css`, `web/src/lib/display.ts`, `web/src/components/Comments.tsx`, `web/src/components/MentionText.tsx`, `web/src/components/Markdown.tsx`.
Read: `raw/UXT-02.md`, `raw/UXT-04.md`, `raw/UXT-11.md`, `raw/VERIFY-1.md`, `raw/VERIFY-3.md`.

1. Escape cancels an inline edit even when the text has changed (the user decided this; today it only closes an unchanged editor). Keep "blur saves". Update the comment that explains the old behavior.
2. Changes tab: show the friendly date and time, with the stored value on hover (the reverse of today). Applies to the entry time and to date and datetime property values.
3. Deal and ticket record pages: a stage bar across the top of the record (every stage of the record's pipeline as steps, the current one marked, click a step to move there, a clear "won" and "lost" look for closed stages). Reuse the existing stage property's options and the existing save path.
4. Phone numbers and email addresses in property values and the header are `tel:` and `mailto:` links (the row's edit affordance must still work). On phones the "Call" quick action offers to dial as well as to log.
5. The activity tab strip: when tabs overflow, show a fade and make it scrollable with a visible hint, so "Changes" is reachable.
6. Phone record page: icon buttons and Save reach 44px touch targets (padding or hit area, not bigger icons).
7. Records with no name of their own (calls, notes) get a readable title ("Call with <contact>, Dec 2" or the first words of the note) instead of "#000000007d", in `display.ts` and the record header.
8. A note's own record page renders mentions and Markdown as the activity stream does, not as raw code.
9. One-click complete for a task in the activity stream (a check button on the task item).
10. Quick actions that make no sense for an object (Call and Email on products and files) are hidden.
11. After "Move to recycle bin", the toast offers Undo (restore) if the toast API supports an action; if it does not, log it.
12. Quote record pages on phones open on Properties, not Preview (house rule 9).
13. The record header with a 400-character name wraps to at most three lines with an ellipsis.

## W2: tables and lists

Yours: `web/src/pages/ObjectTable.tsx`, `web/src/pages/ListPage.tsx`, `web/src/table.css`, `web/src/lists.css`, `web/src/advanced-filters.css`, `web/src/components/AdvancedFilters.tsx`, `web/src/components/FilterBuilder.tsx`, `web/src/components/ColumnPicker.tsx`, `web/src/components/ListDialogs.tsx`, `web/src/components/ExportModal.tsx`.
Read: `raw/UXT-03.md`, `raw/UXT-01.md` (table and recycle bin findings), `raw/UXT-12.md`, `raw/VERIFY-2.md`.

1. A sort can be removed: the column menu gets "Clear sort", and a third click on a sorted header clears it.
2. Filters, sorts and widths save silently into the shared tab. Add a visible "Reset view" control whenever the tab differs from its built-in default (for the default "All" tab that means no filters and no sort), so "All contacts" can always be put back.
3. The no-results message names the real cause: search text, filters, or both, each with its own clear action.
4. The recycle bin is findable: replace the one-item menu ("View archived deals only") with a labelled "Recycle bin" toggle or tab on every table, and use "recycle bin" in its empty state.
5. Tablet width (768 to 1100px): the page title never shrinks to one letter. Let the toolbar wrap or shrink instead.
6. A new dynamic list's header count and "Working out its members…" update by themselves when the members arrive (poll or reuse the live update), without a reload.
7. Lists table and list Settings tab: filters and member columns read as words, never raw JSON.
8. Pickers do not list their own placeholder ("Pick values") as a ticked option.
9. View tabs can be reordered by dragging (keep it simple; if the API has no order field, log it and skip).
10. "Add to list" in the bulk bar offers "Create a new list".
11. Text filters apply as you type (debounced), like dropdown filters and search.
12. Bulk edit: clearing a property on many records asks for confirmation; an outside click does not discard a changed dialog.
13. Phone table toolbar buttons reach 44px touch targets.
14. Money and number columns are right aligned; file sizes read "302 KB".

## W3: Home, search, navigation

Yours: `web/src/pages/Home.tsx`, `web/src/components/SearchPalette.tsx`, `web/src/components/Sidebar.tsx`, `web/src/components/MobileNav.tsx`, `web/src/components/Crumbs.tsx`, `web/src/lib/trail.ts*`, `web/src/lib/nav.ts*`, and new files `web/src/home.css`, `web/src/components/ShortcutsSheet.tsx`, `web/src/lib/recent.ts`.
Read: `raw/UXT-01.md`, `raw/UXT-10.md` (palette), `raw/UXT-11.md` (drawer), `raw/VERIFY-3.md`.

1. Home becomes a daily workspace, full width: the greeting; "Your tasks" (open tasks owned by me, due first, with one-click complete); "Your open deals" (by stage, with amounts); "Recently viewed" (kept per browser in `lib/recent.ts`; record pages are not yours, so record a visit from the layout-level route change in a file you own, or from `Crumbs`); "Mentions" if the app already exposes them; and the object counts as one slim row. A dismissible first-day card with three links (import contacts, connect a calendar, set your email signature). Every card has a proper empty state and uses `Loading`. Use the existing search API (`QUERY /v1/objects/<object>/search`) and look at how `ObjectTable.tsx` builds filters, without editing it.
2. Search palette: a "Go to" group (every menu item, every object, every Settings page by name, "Email signature", "Appearance") and an "Actions" group ("Create contact", "Import contacts" and the like, using existing routes or events), shown above records. With an empty box, show recently viewed. Each record row gets a second, muted detail (email, company, amount or stage) so identical names can be told apart. A footer shows the keys. Tasks are searched too. When nothing matches and the query has two words, retry with the words swapped.
3. The avatar at the bottom of the sidebar opens a small menu: Settings, Appearance (light, dark, match device), Keyboard shortcuts, Sign out.
4. A keyboard shortcuts sheet on "?" (when no text box has focus), and "/" focuses the page's search box if there is one.
5. Breadcrumbs always read Object > Record from the page's place in the app, never from history, so a deleted record is never shown as a parent, and a directly loaded record still gets its trail.
6. Phone drawer: More no longer repeats items already pinned in the menu, and the hotbar label "Other" becomes "More".
7. Expanded sidebar: truncated labels get a tooltip with the full name.

## W4: workspace settings

Yours: `web/src/pages/Settings.tsx`, `web/src/pages/PropertySettings.tsx`, `web/src/pages/OptionListSettings.tsx`, `web/src/pages/AssociationLabelSettings.tsx`, `web/src/pages/CalculationSettings.tsx`, `web/src/pages/CurrencySettings.tsx`, `web/src/pages/ImportHistory.tsx`, `web/src/pages/ObjectSettings.tsx`, `web/src/pages/KnowledgeSettings.tsx`, `web/src/components/ImportModal.tsx`, `web/src/import.css`, `web/src/components/PropertyAccessUsage.tsx`, `web/src/components/IconPicker.tsx`, `web/src/components/ColorPicker.tsx`. For CSS, add a new file `web/src/settings-workspace.css` and import it from `Settings.tsx` (do not edit `settings.css`).
Read: `raw/UXT-08.md`, `raw/UXT-01.md` (settings findings), `raw/UXT-12.md` (tablet settings), `raw/UXT-13.md` (Theme page), `raw/VERIFY-2.md`.

1. Create property: server errors are shown as plain sentences that say how to fix them (a label already in use, min above max), and an old error clears when the fields that caused it change.
2. Settings > Imports and exports: a "Create import" button (object picker, then the existing import dialog), each import row links to what it imported where the data allows, and dates use the app's format.
3. Association labels table fits at 1440px (no clipped actions).
4. Option lists: creating a list lets you type its choices there, or, if the API does not allow that, the page says plainly where choices are edited, with a link.
5. Theme page: rename the menu item and page to "Branding" (logo and colors), say that each person picks light, dark or match device in Settings > Account, warn when a chosen brand color would fail contrast against white or dark text, and give it the same unsaved bar and disabled Save as other pages.
6. Account: a short list of in-page section links at the top (Profile, Appearance, Notifications, Email logging, Email signature), and "workspace" instead of "portal".
7. The browser tab title names the settings page ("Properties · Settings · ProfitPad CRM"), following how other pages set titles.
8. Tablet (768 to 1100px): the settings menu collapses to a picker or a narrower column so the content gets real width.
9. Archiving a property from its row menu asks for confirmation; clicking an object row in Settings > Objects stays in Settings.
10. "Add choice" focuses the new row. Settings list filters keep their state in the URL.
11. Plain-language pass on Calculations, Association labels ("Most records per record") and the Create property form (expert options under an "Advanced" disclosure).
12. Menu item "Postmark Email" becomes "Sending email" (keep the vendor name inside the page).

## W5: access, integrations and security settings

Yours: `web/src/pages/AccessSettings.tsx`, `web/src/pages/SecuritySettings.tsx`, `web/src/pages/EmailSettings.tsx`, `web/src/pages/MailboxSettings.tsx`, `web/src/pages/MeetingSettings.tsx`, `web/src/pages/NotificationEmailSettings.tsx`, `web/src/pages/WebhookSettings.tsx`, `web/src/pages/InboundWebhookSettings.tsx`, `web/src/pages/ConnectionSettings.tsx`, `web/src/pages/PaymentSettings.tsx`, `web/src/pages/AutomationSettings.tsx`, `web/src/pages/CardScannerSettings.tsx`, `web/src/pages/AddressSettings.tsx`, `web/src/pages/CalendarSettings.tsx`, `web/src/pages/ConnectedApps.tsx`, `web/src/pages/StrictModeSettings.tsx`, `web/src/pages/SnippetSettings.tsx`, `web/src/pages/OwnerRotationSettings.tsx`, `web/src/components/CreateUserModal.tsx`, `web/src/components/SharingRules.tsx`, `web/src/components/EmailSubscriptionTypes.tsx`. For CSS, add a new file `web/src/settings-access.css` and import it from the pages that need it (do not edit `settings.css`).
Read: `raw/UXT-09.md`, `raw/UXT-10.md` (snippets, signature), `raw/UXT-14.md` (settings wording), `raw/VERIFY-1.md`, `raw/VERIFY-2.md`.

1. Security page: a missing backup is a warning callout at the top of the page, not grey text low down. Plain words for server-admin terms, with the technical term second.
2. Security log: event names as plain labels (keep the code on hover), details as readable "key: value" lines with an expandable raw view, dates in the app's format, and no 2,359px table.
3. Users table fits at 1440px, or the Name column stays pinned while the rest scrolls. Same for Snippets (Edit and Delete always visible) and the Connections table.
4. Create user: read the API (`api/src`) to learn whether creating a user sends an email. Say in the dialog exactly what happens ("They get an email inviting them to sign in" or "No email is sent; tell them to sign in with Google or Microsoft").
5. Risky actions are styled as danger and confirm first (revoke, disconnect, delete, new password, deactivate); harmless ones are not.
6. Snippet shortcut: the CRM's own validation message, not the browser bubble. The Snippets intro in plain words.
7. One verb for sending a test email across these pages; "Connect an Outlook calendar"; admin role named one way; role names in consistent case.
8. Integration pages (Mailboxes, Meetings, Notification emails, Payments, Automations settings): open with what the page is for in plain words; move environment variables, SQL and similar under a "For the person running the server" disclosure. "Stripe is not set up on the server yet." says who can fix it and how.
9. API key scopes get a label and one-line explanations.
10. Empty states on these pages all offer their action.
11. A save bar that stays in view on very long pages (Roles).

## W6: quotes, invoices and line items (web)

Yours: `web/src/components/PublicLinkCard.tsx`, `web/src/components/QuotePreview.tsx`, `web/src/components/QuoteSigningCard.tsx`, `web/src/components/QuoteTemplateCard.tsx`, `web/src/components/LineItemsEditor.tsx`, `web/src/components/AddLineModal.tsx`, `web/src/components/DocumentTemplateEditor.tsx`, `web/src/components/PaymentConfirmCard.tsx`, `web/src/editors.css`, and the public quote and invoice pages (`web/p/quote`, `web/p/invoice` and their sources under `web/src/public` that only those two pages use).
Read: `raw/UXT-05.md`, `raw/UXT-04.md` (quote record), `raw/UXT-12.md`, `raw/VERIFY-1.md`.

1. Signing fields: a row editor (Label, Type with the Select component, Required switch, remove, "Add field") that reads and writes the same JSON; the key is made from the label; raw JSON stays behind an "Advanced" disclosure.
2. A customer document never shows a discount that is not applied. Find how the preview and public page print Subtotal, Discount and Total when the amount was kept after "Update amounts?" was cancelled, and make the printed rows consistent (if the amount is overridden, do not print Subtotal and Discount rows that disagree with it). If the fix belongs in the API or the template, log exactly where.
3. Publish asks first ("Customers with the link will be able to open this quote."), there is an "Unpublish" (back to draft) where the status allows it, and editing an amount on a live document warns that the customer sees the change.
4. Money always carries its currency: the amount on a non-base-currency document shows its code, and the base amount shows the base code.
5. Line items editor: prices formatted on blur, "Line total" instead of "Ext.", a product without a SKU shows its name not a raw ID, quantity below zero asks "Is this a credit?", decimals limited to the currency's precision, "Name" and "Options" labels.
6. An empty quote preview shows an "Add line items" prompt, not "Total n/a".
7. Public quote and invoice pages: the title is not repeated, "Open" reads "Awaiting your response" to a customer, the "link not valid" page says who to contact if the data has it, buttons are at least 44px tall, and the invoice hides an all-empty Discount column.
8. Document template page: the inner tab is "Rendered" not a second "Preview", and draft code properties are not shown in the property list if that is controlled here.
9. Signing evidence (responder name, email, signed at, IP) is read-only in the card.

## W7: marketing editors, email composer, automations page

Yours: `web/src/components/FormBuilder.tsx`, `web/src/components/LandingPageCard.tsx`, `web/src/components/EmailCampaignEditor.tsx`, `web/src/components/CampaignActivity.tsx`, `web/src/components/CampaignEmails.tsx`, `web/src/components/CampaignSendMore.tsx`, `web/src/components/CampaignSendTest.tsx`, `web/src/components/BookingPageEditor.tsx`, `web/src/booking.css`, `web/src/components/EmailTemplateCard.tsx`, `web/src/components/EmailComposer.tsx`, `web/src/components/ViewEmailComposer.tsx`, `web/src/email.css`, `web/src/html-editor.css`, `web/src/components/HtmlEditor.tsx`, `web/src/components/RichTextEditor.tsx`, `web/src/components/RichTextBox.tsx`, `web/src/components/AutomationCard.tsx`, `web/src/components/AutomationFlow.tsx`, `web/src/components/AutomationEnroll.tsx`, `web/src/components/RecordAutomations.tsx`, `web/src/components/ViewCode.tsx`, `web/src/components/CodeBlock.tsx`, `web/src/components/CodeTextarea.tsx`, and the public form, booking and unsubscribe pages (`web/p/form`, `web/p/book`, `web/p/unsubscribe` and their sources under `web/src/public` that only those pages use).
Read: `raw/UXT-06.md`, `raw/UXT-07.md`, `raw/UXT-10.md` (composer, templates), `raw/UXT-12.md`, `raw/UXT-13.md` (composer in dark), `raw/UXT-14.md` (public pages), `raw/VERIFY-1.md`, `raw/VERIFY-3.md`.

1. One-to-one email composer: picking a template fills in the contact's and owner's real values for merge tags where the data is on hand (or leaves clearly marked placeholders, never raw `{{ ... }}` code), and does not add a second sign-off when the template already ends with one.
2. Composer in dark mode: the signature block follows the theme, not a bright white box.
3. Public forms and the booking form: visitors never see the CRM-only "Label" picker beside Email and Phone; inputs are 16px so phones do not zoom; the submit button says what it does ("Send"); a required consent error reads "Please tick this box to continue."
4. Public booking page: the time zone control is the page's own styled menu (`enhanceSelect`), time zones read as places ("Toronto, Eastern Time"), and the time list is not clipped in a short box.
5. Form builder: a form whose fields are blank or have Type "undefined" is handled (a clear "This field's property no longer exists" row with remove), add buttons are not cut off on phones, row icons reach 44px on phones, and status hints match the form's real status.
6. Automation page: Versions rows open that version (read-only view, with Restore if the API has it; look at what the MCP tools use); the "About" column shows a plain summary and hides raw code, JSON and Markdown properties behind "Show details"; triggers are described in words with the JSON behind a disclosure; "Turn off" looks different from "Test (dry run)"; run output links to the records it names; status pills are capitalized; inner tabs are kept in the URL.
7. Landing page record: raw HTML properties are not dumped in the property list; a blank page explains the two ways to build it without sounding like a dead end; the preview shows `Loading` until it has loaded and its "Draft preview" badge does not cover the page.
8. Email campaigns: the Audience column and editor read as words not JSON; "Send a test" is one label everywhere; "Preview text" is one term; "Redraw" becomes "Refresh preview".
9. Email templates and signatures: if a rich text editor already exists in the codebase (`RichTextEditor.tsx`), offer it as the default with "Edit HTML" as the advanced mode; if that is not safe to do, log why.
10. Booking page editor: co-hosts as a searchable picker rather than 22 switches.
11. Send later: presets (in an hour, tomorrow morning, Monday morning), the time zone named, Escape closes the calendar.

## W8: custom views, dark mode, global styles, date picker

Yours: `web/src/styles.css`, `web/src/kit.css`, `web/src/date-picker.css`, `web/src/components/DatePicker.tsx`, `web/src/lib/theme.ts`, `web/src/lib/date-format.ts`, `web/src/pages/CustomView.tsx`, everything under `web/src/view-runtime/`, `web/src/components/Loading.tsx`, `web/src/components/settings.tsx`.
Read: `raw/UXT-13.md` (all of it, with its contrast table), `raw/UXT-07.md` (views), `raw/UXT-01.md` (views), `raw/UXT-11.md` and `raw/VERIFY-3.md` (phone date picker), `raw/UXT-15.md`.

1. Dark mode contrast: primary buttons, links and badges, role pills and the danger button reach 4.5 to 1; off switches and input borders reach 3 to 1 against their background; menus, popovers and modals sit on a surface one step lighter than the page; the page and sidebar belong to one palette. Compute the ratios (write a small script in your scratch space, not in the repo) and list before and after in your change log. Do not change light mode colors except where a ratio fails.
2. Custom views: the frame shows `Loading` until the view's first queries settle, then paints once; the floating "Show view tools" button no longer covers content; the stray name tooltip is gone; a view's page heading and gutters match built-in pages.
3. View kit charts: month ticks read "Jul 2026"; ticks thin out instead of overlapping; a line chart with few or missing points draws straight segments and gaps, never a smoothed curve through weeks with no data; no repeated axis ticks.
4. Date picker on phones: tapping outside closes it and picking a day closes it (for date-only values). When typed text is rejected (see `parseTypedDate`), show the CRM's own message under the box ("Enter a date like 2026-12-31."), in the app's error style, cleared on the next valid value.
5. One date and number format everywhere: add helpers to `date-format.ts` if any are missing (date, date and time, month and year, relative) and use them in your files. List the helper names in your change log so the coordinator can point other files at them.
6. Empty values: "--" becomes one muted dash character, through the existing `.empty-value` style.
7. Focus rings: every interactive element has a visible focus ring in both themes; the selected segment of a segmented control is clearly visible in dark.
8. Hover styles do not stick after a tap on touch screens (wrap hover rules that cause it in `@media (hover: hover)`), where that is safe.

## W9: shared components and accessibility

Yours: `web/src/components/ui.tsx`, `web/src/components/confirm.tsx`, `web/src/components/Select.tsx`, `web/src/components/CreateRecordPanel.tsx`, `web/src/create-panel.css`, `web/src/components/ActivityComposer.tsx`, `web/src/components/MultiValueField.tsx`, `web/src/components/PhoneInput.tsx`, `web/src/components/AddressInput.tsx`, `web/src/components/MergeRecordsModal.tsx`, `web/src/components/FileViewer.tsx`, `web/src/components/FileCard.tsx`, `web/src/components/FileField.tsx`, `web/src/components/MentionsMenu.tsx`, `web/src/lib/tooltips.ts`.
Read: `raw/UXT-15.md` (all of it), `raw/UXT-02.md`, `raw/UXT-04.md`, `raw/UXT-09.md` (modal focus), `raw/UXT-11.md`, `raw/UXT-13.md` (focus return).

1. Modals, the confirm dialog and the create side panel: `role="dialog"` and `aria-modal`, focus moves in on open, Tab and Shift+Tab stay inside, Escape closes (asking first when the form has changes), and focus returns to the control that opened it.
2. Create panel inputs are named by their visible labels for screen readers (the Phone label does not swallow its extra buttons). The placeholder is not "--".
3. Create panel: a deal, ticket, quote or invoice can be associated with a contact and a company right in the panel (a searchable picker, reusing the association picker's search), sent with the create request the way the API already accepts associations (read `api/src` to confirm; if it cannot, associate right after create).
4. Create panel and activity composer defaults: the first pipeline and its first stage for deals, "Completed" and "Outbound" for a logged call, today for dates that mean "when it happened"; duration is entered in minutes.
5. Select: a list never shows its own placeholder as a ticked option; ArrowDown from the button moves into the list; the search box and list have accessible names.
6. An invalid number in a number input is not thrown away silently: keep the text and show "Enter a number." under it.
7. Merge dialog: a final "Merge these two records?" confirm naming both, primary button on the same side as other dialogs, the picker focused on open.
8. Tooltips do not stick after a tap on touch screens.
9. Phone error under a phone input clears when the number becomes valid, and focus stays in the input.
10. The create panel has one way to close (keep "Cancel" in the footer and the X, drop a duplicate "Close" if there is one), and on a record page it overlays the page instead of squeezing the center column, if that is controlled by `create-panel.css`.
11. File card: actions that make no sense on a file are not offered here if controlled here.

## W10: API

Yours: everything under `api/src` and `api/test` (or wherever API tests live), and `db/migrations` (you are the only worker who may add a migration; use the next free number after `ls db/migrations | tail`, one file per change, and never edit an existing migration).
Read: `raw/UXT-05.md`, `raw/UXT-08.md`, `raw/UXT-10.md`, `raw/UXT-14.md` (error and empty states), `raw/VERIFY-1.md`, `raw/VERIFY-2.md`, `raw/VERIFY-3.md`. Run `npm --prefix /Users/riipen/Desktop/profitpad_crm/.claude/worktrees/ux-audit/api test` before you finish and report the result; do not run `db/test-local.sh` (the coordinator will).

1. Error messages people see are plain sentences that say how to fix the problem: a missing record ("This contact no longer exists."), an unknown object, a property label already in use ("A property with this name already exists on contacts. Pick another name."), min above max, invalid signing fields. Keep error codes and status codes as they are; keep machine detail in a separate field if the API has one. Update tests that assert the old text.
2. New invoices get the next invoice number automatically, in the format the seed data uses, unless one is given. Find how seed invoices were numbered and whether a sequence exists; add a migration only if needed.
3. New quotes and invoices default to the workspace's base currency when none is given.
4. Search: a query of several words matches a contact's name in either word order ("Becher Christopher"), and repeated spaces are ignored. If the database already has `pg_trgm`, use it for one-letter typos on names; if not, log it and do not add the extension.
5. Default table columns (`get_object_list_config` and wherever defaults are defined): files lead with name, type, size, uploaded by and date (not storage key and checksum); forms, quotes and booking pages do not show "Public key"; contacts do not show "Record ID" as the second column. Change defaults only; saved views stay as they are.
6. A date property rejects impossible dates (month 13, day 45) and unreadable text with a plain message, instead of rolling over or clearing.
7. Quote totals: find why cancelling "Update amounts?" leaves a discount printed beside an undiscounted total in the rendered document, and fix it at the source if the source is the API or the default template (a template change needs a migration that adds a new version, never an edit to the old migration). Coordinate through your change log with W6, who owns the web side.
8. Calls and notes get a sensible stored name on create when none is given ("Call, Dec 2, 2026" or the note's first 60 characters), if the object has a name property.
9. Record history: system actors are stored or returned with a readable label alongside the raw actor.
10. Public form and booking endpoints: if the "Label" picker beside Email and Phone on public pages is driven by the API's form definition, stop sending it to visitors.
