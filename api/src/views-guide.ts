import { getRegistry, isSingleValue, type ObjectDef, type PropertyDef } from './registry.js';
import { propertyAccess, type Principal } from './auth.js';
import { listViews, MAX_QUERIES, MAX_SOURCE, PARAM_TYPES, ROW_CAP, VIEW_MODULES } from './views.js';
import { QUICK_GUIDE } from './view-quick-guide.js';
import { exampleText, examplesCatalog } from './view-examples.js';
import { viewScriptDomains } from './view-outside-code.js';

// The guide the MCP server's view_guide tool returns (mcp.ts): everything an
// AI needs to build a custom view. The runtime it describes is
// web/src/view-runtime (kit.tsx); keep the two in step.

// The screen sizes every view is rendered at before the user gets the draft
// link: desktop, a tablet just above the kit's 720px phone breakpoint (grids
// still side by side, the tightest layout), a standard iPhone and a small
// Android phone. Views must look right on phones unless the person building
// it said otherwise. Used in the guide, render_view's description and the
// note after each draft save.
export const CHECK_SIZES = [
  { name: 'desktop', width: 1280, height: 800 },
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'phone', width: 390, height: 844 },
  { name: 'small phone', width: 360, height: 800 }
] as const;
export const CHECK_SIZES_TEXT = CHECK_SIZES.map((s) => `${s.width}x${s.height} (${s.name})`).join(', ');

export const GUIDE_TOPICS = ['overview', 'workflow', 'runtime', 'ui_kit', 'styling', 'design', 'sql', 'schema', 'properties', 'outside_services', 'outside_code', 'examples', 'document_templates', 'landing_pages'] as const;
export type GuideTopic = (typeof GUIDE_TOPICS)[number];

const DOCUMENT_TEMPLATES = `# Document templates

A document template draws a record as a document: the customer's quote page and its PDF. Templates are records of the object "document_templates" (Settings shows them under /objects/document_templates). Each one is for one object type ("object": quotes for now) and is an HTML page with Liquid tags (liquidjs, like Shopify/HubSpot HubL), filled in on the server. Output is HTML-escaped by default; use | raw only on text you built yourself (for example after | escape | newline_to_br | raw). Documents are not interactive, so there is no React here: compute everything in Liquid.

The result is one static HTML page. The customer sees it in a sandboxed iframe (no scripts run), and the PDF is that page printed by Chromium with scripts off, so they look the same. Write a whole page (<!doctype html>, <style> in the head) sized for paper: for US Letter, 8.5in wide. Use @media print for PDF-only changes (no drop shadows, no grey backdrop) and @page { size: letter; margin: 0 } when the page draws its own margins. page_size, orientation and page_margin on the template are the PDF defaults; a CSS @page rule wins. <script> never runs: compute values with Liquid instead.

## Which template a record uses
The template associated with the record (a quote can have at most one), else the published template marked default for that object. There is no built-in layout: quotes always have exactly one active, published default (the CRM refuses to archive, delete or un-default it until another template is the default), and the "Standard quote" template that came with the CRM can be archived but never deleted. Only published templates are used for customers; set_default_document_template picks the default.

## data (see it with get_document_template_data)
- record, and the same object under the singular name (quote): every property by api_name (a single-value dropdown as its value, numbers as numbers, dates YYYY-MM-DD, times ISO), id, and _text: each property as the CRM shows it (dropdown labels, money, long dates). public_key and customer_ip are never included.
- lines: the line items, oldest first. company, contact, deal: the first associated one (or null). associated: every associated record by object api name (associated.companies, associated.products ...).
- queries: the template's data sources by name. SQL sources run read-only over view_data like view queries (view_guide topic sql) with :record_id bound to the record; their rows are lists. Automation sources ({"automation": "key", "input": {...}}) run a published read-only automation (callable.read_only) as the automation user while drawing; string values in input may hold Liquid ({{ quote.name }}), and its output is queries.<name>.
- org: {logo (data URL or null), theme}. today (YYYY-MM-DD), now (ISO, UTC).

## Images, barcodes, fonts
Outside images (https) and web fonts in url(...) are downloaded by the server and written into the page, so they show in the PDF too (3 MB each). Fonts that come with the CRM need no outside service: url("https://fonts.invalid/<file>") with inter-latin-400-normal.woff2, inter-latin-500-normal.woff2, inter-latin-600-normal.woff2, inter-latin-700-normal.woff2 or montserrat-latin-700-normal.woff2; prefer them (or system fonts) over font services, which are outside services. Barcodes need no outside service: in Liquid {{ quote.name | barcode }} (Code 128; | barcode: "code39", 12 for type and height in mm) or {{ quote.name | qrcode }}; or anywhere (an <img> or CSS url) the address https://barcode.invalid/<type>?text=<text>&height=<mm> (code128, code39, ean13, upca, qrcode, datamatrix, pdf417 and the other bwip-js types). Linear barcodes stretch to the size CSS gives them.

## Liquid filters beyond the standard ones
money: currency ("$1,240.00"), number: decimals ("1,240.5"), fixed: decimals ("15895.500", no separators, like printed forms), barcode, qrcode, zone_abbr: "America/Chicago" (CST/CDT at that moment), parse_json (a JSON text property as data: {% assign answers = quote.signed_fields | parse_json %}), and date with a time zone: {{ now | date: "%m/%d/%Y %I:%M %p", "America/Chicago" }}. sum, map, where, default and the rest of liquidjs work as usual.

## How to build one (or copy an existing document exactly)
1. get_document_template_data for a real record: learn what is there. Missing fields need properties (create_property) or a SQL source.
2. To copy an existing page, start from its own HTML and CSS: keep the CSS as it is and put Liquid where the values are. Watch for inherited styles from stylesheets the page loads (a theme's line-height changes every box height).
3. create_document_template (draft), then render_document_template after each change: it returns a screenshot of the page at paper width, the PDF's page count and warnings (failed queries, images that did not load). Compare with the target until they match. save_document_template_draft takes edits (find and replace) like save_view_draft.
4. Ask the user before publish_document_template and set_default_document_template: published templates go to customers.`;

const LANDING_PAGES = `# Landing pages

A landing page is a public page anyone can open without signing in: a website page, a demo page for a client, an event page. It is a record of the object "landing_pages" (/objects/landing_pages in the CRM) holding one HTML document, with a draft and a published version like a view. It opens at /p/page/<slug> (the url in every answer). It is not a custom view: no React, no queries, no CRM data, and it does not follow the CRM's styling. Write it like a stand-alone website page.

## The HTML
- A whole document: <!doctype html>, <html lang>, <head> with <meta charset="utf-8">, <meta name="viewport" content="width=device-width, initial-scale=1"> and a <title> (the browser tab shows it), then <body>. Put CSS in <style> and scripts in <script>, inline or from a CDN. Up to 1,000,000 characters. Images, logos, screenshots, video: upload_landing_page_asset (from a url or base64) returns a stable public https url to use in <img src> or CSS; list_landing_page_assets lists them. Never put big images in the HTML as data: URLs. SVG: inline in the HTML.
- Anything a normal page can load works: Google Fonts, Tailwind from its CDN, analytics tags, chat widgets.
- Embeds: <iframe> for YouTube (https://www.youtube.com/embed/<id>), Vimeo, Loom, Google Maps, Calendly, Typeform and the like, and the embed <script> snippets those services give. Give iframes allow="autoplay; fullscreen; picture-in-picture; clipboard-write; encrypted-media" and allowfullscreen when the service suggests it, and size them with CSS (aspect-ratio: 16 / 9; width: 100%).
- The CRM's own forms and booking pages: <div data-pcrm-form="FORM_KEY_OR_SLUG"></div> or <div data-pcrm-booking="BOOKING_SLUG"></div> (the form or booking page must be published). list_forms and list_booking_pages give each one's key, status, fields and the exact embed snippet. No suitable form? create_form makes one (a draft; it fills contact properties, so leads land in the CRM); ask the user before publish_form. Booking pages are set up in the CRM by a person (they need a host's calendar). They are drawn right in the page, so your CSS can reach the form (the booking page keeps its own styles); the page needs no Embed domains entry. Do not add the website embed.js snippet yourself.
- Links leave the page in the whole browser window (the page sits in a frame), except #anchors, which scroll within the page. target="_blank" opens a new tab. Links to /p/... (another landing page /p/page/other, a form /p/form/#key) go to this CRM. Links carry the visitor's address params on by themselves (utm_source, gclid and any other ?param the page was opened with; a param the link already has keeps its value): never add a script that copies URL parameters onto links. data-pcrm-keep-href on a link leaves it as written. Page views are counted by the CRM itself (shown on the contact once they send a form): no tracking snippet needed.
- Must look right on phones: test at ${CHECK_SIZES_TEXT}. No sideways scrolling.

## How it is served (what this means for the page)
The HTML runs in a sandbox so its scripts cannot run with the CRM’s origin. When the CRM has a dedicated page origin (PAGES_URL), separate from the UI, authenticated API and allowed browser hosts, scripts get their own origin and cookies and local storage work. Without it (the usual setup), the page has no origin of its own: localStorage and document.cookie throw (wrap them in try/catch), fetch to other sites needs their CORS to allow origin null, and some third-party embeds that need their own storage may not work (render_landing_page does not show this; ask the user to check in a browser). The CRM's forms and booking pages work either way. alert, confirm, window.open and downloads work.
When a visitor returns with Back or a reload, the CRM scrolls the page to where they were by itself: no script needed. A page with its own slides or tabs can have the open one remembered too: whenever it changes, parent.postMessage({ pcrmPage: 'state', state: '2' }, '*') (a short text), and on the document event pcrm:restore show event.detail.state again (event.detail.y is the scroll position, set right after the event). To have the page's address remember something, so a shared link opens it too (an open section, a tab): parent.postMessage({ pcrmPage: 'param', name: 'pricing', value: 'open' }, '*') puts ?pricing=open in the address, an empty value takes it off, and on load read it from new URLSearchParams(location.search). Lowercase names; draft, preview and tracking params (utm_...) cannot be set.

## Search engines and link previews
At /p/page/<slug> the CRM puts the page's title, description, canonical address and preview image in the address's own <head>, so search engines and link previews (Slack, LinkedIn, iMessage) see them. They come from meta_title, meta_description and og_image (create_landing_page or update_landing_page), else the page's own <title> and <meta name="description">. Set og_image (1200x630, upload_landing_page_asset) on pages that will be shared. Custom domains are not available yet: every page lives on the CRM's address.

## Before you write
- The brand first, in this order: a style guide article in the knowledge base (get_knowledge; look for "style guide", "brand", "landing page"), then the company's published landing pages (list_landing_pages, get_landing_page: copy their colors, fonts, logo address, header and footer), then what the user tells you. get_theme is the CRM app's own colors, not the public brand: use it only when there is nothing else, and say so. Use the real logo from the style guide, an existing page or list_landing_page_assets; never draw a stand-in logo. With no logo at all, set the company name in text and tell the user.
- Say who the company is. Every page shows the company name, what the page is for in the headline, and one clear thing to do on the first screen (the form, the booking widget, one button).
- What the company does: get_knowledge. Use only what is written there or what the user said; no client names, numbers, testimonials or promises ("we reply within a day", "details sent after you register") from your own head.
- A vague request ("a page for our webinar"): build now with what you know and can look up, and ask at most two things you cannot invent (the date and time; the title). Everything else you had to write yourself (agenda, speaker lines, lengths) goes on the page in plain neutral words and is listed in your reply as "I wrote these, please check". Use every fact the user gave: "I'm hosting" means their name (you know who you act for) in the host section, not "your host".
- Forms: list_forms first and reuse a published form that has a key and the fields you need. A form with no key or with empty fields is not usable: do not give it a key or change it without asking; make a new one with create_form instead and say why. A draft form shows in the page's draft (your render, the user's draft link and preview links) with the notice "Draft form: it will accept answers once it is published", so its look can be checked, but it cannot be sent, and on the published page it does not show at all ("This form is not available right now"): tell the user the form takes answers once they let you publish it, and ask for that separately from publishing the page. A form you made and no longer need, or one the user wants deleted: archive_form (ask first; it stops taking answers at once and can be restored in the CRM), and take its embed out of the page.
- Booking: list_booking_pages and embed the published one that fits; do not repeat its length and location above it, the widget shows them.
- Point buttons at what the CRM already has (its booking page, its contact page or form) before an outside address.
- The <title> and meta_title are the same words; set meta_description; no og_image yet is something to mention in your reply.
- Short pages: html and body at least the screen's height (min-height: 100vh, the footer at the bottom), so no blank band shows under the footer on a phone.

## Workflow
1. create_landing_page with a name, slug and the HTML (a draft: only admins can see it).
1b. After each render, an embed that shows "not available", or any 4xx in the report, means that part does not work yet: fix it, or say so plainly at the top of your reply. Never hand over a page whose only button or form is dead without saying it.
2. render_landing_page at each size above (a screenshot, the page height, web fonts loaded, console errors, failed requests, hidden_areas); fix what you find. Google Fonts, CDNs, images and embeds load in it. full_page scrolls through the page first so scroll-reveal content shows; hidden_areas lists big parts that stay invisible. Keep scroll-reveal effects light: content must still show if scripts fail (prefer CSS that starts visible, or add the hiding class from your script). It draws the page on its own, without the CRM page around it, so CRM forms and booking pages show as not available there: check those in the draft_url. save_landing_page_draft takes edits (find and replace, each old_str matching exactly one place) or the whole html.
3. Give the user draft_url to look at (admins, signed in). For someone without a CRM login (a client, a teammate), create_landing_page_preview_link makes an expiring link to the draft; revoke_landing_page_preview_link turns it off.
4. Ask before publish_landing_page: published pages are public. unpublish_landing_page takes a page down; archive_landing_page removes it.

## Other tools
- duplicate_landing_page: a copy of a page's draft as a new draft (variants per client), then edits.
- list_landing_page_versions, get_landing_page_version, restore_landing_page_version: every saved draft and publish is kept (the newest 30 of each); restoring copies a version into the draft.
- get_landing_page_stats: visits and form submissions by day.`;

const WORKFLOW = `# Views in full: building, changing, publishing

A custom view is a page in the CRM built from React (TSX) plus named, read-only SQL queries. It lives in the database (object "views"), so creating or changing one needs no deploy. People open it at /view/#<slug>; admins see every view and its code under /objects/views.

## How to build one
1. Read the other topics you need, all in one call with topics (for example ["runtime", "ui_kit", "design", "sql", "schema"], with object naming the objects the view is about): runtime, ui_kit, styling, design (how to lay out a good view, and the review before handing it over), sql (always), schema (the data), examples (a short list of finished views: open deals report, record page, object table, landing page workspace, kanban board, markdown generator, scored form, dashboard; copy the closest one rather than starting from nothing).
2. Look at existing views with list_views and get_view; match their structure and look.
3. Learn the data: view_guide topic "schema" (object narrows it to one object or several, with dropdown values), or describe_object.
4. Write and test each query with try_view_query until it returns what you expect, fast: under 0.5 s (its answer has ms; topic sql, "Fast queries").
5. create_view (new) or save_view_draft (change) with the code and queries. Both compile the code and check every query, and refuse with a precise error if something is wrong: fix it and save again. For changes, send save_view_draft edits (find and replace: [{"old_str", "new_str"}], each old_str matching exactly one place) instead of the whole source, and set_queries / remove_queries for single queries. Saves answer with a short summary, including publish_state (whether the published version is behind the draft, and by how many saves; someone may publish from the CRM while you work). get_view shows the current draft code; to find old_str without reading all of it, use get_view with search (matching lines with context) or lines [start, end].
6. run_view_query runs a saved draft query. Then give the user the draft_url from create_view / save_view_draft (/view/?draft=1#<slug>) so they can preview it, and ask whether to publish.
6b. render_view draws the draft in a headless browser as you and returns a screenshot and a report: element boxes (with text_cut, overflow and off_right flagged), console errors, failed queries and how long each query took. Check every change with it before giving the user the draft_url, so they see a view that already looks right: at every size in CHECK SIZES below (topic design, Phones), and scrolled with scroll_y for sticky headers. It can click and type (steps found by text or CSS selector) before the screenshot, runs in the time zone of the person viewing (default: yours; pass timezone to check another), and refuses record changes and uploads (it shows real files, read as you). Outside links (openUrl, ExternalLink) open nothing; a clicked one shows its address in the report's navigations. runAutomation calls are refused unless you give automation_answers (canned outputs, nothing runs) or call_automations (read-only ones really run); the report's automation_calls shows the input each call sent.
7. After the user has opened the draft, get_view_runtime_errors lists what went wrong in their browser since the last save: crashes, uncaught errors, console errors and failed queries, with the frame width. Check it after every change the user tries; no errors listed only means nothing failed while someone had it open. You read the text of the reports from your own user's visits; only a Super Admin reads other people's (yours show text_hidden instead), since it can hold records only they may see.
8. publish_view only when the user says to publish. Never publish on your own, even for a small change: publishing replaces what everyone sees. Drafts never affect the published version.
9. Give the view an icon for menus: a Lucide icon name (lucide.dev/icons) such as chart-column, set with create_view or update_view_settings. find_icons searches the names. Admins can also pick one on the view's page.
10. The sidebar: offer to add the view to the user's own menu (get_nav_menus, then update_nav_menu with scope user and their user id, changing nothing else), and do it when they say yes. The default menu, a group's menu or the phone bar only when they ask for those. They can also do it themselves in Settings > Navigation ("Custom view" item). A link to an unpublished view shows to admins only: say so.
11. Audience: leave it at admins unless the request names who it is for. "For my team", "for the reps": set everyone and say so. "For me", or nothing said: admins, and mention that you can open it to everyone. Never switch it to everyone without saying.
12. When they ask to delete a view: archive_view (it can be restored), and take its link out of any menu you added it to.

## What views can and cannot do
- Read data only through the view's own queries (SQL over the view_data schema). Every query runs as the person viewing, with row-level security: they only ever see records their roles let them see, and a query that reads a property their roles hide is refused for them.
- Change data only through the record actions in @pcrm/view (createRecord, updateRecord, associateRecords), which use the viewer's own permissions.
- Upload files and set file properties (uploadFile or <FileInput>, then the ids in createRecord / updateRecord), and show or open files the viewer can open (useFileUrl, <FileImage>, openFile). Topic runtime, "Files".
- Talk to outside services (an AI model, a lookup API, Slack) only through automations: runAutomation(key, input) (topic "outside_services", automations_guide).
- Link to outside web pages (SAM.gov, a partner's site) only with <ExternalLink href> or openUrl(url) (or a plain <a href="https://...">, which the frame hands to openUrl): they open in a new tab, http and https only, and the viewer is asked to confirm the domain unless they said not to ask again for it.
- Code from outside the CRM (a hosted browser SDK, an npm package) only from view script domains a Super Admin allowed, with loadScript(url) or a pinned import from a URL (topic "outside_code"); ask for a domain with request_view_domain.
- No other network access (fetch, XHR, websockets, external scripts, images, fonts or stylesheets are blocked except from allowed view script domains; images must otherwise be data: or blob: URLs, or SVG drawn in JSX), and a view that navigates its own frame to another page is stopped, no imports besides ${VIEW_MODULES.filter((m) => m !== 'react/jsx-runtime').join(', ')} and pinned https:// modules (topic "outside_code"), no localStorage or cookies (the view runs in a sandboxed frame with no origin of its own). Keep state in React, in the address params (useParams / setParams), or, for what a person picks and expects to find again (cards on their dashboard, quick links, a default filter, checklist progress), in useViewSetting.
- Views cannot create objects. Properties and dropdown options can be created, relabeled and archived with the property tools (topic "properties"), but always ask the admin before changing the CRM's setup. Nothing can be deleted through these tools; deletes are done by an admin in the CRM.
- Audience: "admins" (default) or "everyone". Even with "everyone", people only see rows their roles allow.

## Limits
Code up to ${MAX_SOURCE} characters, up to ${MAX_QUERIES} queries per view, ${ROW_CAP} rows per query (the result says truncated: true beyond that), 10 seconds per query.`;

const RUNTIME = `# Runtime

The code is one TSX module. It must \`export default\` the page component. JSX needs no React import. TypeScript is allowed (types are stripped, not checked).

Allowed imports:
- react (hooks: useState, useMemo, useEffect, ...)
- @pcrm/view (data hooks, actions, UI pieces, formatters; see topic ui_kit)
- recharts (charts, version 3)

Anything else fails to save.

## Data hooks (from @pcrm/view)
- useQuery(name, params?, { enabled?, hold? }) returns { data, columns, loading, error, truncated, refresh }.
  - data is an array of row objects (column name to value). Starts as [] while loading.
  - Re-runs when name or params change. { enabled: false } waits, for example until a row is picked.
  - The view stays hidden behind a spinner until its first queries have answered, so the slowest one decides when it opens. { hold: false } lets it show without that query, for example the counts on tabs beside a list. Leave a blank where its number goes until loading is false (never a 0), and let nothing else move or change when it arrives. Never for the list or the numbers the page is about.
  - Numbers (count, sum, numeric columns) arrive as JS numbers; dates as "YYYY-MM-DD"; datetimes as ISO strings; dropdowns as their api_value (single) or arrays (multi).
  - params must match the query's declared params (names and types); unknown params are refused. Missing params are null.
- useParams() returns the address params: /view/#my-view?stage=won gives { stage: 'won' } (strings).
- useMe() returns { id, name, is_admin } of the viewer.
- useViewport() returns { scrollTop, viewportHeight }: how many pixels of the view are scrolled out of sight above, and how tall the visible area is. Visible part of the view: scrollTop to scrollTop + viewportHeight. Use it for infinite scroll (load more when scrollTop + viewportHeight nears the bottom) or anything that depends on what is on screen.
- useDebounced(value, ms = 300) returns value once it has stopped changing for ms (search boxes).
- useDirty(value, resetKey?) returns { dirty, markSaved } for a form's Save button: dirty is true while value (the form's fields, as an object) differs from what it was when the form opened; strings are trimmed, null, undefined and "" count as empty, lists and objects compare by contents. A new resetKey (say the open record's id) makes the current values the new start; markSaved(saved?) does the same after a save that keeps the form open. Use it for every Save (topic design, Forms and saving).
- useView() returns { id, name, slug, draft, crm_url } (crm_url: the CRM's address, https://..., no trailing slash).

## Actions (from @pcrm/view, all return promises)
- openRecord(object, id): opens a record. From a click on a row, a card or a chart it opens the CRM's own side panel beside the view (the record's properties, edited in place, with Open record), and the view's queries run again after an edit there: onRowClick={(r) => openRecord('contacts', r.id)} is all it takes. From a link or a <button> (a SidePanel's Open record) it goes to the record's page. { as: 'panel' } or { as: 'page' } as the third argument picks one; never send a row click to the page unless the user asked for that. Objects whose page is an editor (views, landing pages, forms, booking pages, templates, lists) always open their page.
- navigate(path): goes to a CRM path, e.g. '/objects/contacts' or '/view/#other-view'.
- openUrl(url): opens a web page outside the CRM in a new tab, e.g. openUrl('https://sam.gov/opp/' + row.notice_id + '/view'). Only full http:// and https:// addresses; anything else (javascript:, data:, mailto:, relative paths, addresses with a user name or password) rejects with an Error. The CRM shows "You're leaving the CRM for <domain>" with the full address, unless the viewer ticked "Don't ask again" for that domain before. Resolves with { opened: true } or { opened: false } (the viewer cancelled). Call it only from a click or tap, never on load or after an await: browsers, phones above all, open tabs only straight from the viewer's tap, so a call without one always shows the confirmation. Prefer <ExternalLink> for links. For CRM pages use navigate or openRecord instead; to open one in a new tab (a landing page, a public form) use openUrl(crmUrl('/p/page/' + slug)), which does not ask about leaving the CRM.
- crmUrl(path): the full address of a CRM page, crmUrl('/p/page/launch') is https://<the CRM>/p/page/launch. Views have no address of their own, so build every link to the CRM's pages with it (to show, open or copy).
- copyText(text): puts text on the viewer's clipboard (a link, a generated document); the frame cannot reach the clipboard itself.
- composeEmail(object, id, { to?, subject?, html?, files? }): opens the CRM's own email composer (the record page's Send email) over the view, on that record: the email is saved on it and on the contacts it goes to, the record's contacts are suggested and its files offered. to: addresses to start with (a contact record starts with its own); html: the body; files: up to 20 file ids to attach (uploadFile's answer, a record's file property). Resolves { sent }; nothing is sent until the viewer presses Send, so it is not asked. The viewer needs a connected mailbox (Settings > Mailboxes).
- downloadFile(content, name, type = 'text/plain'): saves a file the view made to the viewer's computer, content a Blob or text, up to 50 MB. With toCsv(rows, [{ header, value: (row) => ... }]) for a CSV export: downloadFile(toCsv(rows, cols), 'trips.csv', 'text/csv'). toCsv quotes cells and escapes a leading = + - @ so spreadsheets never run them.
- downloadQuotePdf(id): saves a quote's PDF (its document template, the file the customer downloads) to the viewer's computer. The quote needs a customer link (public_key) and a status other than draft, else it rejects with why. Resolves { saved, name }.
- printDocument(html, { title? }): the browser's print dialog (where the viewer can also Save as PDF) over HTML the view built: a report, an approval request, a proposal. It is drawn with a plain document style (system font; h1 to h3; tables with lines, td.num right aligned; .muted, .small; .grid of .stat boxes with a <b> number), with no scripts and nothing loaded from outside (images only as data: URLs). Build it with escapeHtml(value) for every value, and markdownToHtml(text) for markdown. title is the suggested PDF name.
- setParams({ key: value }): merges into the address params (undefined or '' removes one). Use it for filters, tabs and the selected item (a picked row, an open detail panel: setParams({ page: row.id })) rather than React state, so links, refreshes and the back button keep them, and render_view can draw that state with params. setParams(next, { push: true }) adds a browser history step: use it for the call that opens a panel or picks a record, so the browser's Back closes the panel instead of leaving the view; leave it out for filters, tabs and closing.
- createRecord(object, properties, associations?), updateRecord(object, id, properties), associateRecords(object, id, toObject, toId): change data with the viewer's permissions. The first time a view changes data, the CRM asks the viewer to allow it; one yes allows that view's changes for everyone from then on (anyone's "Don't allow" refuses only that change). Still call these only from something the viewer clicked, never on load. Property values follow the CRM API (dropdowns take api_values). They reject with an Error whose message explains why (including "The viewer did not allow this change"); show it. Call refresh() on the affected queries afterwards.
- bulkEdit(object, ids) and bulkDelete(object, ids): open the CRM's own Edit all dialog (set one property on every record) and Delete all dialog (archives them) over the given record ids, as on the CRM's tables. The dialog is the viewer's question, so nothing else is asked. Resolve with { updated: n } / { deleted: n }, 0 when cancelled; then refresh() the list (and clear the selection after a delete). Give every Table with row checkboxes these two buttons beside "n selected" (small Button, Delete all with variant="danger"). render_view refuses them.
- editLineItems(object, id): opens the CRM's own line items editor (the record page's Line items +: product search, custom lines, quantities, prices, the record's amount) over the view, for a record with line items (deals, quotes, invoices, carts, orders). Resolves with { saved: true } when the viewer saved lines, { saved: false } when they closed it. It is a change like createRecord (asked the same way); call it from a click, e.g. right after createRecord('quotes', ...) in a "New quote" form, then refresh() the queries that show the record's lines or amount. render_view refuses it.
- addOption(object, property, label, value?), renameOption(object, property, value, label), archiveOption(object, property, value): manage the choices of a dropdown whose options say users may add choices (allow_user_add, like a library's Folder), for folder, tag or category lists people keep themselves. Anyone who may edit the object's records may use them on such a dropdown; on any other dropdown only someone with the Properties permission may, and nobody can change colors, order or other details this way. addOption makes the internal value from the label unless you give one and resolves with { value, label }. Archived choices are no longer offered, but records keep the value: to remove a folder, first updateRecord its records (folder: null; ask first in the view, saying how many move), then archiveOption. Refresh the query that lists the choices afterwards (property_options).
- uploadFile, getFiles, getFileBlob, openFile: files, below.
- useViewSetting(key, fallback): like useState, but remembered on the server for this viewer in this view, on every device: const [cards, setCards, { loading }] = useViewSetting('cards', ['pipeline', 'weighted']). It is fallback until the saved value loads (loading true), saves a moment after the last change, and accepts a function like setState. Keys: 1 to 100 letters, digits, _ . : or -; values: any JSON up to 32 KB; at most 200 keys per viewer per view; setting null removes it. Per person only: never use it for data other people should see (that belongs in records), and nobody else, admins included, can read it. getViewSettings() and setViewSetting(key, value) are the plain calls behind it. Draft and published share the settings. API keys have no user, so it rejects for them. render_view reads your own saved settings and keeps changes for that render only.
- runAutomation(key, input?): runs an automation (automations_guide) as the viewer, limited to the automation's scopes; its settings must have callable.from_views. Resolves with { run_id, status, output, error }, output being what the automation returned. The viewer is asked first, as for record changes, unless the automation is read-only (callable.read_only). Use it for server-side work a view can't do itself: the AI action (ai() inside the automation), outside APIs with stored credentials, several writes in one go. Call it from what the viewer clicks, or, for an interactive one (callable.interactive), from what they type (debounced); never on load.
- loadScript(url, { module? }), useBrowserKey('google_maps') and getBrowserKey(name): outside code from allowed view script domains and the browser keys the CRM keeps (topic "outside_code").

## Files
File properties (type file in describe_object, with max_files when limited) hold an array of file ids, like ["0a1b2c3d4e"]; in queries they are text[] columns. The frame has no network, so the CRM page uploads and reads files for the view, as the viewer.
- uploadFile(fileOrBlob, nameOrOptions?) uploads a File (from <FileInput onFiles>, an <input type="file">, a drop) or a Blob you made (a canvas photo: canvas.toBlob) and resolves with { id, name, mime_type, size_bytes } once it is stored. The second argument is the name (default: the File's own name), or { name?, object?, id?, property?, onProgress?: (fraction) => void }. It is a change like createRecord: the first one asks the viewer to allow the view's changes. Uploading needs Create on files, or, with object, id and property, edit access to that record's file property (and room under max_files): pass them when adding files to an existing record, so people without Create on files can too.
- To attach: createRecord('expenses', { name, receipt: [file.id] }) or updateRecord(object, id, { photos: [...current, file.id] }). The value replaces the property's list, so add to the ids it already has (select the column in a query) and leave out an id to remove that file. At most max_files ids (refused with a message above it). Each new id must be a finished upload the viewer can open, so a view cannot attach someone else's file it was never shown.
- getFiles(ids) resolves with { id, name, mime_type, size_bytes } for the files the viewer can open (others are left out, up to 100): names for a file list.
- useFileUrl(id) returns { url, type, loading, error }: a blob: URL of the file's bytes for <img src>, <video src> or <iframe src> (a PDF), revoked when the component goes away. Files up to 25 MB; larger ones fail with an error, so open them instead. getFileBlob(id) resolves with the Blob itself. Read files only when they are shown (a selected record, a short list), not for hundreds of rows at once.
- openFile(id, { download? }) opens the file in a new tab (images, PDF, video, audio and plain text show in the browser, the rest downloads), or downloads it. Call it from a click; if the browser blocks the tab the CRM asks the viewer to open it.
- render_view refuses uploadFile (listed in not_run) and reads files as you, so FileImage shows real images there.

## Errors and size
- Show query errors (error is an Error or null); the ErrorBox and Table components do this for you.
- If the component throws, the page shows "This view crashed" with the message.
- Crashes, uncaught errors, console.error calls and failed queries are reported to the CRM, and get_view_runtime_errors returns them (only while someone has the view open; console.error is a fine way to report something you want to see, but never put record values in it).

## Scrolling and height
- By default a view is one long page: it scrolls as a whole, with one scroll bar. Do not give the page a fixed height, and do not put lists or tables in scroll areas of their own (two scroll bars).
- A <Table>'s header scrolls up with the page and freezes when it reaches the top of the screen. The kit's <Sticky> does the same for anything else, and so does CSS position: sticky, top: 0. Never pin a header with your own script, transform or useViewport: it trails the scroll.
- CSS trap: an element with overflow (overflow-x: auto for sideways scrolling included) becomes the scroll parent of everything inside it, so position: sticky inside it sticks to that box, not to the page, and headers inside a sideways scroller never stick to the page (<Table> takes care of this for wide tables). For anything else use the kit's <ScrollX header={...}>.
- A frozen header or column moves exactly with its content in every direction, never a moment later. Never write code that reads a scroller's scrollTop or scrollLeft and moves a header to match (transform, left, or setting the header's own scrollLeft): the browser draws the scrolled rows first and the header catches up, which people see as a jittery, offset header. Use <Table>, <Kanban> or <ScrollX>, which draw both in one step, or plain position: sticky.
- For a view that should fill the screen and scroll itself (a board with pinned column headers, a map, a split pane), add \`export const frame = 'fill'\` next to the default export. Lay it out with height: 100vh and let one part of it scroll.`;

const UI_KIT = `# UI kit (@pcrm/view)

Use these instead of building your own, so views look like the rest of the CRM.

## Built-in components, and when to copy one
The data table (<Table>), the board (<Kanban>) and the record side panel (openRecord from a row or card click; <SidePanel> for one with your own content) are built in. Always start from them: frozen headers, sorting, phones, dragging and later fixes come with them, in every view at once.
1. What people usually ask to change is a prop: columns, order, labels, widths, formats, what a cell or card shows (render, renderCard), sorting, colors, height. Use the prop.
2. Something small around it: style and className.
3. Something specific that no prop covers (another sort arrow, two header rows, cards drawn in another structure): copy the component into the view and change the copy there. view_guide topic "examples" with example "component_table" or "component_kanban" gives the code, made to be pasted in. For a panel, build one with <SidePanel> (example deals_report). Tell the user that this view now has its own copy, which no longer gets the CRM's improvements.
Never go to step 3 for something a prop does, never write a table or board from nothing, and never override the kit's own v- classes with CSS: they change between versions.

Every component below also takes style and className, added to its own (style={{ minWidth: 220 }}), so adjust a kit piece rather than rebuilding it.

Types you can import for your own maps and props (types are stripped, not checked): BadgeTone ('primary'|'money'|'danger'|'warning'|'muted'), StatTone ('money'|'danger'|'muted'), ButtonVariant ('primary'|'danger'), Align, Column<Row>, QueryState<Row>, Viewport, Styled. E.g. import { Badge, type BadgeTone } from '@pcrm/view'; const toneFor: Record<string, BadgeTone> = { won: 'money', lost: 'danger' }.

## Layout
- <Page title subtitle actions>children</Page>: the page frame with padding (24px top and bottom, 32px gutters at the sides, 16px all round on phones; the CRM's view tools button sits in the top right of that gutter). Use one per view, as the root.
- <Grid columns={2|3|4} gap={12}>: side-by-side cells; one column on phones.
- <Stack gap={12}>, <Row gap={8} align="center" wrap>: vertical and horizontal groups.
- <Card title subtitle actions>children</Card>: a white box with a border and shadow.
- <ScrollX header={<HeaderRow />} top={0}>body</ScrollX>: a wide area (kanban board, wide table) that scrolls sideways under a header that stays at the top and moves sideways with the body. For a board use <Kanban>. Give the header's columns and the body's columns the same fixed widths (e.g. each column width: 280, flex: none) so they line up.
- <Sticky top={0}>children</Sticky>: stays in view at the top while its parent element scrolls past, then leaves with the parent (column headers of a long board; Table freezes its own header). Give it a background so content passes under it, e.g. style={{ background: 'var(--page-background)' }}.

## Side panels
- <SplitView panel={node or null} panelWidth?>list</SplitView>: the list with the open record's panel beside it (min(520px, 46%) by default); the whole page scrolls and the panel stays in view beside the list, so give SplitView no height. Only in a fill view does the list scroll by itself (give SplitView a height, inside <Page style={{ height: '100vh' }}>). Below 900px the panel covers the screen.
- <SidePanel title badge subtitle onClose onOpenRecord actions footer error onSubmit? submitDisabled? submitWord?>body</SidePanel>: header, a body that scrolls, a footer (error left, footer buttons right). Escape calls onClose. key={id} per record. onSubmit makes it a form with the CRM create panel's keys: Enter moves to the next field (landing on a Select opens its list; after the last field it lands on the footer's primary Button), Shift+Enter moves back up (a new line in a TextArea), Cmd+Enter (Mac) or Ctrl+Enter calls onSubmit unless submitDisabled, Tab from an email or phone box in MultiValueInput opens its label menu, and while there is no error the footer's left side reads "⌘+Enter to <submitWord>" (Ctrl off a Mac; submitWord 'create' for a new record, 'save' by default). Give every Create or Save form panel onSubmit={save} and submitDisabled={the primary button's disabled}.
- <FieldGrid><Field label hint? wide? required?>input</Field></FieldGrid>: form fields two to a row, one below 520px; inputs fill their field.
Topic design, "Side panels for adding and editing", says when and how.

## Previews
- <HtmlPreview html={text} height={560} /> or <HtmlPreview landingPage={slug} draft />: views cannot show other pages, so the CRM draws the preview over the box this keeps. html is drawn as it is without running scripts (an email body, a document, generated HTML; images, styles and fonts load only from data: URLs, the CRM's own public file links and allowed view script domains (topic outside_code), so other outside images stay blank). landingPage draws that landing page through its own page, scripts and all, as visitors see it (draft: the draft, which only admins can open). It is clipped to what is on screen and hidden while something of the view (a menu, a dialog, a side panel on a phone) covers it. render_view draws html previews and shows landing pages as a labelled box (check those with render_landing_page).

## The record page's Emails and Texts tabs
- <RecordTabs object="contacts" id={row.id} tabs="sms" />: the CRM's own Emails and Texts tabs for one record, exactly as on its record page: the Gmail-like inbox with threads, unread dots, search, reply, forward, writing and comments; the text conversation with sending, pictures, voice notes, emojis, delivery states, its animations and scrolling, and new messages as they come in. Use it whenever someone asks for emails, texts, SMS, messages or a conversation in a view, on a record or beside a list. Never rebuild them with queries, HtmlPreview or bubbles of your own. No query is needed.
  - tabs: "emails", "sms" or a list. One draws only that tab's content, to go under the view's own Tabs; a list (default ["emails", "sms"]) also draws the record page's tab strip with its counts. object: contacts, or any object whose record page has the tab (companies, deals, tickets, ...: SMS then shows its contacts' texts, with a switcher). id: the record's id.
  - Size: directly inside a SidePanel (not in a Stack or Card in it) it fills the panel under what is above it, and only its content scrolls: the best place for it, in a fill view. Anywhere else it is 560px tall; pass height, or style={{ flex: 1, minHeight: 360, height: 'auto' }} in a flex column of a fill view. Give it at least 320px of width and 360px of height. Never put it in a Card or a box with padding of its own: it draws its own frames.
  - hidden={true} keeps it but out of sight. Show and hide the Emails one with hidden instead of removing it, so an email being written survives a look at another tab. (Unsent texts are kept either way.)
  - onCounts={(c) => ...}: { emails, sms }, how many the record has, at first and whenever they change; for the count of the view's own Tabs. One RecordTabs on the page is enough for both, also while it is hidden.
  - A contact's side panel with tabs of its own. The open tab is kept in the address, so coming back from a record the viewer opened finds it (and the email that was open) again:
    const { tab = 'about' } = useParams(); const [counts, setCounts] = useState({});
    const close = () => setParams({ id: '', tab: '' });
    <SidePanel key={c.id} title={c.name} onClose={close} onOpenRecord={() => openRecord('contacts', c.id)}>
      <Tabs look="record" value={tab} onChange={(tab) => setParams({ tab })} tabs={[{ key: 'about', label: 'Properties' }, { key: 'emails', label: 'Emails', count: counts.emails }, { key: 'sms', label: 'SMS', count: counts.sms }]} />
      {tab === 'about' && <PropertyList>...</PropertyList>}
      <RecordTabs object="contacts" id={c.id} tabs="emails" hidden={tab !== 'emails'} onCounts={setCounts} />
      {tab === 'sms' && <RecordTabs object="contacts" id={c.id} tabs="sms" />}
    </SidePanel>
  - The CRM draws it over the box, with the viewer's own session and permissions: the view's code cannot read, style or send the messages, and the viewer is not asked to allow changes. It is hidden while something of the view (a menu, a dialog) covers it, so do not open menus over it. At most 4 on a page at once. A mailbox and texting are set up as for the record page (Settings > Mailboxes, Settings > Text messages); without them it says so.
  - render_view shows a labelled box where it goes (previews: kind "record_tabs"): check its place and size there, and tell the user that the messages show when they open the view.

## Data display
- <Stat label value hint tone="money"|"danger"|"muted" />: a KPI tile (a card of its own). tone colors the value: money is green (#1e7a4c), danger red (#b42318), muted grey; no tone is the normal text color. Use tone="money" for money amounts.
- <Table columns rows loading error onRowClick selected empty maxHeight sortable sort defaultSort onSortChange stickyHeader picked onPickedChange freezeFirst cards cardFields />
  - The page scrolls, not the table, and the header row freezes when it reaches the top of the screen, also when the columns are wider than the screen (they then scroll sideways): add no height, overflow or sticky CSS for it. maxHeight, or a fill view whose layout gives the table a height, makes it scroll in its own frame instead, header frozen there; only for a page that asks for it. Clicking any column header sorts by it: ascending, descending, then back to the query's order, with an arrow on the sorted column. Keep both on for record lists; do not wrap a Table in Sticky. stickyHeader={false} or sortable={false} turn them off (a short summary table, say). Sorting is in the browser over the rows it has, empty values always last; numbers, dates and text sort as such. For a column drawn with render whose shown text differs from row[key], give sortValue: (row) => value, or sortable: false. defaultSort={{ key: 'created_at', direction: 'desc' }} starts sorted; sort plus onSortChange make it controlled, to keep the sort in address params.
  - To match the CRM's own table for an object (/objects/<object>), read get_object_list_config: its columns in order with labels and widths, and the sorts. get_object_create_form gives the native "Create" form's fields in order, for a create panel that matches it.
  - columns: [{ key, label, align?: 'left'|'right'|'center', width?, format?, render?: (row) => node, wrap?, card?, hideOnMobile?, sortable?, sortValue?: (row) => value }]. format shows row[key] the CRM's way, and sorting still uses the raw value: 'datetime' (Nov 24, 2026, 7:20 PM), 'date' (Nov 24, 2026), 'phone' (+1 888-234-5678), 'email', 'number', 'money' (row[key + '_currency'] or USD), 'percent' (0.25 is 25%). For 'email' and 'phone' also select <name>__all: the cell then adds a muted "+2" when there are more, like the CRM's tables. Use format instead of render for these. Cells stay on one line, cut with ... past 320px, like the CRM's tables; wrap: true lets a column's text wrap (notes, descriptions).
  - Dragging over cells selects them and Cmd/Ctrl+C copies them as tab-separated text, ready for a spreadsheet, like the CRM's table (shift-click extends; Escape clears). A drag does not fire onRowClick; a plain click does. Formatted columns copy as shown, emails and phones copy every entry; rendered columns copy their visible text. Nothing to add for it.
  - On phones (below 720px wide) the table becomes one card per row, as the CRM's tables do: the first column as the title, then the next cardFields (default 5) columns that have a value as label and value lines (first_name and last_name are left out, emails and phones list every entry). A Sort button above the cards lists the sortable columns (the headers' sort, since cards have no headers). With row checkboxes, the cards get a Select button above them (and a long press picks a card), as in the CRM's list: then tapping a card picks it, with Select all and Done (Done clears the selection); before that, a tap is onRowClick. card: false leaves a column out of the cards; cards={false} keeps the table, and then hideOnMobile: true leaves a column out below 720px. In a fill view whose list scrolls inside the page (SplitView), the header row only stays on screen if the table's own frame is the scroller: give .v-split-main overflow hidden and a column layout, the .v-table-wrap flex 1 and overflow auto, and its th position sticky (see the object_table example), as the CRM's own lists do. cardsBarIn={element}: draws that Select and Sort line inside element instead (a div in the view's own toolbar, kept with useState and a ref callback: ref={setEl}), so it shares a row with the search and stays put while the cards scroll; give the div display: contents so the buttons sit in the toolbar's row.
  - Empty values show "--", and so does a render that returns null (return null when there is nothing, so cards skip the line). Right-aligned columns use tabular figures.
  - onRowClick makes rows clickable: a row click opens a side panel, by default the CRM's own with openRecord(object, row.id), or your SidePanel when the view needs its own fields or tabs. selected(row) highlights one. Rows are keyed by row.id when present, so select an id column.
  - On its own the table sits in a bordered frame with rounded corners, like the CRM's tables; directly in a Card it runs to the card's edges. The first column stays put when the table scrolls sideways (freezeFirst={false} turns that off).
  - Row checkboxes: picked (an array of row ids) and onPickedChange={setPicked} add the CRM's checkbox column with a pick-all box in the header, frozen with the first column. Never draw your own checkbox column. Picking rows must do something: show "n selected" with Edit all and Delete all (bulkEdit, bulkDelete) and Clear, as the object_table example does; leave the checkboxes out when the view has nothing to do with a selection.
- <Kanban columns cards columnOf renderCard onMove? canMove? onCardClick? selected? amountOf? formatTotal? loading error empty emptyColumn more? columnWidth? />: a board that scrolls inside its own frame, its column headers frozen, in every view.
  - columns: [{ key, label, color?, count?, total?, note?, muted?, locked? }], in order, for example a dropdown's options from property_options. count and total are the whole column's, from an aggregate query, when only some cards are loaded (it then says "Showing 50 of 1,234"; more(column) adds something under that); left out, the cards given are counted. locked: nothing can be dropped there.
  - cards: rows with a text id, already in order. columnOf={(d) => d.stage}. renderCard={(d) => node} draws the inside; the kit draws the box.
  - onMove={(d, to) => updateRecord('deals', d.id, { stage: to })} makes cards drag. Return the promise: the card moves at once, and goes back with the error shown if it fails. Refresh the queries after it. canMove(card) false keeps one in place. Dragging does not work on phones, so the panel a card opens must let people change the same field (openRecord's does).
  - onCardClick={(d) => openRecord('deals', d.id, { as: 'panel' })}: the whole card, Enter and Space too; a drag is not a click. selected(card) outlines one.
  - amountOf(card) keeps the columns' totals right while a move is saved; formatTotal(total) writes them. columnWidth: 272 by default.
  - The board is as tall as the room left on the screen. useFitHeight(ref, true) gives that height (a number, or undefined at first) for a box of your own that must scroll both ways, as the component_kanban copy does.
  - Cap the cards per column in SQL (row_number() over (partition by stage order by ...) <= 50): a board of thousands is slow and unreadable.
- <Badge tone="primary"|"money"|"danger"|"warning"|"muted">text</Badge>: a pill tinted with that color (warning is orange, #b54708).
- <Tabs tabs={[{ key, label, count? }]} value onChange look? />: count shows as a small number after the label (left out when 0); look="record" spaces them like the record page's tabs. Every tab keeps its size when selected; do not add a font-weight, padding or border to the selected one.
- <Loading label? />, <Empty>text</Empty>, <ErrorBox error={errOrString} />
- <RecordLink object id>text</RecordLink>: a link that opens a record.
- <ExternalLink href="https://sam.gov/...">text</ExternalLink>: a link to a web page outside the CRM, opened in a new tab through openUrl (http and https only; the viewer confirms the domain). Without children it shows the address. Use it for directories of outside sites, solicitation links and record fields holding a URL. A plain <a href="https://..."> also works (the frame hands it to openUrl) but ExternalLink is styled like the CRM's links. Never use target or window.open: the frame cannot open windows itself.

## Inputs
Sizes: Button, TextInput, DateInput and Select are 34px tall (30px on phones), or 28px with small, so controls of the same size line up in a Row or in Page actions (which takes inputs as well as buttons: <Page actions={<><TextInput small .../><Button small>Send</Button></>}>). Mix sizes only on purpose. Text is 14px (12px small).

- <TextInput value onChange={(v) => ...} placeholder type="text"|"search"|"number" debounce={300} small />: type="search" draws the CRM's table search box (magnifier, grey until focused, x to clear, 300px wide); use it for every search box. With debounce (ms), the box updates as you type but onChange waits until typing stops; use it when onChange sets params or runs a query. type="date" draws DateInput.
- <DateInput value onChange={(v) => ...} withTime? small />: the CRM's date picker, the same calendar as record pages and every other date in the CRM. Use it for every date and datetime (date and datetime properties, filters, ranges). value and onChange use "YYYY-MM-DD", or "YYYY-MM-DDTHH:MM" in the viewer's local time with withTime; "" is no date. Widen or narrow it with style like TextInput. Never write <input type="date">, "datetime-local", "month" or "week" in a view: saving refuses it.
- <TextArea value onChange={(v) => ...} placeholder rows={4} snippets? />: several lines of text (notes, messages). Typing # in any textarea a view draws offers the viewer's snippets (saved text such as #welcome_email, kept in Settings > Snippets) when the view's "Allow snippets" setting is on (the default; update_view_settings allow_snippets). Snippet merge fields about a record ({{r.first_name|there}}) use their fallback in views. snippets={false} (or data-snippets="off" on a raw textarea) turns it off for one box, for code or ids.
- <Markdown text={row.content} />: markdown drawn as formatted text (headings, bold, italics, strike, lists, tables, quotes, rules, code, links), the CRM's own renderer, built as elements, never as HTML, so record text and AI answers are safe to show. Links open through openUrl (the viewer confirms the site). Use it to show every markdown property (display: markdown in describe_object and the schema topic) and any markdown an automation returns; never write your own markdown parser or set innerHTML. Where people also edit the text, give a small Rendered / Code switch: Markdown to read, a TextArea (snippets={false}) to edit. style and className as on other pieces.
- <CodeBlock code={text} lang="sql" wrap? maxHeight? />: code (SQL, HTML, JSON, a script, a log) with line numbers, VS Code style folding and a copy button in its top right corner. lang is 'html', 'js' (also JSON and CSS), 'sql' or 'text' (the default), or a file name or extension ('page.html', 'json'). wrap wraps long lines (default: they scroll sideways); maxHeight caps the height (default 520px, then it scrolls). Use it wherever a view shows code or raw data; never a bare <pre>. Code fences in <Markdown> are drawn the same way. style and className as on other pieces.
- <PropertyList> of <PropertyField label description? type value options? readOnly? onSave={(v) => ...} />: a record's fields drawn like its record page's About card: the label (pass the property's description from describe_object as description, shown when hovering the label, as on the record page), the value under it (14px), Edit and Copy on hover, a lock when readOnly; a click opens the editor in place, one field at a time, behaving exactly like the record page: on a computer a one-value field has no buttons (Enter or a click outside saves, Escape cancels), a dropdown saves on pick, and an email or phone list has Cancel and Save on its Add line; on a phone every field has Cancel and Save on its label line and taps outside do nothing (Save disabled until changed). type: text | longtext | number | email | phone | dropdown | date | datetime; email and phone take the <name>__all list and show every entry with its label on the right; dropdown takes options [{ value, label }] (owners too). onSave gets the value to store (null for empty): save it with updateRecord, then refresh() the queries; a thrown error shows under the box. This is the default look for an existing record in a side panel (each field saves on its own, so the panel has no footer); keep FieldGrid and Field with a Save footer for a new record's Create form.
- <MultiValueInput type="email"|"phone" value={row.email__all} onChange={(list) => ...} />: the record page's editor for an email or phone property's whole list: a row per address or number with its label (Work, Personal, Cell, Landline or custom), a star to make one the primary (the first, which the CRM sends to), remove, and + Add. value is the <name>__all list from the query; onChange gets the new list ([{ value, label? }]); save it as the property (updateRecord(object, id, { email: list }), null when empty). Use it for email and phone fields in every edit form and side panel, so people see and keep every entry; show them read-only as every entry too (formatPhone for numbers). It keeps its own rows: give it a key when the record changes.
- <PhoneInput value onChange={(v) => ...} small />: the CRM's phone box, for a number of a phone property (type phone in describe_object, get_object_create_form and the schema topic; saving one number as a string adds it at the top of the list). A country picker (flag) beside the number; when the viewer leaves it, the number is checked and shown formatted (+1 888-234-5678 ext9), or a message under it says why it is not valid. onChange gets the value to save. Never use a TextInput for a phone property. PhoneInput is one number (a filter, a quick field); to edit a phone property use MultiValueInput.
- <Select value onChange options={[{ value, label }]} placeholder? small openOnMount? />: the CRM's dropdown. openOnMount opens its list as soon as it shows (a dropdown that appears because the viewer tapped to edit it, so one tap opens the list; PropertyField does this itself). It opens a menu-style list like every other dropdown in the CRM (a check beside the current choice, a search box from 11 choices, arrow keys, Enter and Escape), never the browser's own list. onChange gets the picked value as a string. Widen it with style={{ minWidth: 200 }}. Never write a raw <select> in a view: use Select for every single choice.
- <Button variant="primary"|"danger" small disabled title ariaLabel onClick>text</Button> (title: a tooltip; ariaLabel: the screen reader text, needed on icon-only buttons)

## Filters
- <AdvancedFilters fields value onChange placeholder? />: the CRM tables' "Filters" panel, HubSpot style: "+ Add filter" opens a property picker (search, field type), conditions sit in groups ("Group 1", "Group 2"; every condition in a group must match, any group can match), each with its property, operator and value; text conditions have a "Case sensitive" switch, off by default. value is a list of groups ([{ filters: [{ property, operator, value?, values?, case_sensitive? }] }], the search API's filter_groups); keep it in state or in a view setting (useViewSetting) so it survives a reload. Use it for open-ended filtering of a list; keep Select or TextInput type="search" for one or two fixed filters.
- fields: from useObjectFields(object, { only? }) ({ fields, loading, error }: the object's properties the viewer may see, as filter fields), or written by hand: [{ key, label, type: 'text'|'number'|'date'|'datetime'|'dropdown'|'email'|'phone', options?: [{ value, label }], multi? }]. key is the row's column name, so select columns named like the properties (or list fields for your query's own column names).
- filterRows(rows, value, fields) keeps the rows that match (half-made conditions are ignored); matchesFilters(row, value, fields) tests one. Filtering is in the browser over the rows the query returned, so make the query return the whole set (or enough of it; say so when it is truncated). Email and phone conditions look at every entry when the query selects <name>__all. completeGroups(value, fields) drops half-made conditions, countFilters(value) counts conditions (for a "Filters (3)" button) and describeFilter(filter, field) words one ("Stage is any of Won or Lost").
- Example: const { fields } = useObjectFields('deals', { only: ['name', 'stage', 'amount', 'close_date'] }); const [groups, setGroups] = useViewSetting('filters', []); const shown = filterRows(deals.data, groups, fields); then <Card title="Filters"><AdvancedFilters fields={fields} value={groups} onChange={setGroups} placeholder="Search deal properties" /></Card> beside or above the Table of shown.

## Files
- <FileInput onUpload={(files) => ...} accept="image/*,.pdf" multiple capture="environment" label hint compact small disabled object id property />: a dashed drop zone with a button that opens the file picker (compact: the button alone). On phones, capture opens the camera ("environment" the back camera, "user" the front; true is the back one) and the default label becomes "Take photo"; without capture phones offer camera, photos and files. With onUpload the picked or dropped files are uploaded as the viewer (with a progress bar) and onUpload gets [{ id, name, mime_type, size_bytes }] to put in a file property; with onFiles={(files: File[]) => ...} instead it hands over the File objects and uploads nothing (to check or preview first, then uploadFile). accept also filters dropped files; multiple false keeps the first. object, id and property: the record the files are for, as in uploadFile. Errors (refused, too many files) show under it.
- <FileImage id alt fit="cover"|"contain" width height />: an uploaded image (read through the CRM as a blob: URL; a grey box while loading). A file that is not an image shows as a link that opens it. Give width and height (e.g. 96 x 96 thumbnails with fit="cover").
- <FileLink id download?>text</FileLink>: a link that opens (or downloads) a file.
- formatBytes(n): 1.2 MB.
Example, a receipt on an expense: <FileInput accept="image/*,.pdf" capture="environment" onUpload={async ([f]) => { await updateRecord('expenses', row.id, { receipt: [f.id] }); refresh(); }} /> and {row.receipt?.[0] && <FileImage id={row.receipt[0]} width={120} height={120} />}.

## Formatters
- formatNumber(v, decimals?), formatMoney(v, currency = 'USD'), formatPercent(fraction, decimals = 0) (0.25 gives 25%)
- formatDate(v) gives Nov 24, 2026 and formatDateTime(v) gives Nov 24, 2026, 7:20 PM, in the viewer's own locale and time zone (their browser's), as in the rest of the CRM. formatMonth(v) gives Jul 2026 for "2026-07" (or a date in that month). formatRelative(v) gives "just now", "5 minutes ago" or "in 3 days", and the date once it is more than a week away. formatCompact(v) gives short numbers for chart axes (1500 as 1.5K, 38000 as 38K). formatPhone(v) gives +1 888-234-5678 ext9 for a stored number; never show phone numbers unformatted. Datetimes arrive as UTC; do not shift them yourself. render_view says which zone it drew in.
- chartColors: 8 series colors, in order: [0] the tenant's primary color (var(--primary), cobalt #2445b8 by default), [1] green #0e9f6e, [2] orange #d97706, [3] violet #7c3aed, [4] pink #db2777, [5] cyan #0891b2, [6] lime #65a30d, [7] slate #64748b. Pick by index, or use any CSS color string.

## Charts (recharts)
Wrap charts in <ResponsiveContainer width="100%" height={240}>. Typical: BarChart / LineChart / AreaChart / PieChart with XAxis, YAxis, Tooltip, CartesianGrid (strokeDasharray="3 3", vertical={false}). Use fill={chartColors[i]}, fontSize={12} on axes, radius={[4, 4, 0, 0]} on bars. The kit already colors grid lines and axis text.
The recharts that views import (import { LineChart, XAxis } from 'recharts') is recharts with a few pieces adjusted so every view's charts read the same way:
- XAxis and YAxis with no tickFormatter of their own format ticks the CRM's way: months ("2026-07") as Jul 2026, dates ("2026-07-06", or a datetime at midnight) as Jul 6, 2026, and numbers on a number axis (a YAxis unless it says otherwise) as 1.5K. Give tickFormatter for money and percentages (formatMoney, formatPercent); it wins. A tick whose label repeats the one just before it is left blank, with your formatter or the default. XAxis defaults to interval="preserveStartEnd" and minTickGap={16}; your own values win.
- Line and Area are always straight: type linear, or a step type (step, stepBefore, stepAfter) you choose. Smoothed types (monotone, natural, basis and the rest) are replaced with linear.
- LineChart and AreaChart fill gaps: when the XAxis dataKey holds dates at a steady step (months like "2026-07", weeks on one weekday, or days where at least two neighbors are a day apart; midnight datetimes count), the missing steps are added with null values, so the line breaks there instead of joining across, and lone points get a dot. At most 400 rows are added; other x values are left alone. You do not need to fill missing months yourself.
- fillDateGaps(rows, key) from '@pcrm/view' does the same filling for other charts (a BarChart) and tables: it returns the rows with the missing dates added (number values null), or the rows as they were when key is not steady dates.`;

const STYLING = `# Styling

- The CRM's look: Inter font, 14px text, white cards with 10px radius, subtle shadows, cobalt primary (tenants can change colors). The kit components already follow it; prefer them over custom CSS.
- Colors come from CSS variables set to the tenant's theme: var(--primary), var(--text), var(--muted-text), var(--border), var(--surface) (light grey panels, table headers), var(--page-background), var(--money) (green for amounts), var(--danger). Never hard-code brand colors; use these.
- Spacing: 4, 8, 12, 16, 20, 24 px. Radius: var(--radius-sm) 4px, var(--radius) 6px, var(--radius-lg) 10px.
- Classes you can use: muted (secondary text), small (12px), figures (tabular numbers).
- Inline styles are fine (style={{ ... }}). There is no Tailwind and no external CSS.
- Writing: sentence case labels ("Open deals", not "Open Deals" or "OPEN DEALS"); short titles; say what a number covers in a subtitle ("Last 12 months, by close date").
- Money: format with formatMoney and the record's currency. Never add raw amounts in different currencies together: convert them in SQL with convert_currency (topic sql) and format the total in the base currency, or group by currency.
- Dates: YYYY-MM-DD; datetimes YYYY-MM-DD HH:MM.
- Empty values: "--" (Table does this). Loading and errors: always handle both.
- Phones: every view must look right on phones unless the person building it said it is desktop only. Grid becomes one column below 720px; keep tables to the columns that matter. Rules and the sizes to check: topic design, Phones.
- How to lay out a view and choose charts, tables and states: topic design.`;

const DESIGN = `# Design

A view should look like part of the CRM and answer one job quickly. These rules turn that into choices; the kit (topic ui_kit) and tokens (topic styling) are how you carry them out.

## Start from the job
- Before writing code, put the view in one sentence: who opens it, what they need to see or decide, and how often. "Sales reps, every morning: which of my deals close this month and which are stuck." The title is that job in a few words ("Deals closing this month"); the subtitle says the scope ("Your open deals, by close date").
- Pick one main shape, two at most:
  - Dashboard: a few numbers to watch, and a trend.
  - Work list: records someone acts on, one by one.
  - Board: records moving through stages (ScrollX in a fill view).
  - Drill-down: a list, and the selected item's details beside or below it (to add or edit records from cards or a list, the side panel in Forms and saving).
  - Tool: a form or button that does something (an automation, record changes).
- If the user asks for "everything about X", ask what they will do with it, or build the work list first.

## Top to bottom
1. Page title and subtitle; filters and actions in Page actions, on the right.
2. Up to 4 Stat tiles in a Grid (columns={4}, or 3): the numbers that answer the job. Each label says what it counts; use hint for scope or a comparison ("of 120 open", "last 30 days").
3. The main chart or table, full width.
4. Supporting cards, two side by side (Grid columns={2}).
- What someone acts on should be visible without scrolling at 1280 by 800.
- One primary Button per screen; the rest are plain or small.
- One Page; never a Card inside a Card; no extra margins around kit pieces (Stack, Row and Grid gaps do the spacing: 12 between cards, 8 inside a row).

## Choosing what shows the data
| Question | Use |
| --- | --- |
| One number that matters | Stat (tone="money" for amounts) |
| How it changes over time | LineChart or AreaChart, time across, weeks or months |
| Which category is biggest | Horizontal BarChart, largest first; over 7 categories, show the top 7 plus "Other", or a table |
| Parts of a whole | Bar or stacked bar; a pie only for 2 to 4 parts |
| Exact values people read or copy | Table |
| Records people act on | Table with onRowClick opening a side panel (openRecord) |
| Records moving through stages | <Kanban> |
- Under 3 data points, show the numbers, not a chart.
- Money in different currencies: convert to the base currency in SQL (convert_currency, topic sql) before adding, and say so in the subtitle ("in USD at today's rates"); otherwise one series per currency. Never add raw amounts.

## Charts
- One message per chart; the card title says it ("Won per month") and the subtitle the scope.
- chartColors in order; the same series keeps the same color everywhere in the view; at most 5 series (group the rest). One series: chartColors[0].
- Bars start at zero. Axes already format months, dates and plain numbers (topic ui_kit, Charts); format money and percentage ticks and every Tooltip with formatMoney, formatNumber or formatPercent (tickFormatter, Tooltip formatter); fontSize={12} on axes; CartesianGrid vertical={false}.
- Lines and areas are straight and break where a date is missing (the kit does both); do not smooth them or join gaps with 0 unless 0 is the real value.
- 200 to 280px tall inside a card; charts side by side get the same height.

## Tables
- 3 to 7 columns. First column: the record's name as a RecordLink. Numbers right-aligned (align: 'right'); dates, phones and emails with format; dropdowns by their __label.
- Status as a Badge with one meaning per tone across the view: money for won or paid, danger for lost or overdue, warning for at risk, primary or none for open. Keep the map in one place (Record<string, BadgeTone>).
- Sort by what matters and say so in the subtitle ("Biggest first"). Limit long lists in SQL and say it ("Top 50 by amount"), or page through them with a param.
- On phones Table rolls into cards by itself: put the name first and order the columns by importance, since cards show the first five that have a value.
- A list that rebuilds a CRM table carries only what was asked for: the title and count, search, the table and Create. Leave out Import or export, column pickers, Active / Archived and inline editing unless asked; those stay on the CRM's own table.

## Filters and selection
- Filters sit in Page actions as small Select and TextInput (search as type="search" with debounce), with a small "Clear" button when any is set. Keep every filter and the selected item in address params (setParams), so links, refreshes and render_view params keep them.
- Say what the filters left: a count in the subtitle or card title ("12 deals").

## Forms and saving
- Save buttons stay disabled (greyed out) until something has actually changed, as everywhere in the CRM. Use useDirty (topic ui_kit): const { dirty, markSaved } = useDirty({ ...fields, file: picked?.name ?? null }, row?.id), then <Button variant="primary" disabled={busy || !dirty} ...>. It compares the current values to the ones the form opened with (strings trimmed; null, undefined and "" all empty; lists and objects by contents), so changing a field back disables Save again. Never hand-roll the comparison.
- A new record's Save enables once its required fields are filled; say which field is missing in the button's title or a hint, not in an error after the click.
- After a save that keeps the form open, call markSaved() (or markSaved(savedValues) if they differ from the screen) so Save greys out again; a new resetKey (another record opened) also starts over. While saving, disable Save and show "Saving…".
- Work that is not a field (an AI draft or evaluation, files picked, parts read from a document) counts as a change when the form would save it.

## Side panels for adding and editing (recommended)
When a view lists records as cards, a board, a list or a Table, clicking one opens it in a side panel beside the list, not in a modal and not by leaving for the record page (the panel's Open record button goes there). The quickest is openRecord(object, id) in the row's or card's click: the CRM's own panel, with nothing to build. Build a panel of your own (below) when it needs chosen fields, tabs, emails or related records. Do the same for New. This is the house style (the defense package's OEM Integrations, Partnerships, Operations and RFP Generator views all work this way; get_view on one of them is a full example).
- The whole card (or board card, or list row) opens the panel, not only an Edit button. Clicks on the card's own buttons and links keep their job: in the card's onClick, skip when (e.target as HTMLElement).closest('button, a, input, textarea, select, label') matches. Keep an Edit button as the keyboard route, or give a plain div card role="button", tabIndex={0} and Enter/Space handling. Board cards stay draggable; a drag does not fire a click.
- The open record lives in an address param (setParams({ edit: row.id }), or edit: 'new' for the New button in Page actions), so links, refreshes and render_view params keep it. Mark the open card (an outline in var(--primary)).
- An existing record's panel shows its fields as <PropertyList> of <PropertyField> (topic ui_kit), like its record page's About card, each edited in place and saved on its own; New opens the Create form below. Ask the user before choosing another look.
- Build it from the kit (topic ui_kit, Side panels): <Page>, then <SplitView panel={open ? <SidePanel .../> : null}> around the list, without frame = 'fill' and without heights: the page scrolls as a whole, so the title and any metric tiles move away and a table's header freezes at the top. SplitView keeps the panel in view beside the list and makes it cover the screen below 900px; SidePanel draws the header (the record's name as typed, its status Badge as badge, a muted line of context as subtitle, Open record and Close), the body that scrolls and the footer, and closes on Escape. Put the fields in <FieldGrid> as <Field label wide?> (two to a row, one below 520px; long text and the name wide).
- The footer holds Cancel plus the primary Save (footer), any error on the left (error). Save follows the rules above (useDirty; disabled until changed and until required fields are filled). Saving closes it (setParams({ edit: '' })) and refreshes the list query. Give the panel key={id or 'new'} so opening another record starts a fresh form.
- A form panel (New, or an edit form with a Save footer) passes onSubmit={save}, submitDisabled={the Save button's disabled} and, for New, submitWord="create", so it has the CRM create panel's keys (Enter and Shift+Enter between fields, Cmd/Ctrl+Enter saves). A panel of PropertyFields (each saved on its own) has no onSubmit.
- New matches the CRM's own Create form for the object (get_object_create_form): title "Create <object>", its fields in that order, and when it gives required_one_of, Create stays disabled until one of those has a value (an email or phone list counts once it has an entry) with its hint as the subtitle (contacts: "Give a name, an email or a phone.").
- The object_table example (view_guide topic examples) is a short, complete one.
- Emails and texts in the panel: tabs with <RecordTabs> (topic ui_kit), the record page's own Emails and Texts tabs.
- Fields the panel does not cover (owner, associations, files) stay on the record page, reached with "Open record".
- Check it with render_view: click a card (click with a selector inside the card, or params edit=<id>), at every CHECK SIZE, plus New with params edit=new.

## Words, numbers and states
- Labels in sentence case and the user's words: property labels and __label columns, never api_names or ids.
- Money with formatMoney and the record's currency; shares with formatPercent; counts with formatNumber; missing values "--".
- Loading: Loading or Table loading, not an empty message while data is still coming.
- Empty: say what is empty and what to do ("No deals close this month. Pick another month above.").
- Errors: ErrorBox with the message, in the card where the data would be.
- Color carries meaning only (money, danger, warning, primary). No decorative colors, gradients, extra shadows, emoji as icons, or font sizes outside the kit (only Stat values are big).

## A click changes only what it is for
When someone clicks something, as little else on the page as possible changes or moves.
- A selected tab, button, chip, card or row is exactly the size it was before: show it with color, background, an underline or an outline. Never a heavier font-weight, a bigger font, more padding, or a border the others lack (give those a transparent one).
- Something that shows only when selected or hovered (a menu button, a check mark, a spinner, a clear button) has its room kept all the time (visibility: hidden, or the same padding), so nothing beside it moves.
- A button keeps its width while it works ("Save" to "Saving..."), and a message or count that appears does not push down what the person is about to click.
- Keep the scroll position, the open panel, the search and the sort. While data refreshes, keep showing the old rows instead of a spinner in their place.

## What people expect without asking
A one-line request ("a dashboard for my deals") leaves these out because the person takes them for granted. Build them in:
- A period on every number about results. "Won", "win rate", "new this..." are for a period (this month by default, with a Select for this quarter, this year, all time), never all-time by silence. Closed or finished records in a list or a board column: the last 30 days by default, never every one ever.
- Something to do with each row or card. Open the record at least (openRecord, which opens the side panel); better, the action the view is about (call, log a call, change the stage, add). A list people only read is half a view.
- Links to the views that go with it. list_views first: when another view does the next step (a "log a call" view next to a list of quiet customers), link to it with crmUrl and pass the record in an address param; read params in your own view (useParams) so others can open it prefilled.
- "Mine" when records have owners: an owner Select with "Mine" (useMe), kept in the address.
- "Today" is the viewer's day: new Date().toLocaleDateString('en-CA') gives it as YYYY-MM-DD in their own time zone. Never new Date().toISOString().slice(0, 10), which is the UTC day and wrong every evening in the Americas. In SQL, pass that day in as a param rather than mixing current_date and now().
- Headline money in whole units ("$328,359"); cents only in rows where they matter.
- Nothing hard-coded that the data knows: stages and pipelines from the options (never one pipeline's value written into the SQL), the base currency from the currencies table (never 'USD' as a fallback), colors from the tokens (never '#fff').
- Search that matches how people type: compare phone numbers on digits only (regexp_replace(phone, '\\D', '', 'g')), names and emails with ilike.
- Views that write: one save does everything or says exactly what is left (create with its associations in the same createRecord call, not create and then associate); wait for the refresh before clearing a "saving" state; a drag needs onDragEnd as well as onDrop so a cancelled drag resets; ask before closing or losing a deal.
- Sized for the screen: a form is at most about 480px wide on desktop, not the whole page; board columns share the width (minmax(220px, 1fr)) when they fit and scroll only when they cannot; on phones a category chart with more than three bars is horizontal so every label shows, and a phone card shows the three or four fields that matter (not email addresses that get cut off).
- Controls once: do not put a stage Select on every card on desktop when the card can be dragged or opened; show it on phones, where there is no dragging.

## Dashboards
"Dashboard" is the most common request, and "make me a dashboard" with nothing else means a sales one: do not ask what it should show. Build it, say what you picked, and offer the other kinds (activity, support, marketing) in the reply.
- list_views first. When a published view already covers the request, say so and offer to extend it; otherwise link to the related views rather than repeating their numbers.
- One period for the whole page: a single Select at the top (this month by default) drives every result number, and each tile says its period in its label ("Won this month"). A number with no period on it (open pipeline) is "now". Never a period switch that changes one card only, and never an all-time number next to a chart of the same thing over a period: the two will disagree.
- One "today" and one set of period bounds, worked out once in the browser (see "Today" above) and passed to every query as params. Never current_date in one query and new Date() in another.
- Won, lost and closed count in a period by close date, and never later than today: a deal marked won with a close date next month is not "won this month". Say in the reply when the data has such records.
- A range has two ends. "Closing in the next 30 days" is from today to today plus 30; what is before today goes in its own "Past close date" number. "Not completed" must keep rows whose status is empty (status is distinct from 'completed', not status <> 'completed').
- Every row goes somewhere: a deal opens the deal; a rep, stage or source row opens the records behind its number (a list in this view filtered by an address param, or another view that takes one).
- "My", "me" and "for me" mean the signed-in user's own records by default, with a switch to everyone when they may see everyone's. "The team", "everyone" or a meeting mean all owners, one row per person, counting records with no owner or a deactivated owner under "No owner" so the rows add up to the total.
- A section with nothing in it says so and gives the next thing: what is coming up (the next 7 days), or one action (add a task). A "my day" page that is four zeros is not finished: look at who has data and check the view as it will look with rows (run the queries with another owner's id).
- "Home screen" or "start page": after the build, offer to make it their start page (update_nav_menu, scope user, landing), not only to publish it.
- On phones: at most five rows per table with a "see all" link, whole currency units in tiles, two tiles per row.

## Phones
Every view must look right on phones as well as on desktop, unless the person building it said it is desktop only (then say so when handing it over).
- CHECK SIZES: render at all of ${CHECK_SIZES_TEXT} before every handover. The tablet sits just above the 720px breakpoint, where Grid columns are still side by side in little room; the small phone is the narrowest common one.
- Grid becomes one column below 720px, except a Grid of only Stat tiles: those stay side by side, smaller (up to 3 a row), so the numbers do not push the list off the first screen. Keep Stat tiles to 4; Table becomes cards; boards scroll sideways with 260 to 300px columns.
- Keep the top of the page short on phones, as the CRM's own list and record pages do, so the records start on the first screen: the title, the count and the page's actions on one row (the main button shortened to "+" with its words in a span hidden below 720px; let the count cut off first), one toolbar row with the search as an icon button on the left (opening the search box when tapped) and Table's Select and Sort on the right, drawn there with Table's cardsBarIn (as the CRM's own list has it) (and stays open while it holds text; the box shows as usual on wider screens), and no stack of full-width cards above the list. The cards scroll with the page, and the next page of records loads as the viewer nears its bottom. The object_table example does all of this.
- An Edit columns (or column picker) control, in a view that has one, never gets a button of its own on phones: by default it is an item in a three dots menu (aria-label "More options") at the right end of the toolbar, after Select and Sort, with the other lesser-used actions such as View archived, as on the CRM's own tables. On wider screens it stays a button.
- No fixed widths wider than a phone: a box's inline minWidth beats the kit's max-width: 100%, so write minWidth: 'min(320px, 100%)', not minWidth: 320. Same for width on anything that is not inside a sideways scroller.
- Compact controls on phones, as in the CRM: no button, dropdown, input, tab or tappable row taller than 30px (the kit's Button, TextInput, Select and search are 30px on phones by themselves, 28px small; do not enlarge them for touch). Quick actions sit in one row of icon and label (28px icon circle), not an icon stacked over its label.
- Rows of buttons, filters and inputs go in Row (it wraps), never a nowrap flex row.
- Long names in narrow spots: let them wrap, or cut them with an ellipsis (overflow hidden, text-overflow ellipsis, minWidth: 0 on the flex child).
- On a phone nothing may push the page sideways: the only sideways scrolling is a ScrollX or a wide table you meant.

## Review before handing it over
Render with render_view and fix what it finds before giving the user the draft_url:
1. At every CHECK SIZE: ${CHECK_SIZES_TEXT} (pass width and height). Long pages: also scrolled (scroll_y), or full_page. Tabs, panels and forms at the phone sizes too, not only the first screen.
2. Drill-downs, tabs and side panels: with params, or click (a card click must open its panel). Compare the boxes before and after a click: the tabs or buttons that were there have the same x, y, w and h.
2b. Anything driven by typing (search, an autocomplete): a click step with type, e.g. {selector: 'input[placeholder="Street"]', type: '51 trolley'}. For an automation, first with automation_answers shaped like the real output (from test_automation) to check the list, then call_automations (read-only ones) to check it end to end. Then click a result and render again to check what it fills in.
3. At every size the report has no text_cut, overflow or off_right (except a sideways scroller you meant), an empty console and no failed_queries.
4. The numbers match what try_view_query returns.
4b. Speed: the report's queries list has the time of each query and no slow_queries, also with the longest period and the busiest person the page can show.
5. The empty state: params that match nothing.
6. Title and subtitle still say exactly what the page covers.
Then tell the user what the view shows, what you checked (including the sizes), and anything you could not check.`;

const SQL = `# SQL queries

queries is an object of named queries:
\`\`\`json
{
  "my_deals": { "sql": "select pc_0012_id as id, name, amount from deals where owner = :me order by amount desc nulls last, pc_0012_id limit :limit", "params": { "limit": "number" } },
  "contact_count": "select count(*) as n from contacts"
}
\`\`\`
A plain string is a query without params. Names: lowercase letters, digits, underscores.
"cache_minutes": 5 beside "sql" (1 to 60) reuses a result of up to 200 rows for that long, for people with the same access and params. After that the first person still gets the old one while a new one is made, up to twice as old. Use it only for slow totals and charts over a lot of records, never for a list people edit or work through: refresh() and changes made in the view do not show until the time is up.

## Fast queries
A CRM can hold a million contacts, and people wait for the queries every time they open the view. try_view_query, run_view_query and render_view say how long each one took (ms). Aim for under 0.5 s with the longest period and the busiest person, and make a slow query faster before reaching for cache_minutes.
- Read the records once. Totals, a chart and a table over the same records are one grouped query that the page adds up in JavaScript, not one query each: with g from "select date_trunc('month', close_date)::date as month, owner, count(*) as deals, sum(amount_base) as value from deals where ... group by 1, 2" the page has the totals, the months and the people. Return sums and counts, and work out averages and percentages from them on the page.
- Pick the records first, then look things up. Filter, sort and limit in a "with p as materialized (select ... order by ... limit 100)" that reads only the object's own columns, then get labels, companies or the last call for those 100. A label or an association looked up before the limit is looked up for every record. To keep the order, repeat the order by at the end: row_number() over (order by ...) before the limit sorts and numbers every record.
- When a lookup decides whether a record belongs on the list (opened an email but had no call since, a deal nobody contacted lately), checking every candidate before showing 100 takes seconds. Use two queries. The list takes the first few hundred that pass the cheap filters, looks up only those, and checks all of them only when that gave too few rows. The exact total is a query of its own, with cache_minutes and useQuery's { hold: false }, so the rows show at once and the number follows (it checks every record, so write it the second way below: read each list once); never put count(*) over () in the list, and never show a guessed or cut off total. Someone's biggest deals with no call to the contact in 30 days, the list:
  "with d as materialized (select pc_0012_id as id, name, amount_base from deals where owner = :owner and stage in (select api_value from property_options where object_type_id = 'pc_0012' and property = 'stage' and not is_closed) order by amount_base desc nulls last, pc_0012_id limit 300), k as materialized (select d.*, (select max(x.started_at) from associations a join associations b on b.object = 'contacts' and b.other_object = 'calls' and b.record_id = a.other_record_id join calls x on x.pc_0030_id = b.other_record_id where a.object = 'deals' and a.other_object = 'contacts' and a.record_id = d.id) as last_call from d) select id, name, amount_base, last_call from k where last_call is null or last_call < now() - interval '30 days' order by amount_base desc nulls last, id limit 100"
  When it gives fewer than 100 rows, run the same query without the limit 300 (a second named query, enabled only then).
  A list that has to check every record anyway (sorted by the looked up date, or filtered by it and sorted by something else) already knows the total: give it back in that same query, "cross join (select count(*) as total, sum(amount_base) as total_value from m) s" beside the 100 rows, where m has every record that counts before the limit. A second query for the total does all that work again at the same moment, and each then takes twice as long. Keep the separate total for when the short list is showing, with enabled.
- Associations, two ways. For up to a few hundred records, start from the records and look up each one (a.record_id = p.id). For thousands (a chart or an exact total over all deals, or everyone's), looking up each one is slow, also when it is written as a join (join associations a on a.record_id = d.id): read each list once instead, in a materialized with, and join them. A list of pairs and the records at its end belong in one with, joined and grouped there (associations join calls ... group by contact): that part then runs on several processors. Filter associations there by object_type_id and other_object_type_id (the codes in describe_object), which is twice as fast as object and other_object. All won revenue by the province of the company:
  "with d as materialized (select pc_0012_id as id, amount_base from deals where stage in (select api_value from property_options where object_type_id = 'pc_0012' and property = 'stage' and is_won)), p as materialized (select record_id as deal_id, min(other_record_id) as company_id from associations where object_type_id = 'pc_0012' and other_object_type_id = 'pc_0011' group by 1), c as materialized (select pc_0011_id as id, address_province from companies) select c.address_province as province, count(*) as deals, sum(d.amount_base) as value from d left join p on p.deal_id = d.id left join c on c.id = p.company_id group by 1"
  The same for "how many have no call since": who was called is one with (associations join calls with started_at > ..., select distinct the contact), then count the contacts where not exists (select 1 from called where called.contact_id = c.id). Two steps away (deals to contacts to calls) is one more list of pairs. Never put a subquery per record in a total, and carry only what it counts: ids, amounts and dates (group by with max(date), not distinct on or array_agg(... order by ...) with subjects and names).
  A list sorted by such a date needs it for every record too: get only max(date) with the ids that way, sort and limit, and then look up the names, labels, type and subject for just those 100. Won deals whose contact we have not emailed for longest:
  "with d as materialized (select pc_0012_id as id, amount_base from deals where stage in (select api_value from property_options where object_type_id = 'pc_0012' and property = 'stage' and is_won)), dc as materialized (select record_id as deal_id, other_record_id as contact_id from associations where object_type_id = 'pc_0012' and other_object_type_id = 'pc_0010'), l as materialized (select a.record_id as contact_id, max(e.sent_at) as last_at from associations a join emails e on e.pc_0031_id = a.other_record_id where a.object_type_id = 'pc_0010' and a.other_object_type_id = 'pc_0031' and e.direction = 'outbound' and e.sent_at <= now() group by 1), k as materialized (select dc.deal_id, max(l.last_at) as last_at from dc join l on l.contact_id = dc.contact_id group by 1), p as materialized (select d.id, d.amount_base, k.last_at from d left join k on k.deal_id = d.id order by k.last_at nulls first, d.amount_base desc nulls last, d.id limit 100) select p.id, x.name, x.owner__label as owner, p.amount_base, p.last_at from p join deals x on x.pc_0012_id = p.id order by p.last_at nulls first, p.amount_base desc nulls last, p.id"
  Its total has the same d, dc, l and k, then select count(*), count(*) filter (where k.last_at is null) and sum(d.amount_base) from d left join k.
- Write filters on plain columns: "(status is null or status = 'completed')", not "coalesce(status, 'completed') = 'completed'", and "stage is distinct from 'lost'". Postgres cannot tell how many records a filter with a function around the column keeps. It then expects a handful and looks up their associations one by one, which made one total 4 times slower (1.7 s instead of 0.4 s).
- Over many records, do as little as possible for each one: group by plain columns, the api_value of a dropdown and date_trunc(...). Labels (join property_options), to_char, json and percentages come after, on the few grouped rows. Reading __dates or other jsonb of every record costs too; use the dropdown's own value where that answers the question.
- Still over 0.5 s after two or three real changes? Then it is the reading itself, usually hundreds of thousands of records. Stop there: open the page on a shorter period (this month, last 12 months), keep the long one as a choice, give that query cache_minutes, and tell the user which choice is slow.
- Newest records of one person in a big object: the sort can read them all. If it is slow, look in the newest 5,000 first and only read the rest when that gives too few: "with near as materialized (select * from (select <columns> from contacts order by created_at desc limit 5000) n where n.owner = :owner order by n.created_at desc limit 100) select * from near where (select count(*) from near) = 100 union all select f.* from (select <the same columns> from contacts where owner = :owner order by created_at desc limit 100) f where (select count(*) from near) < 100".
- When a dropdown changed: <dropdown>__dates or dropdown_dates, not property_history.
- A search with ilike reads every record: wait for 3 characters, debounce it (300 ms) and show that it is searching. When the list is sorted by something other than the name (newest first), find the matches in a with of their own, only the id and what it is sorted by, without order by or limit, and sort and limit in the next one. In one step a search that finds little goes through every record in that order (0.7 s instead of 0.2 s over a million).
  "with m as materialized (select pc_0010_id as id, created_at from contacts where name ilike '%' || :q || '%'), p as materialized (select id, created_at from m order by created_at desc, id limit 100) select p.id, ct.name, ct.phone, ct.owner__label as owner, p.created_at from p join contacts ct on ct.pc_0010_id = p.id order by p.created_at desc, p.id"
- A box that finds one record to pick (whose call is this, which company) must offer the right one first, and the same ones each time. This is the one query where order comes before speed: a limit without its order by is quick because it stops at any 8 matches, and then the right person is missing or a namesake gets picked. Never drop the order to get under 0.5 s; at a million contacts expect about 1 to 2 s, and say so in your reply.
  "with p as materialized (select pc_0010_id as id, name, phone, email from contacts where name ilike '%' || :q || '%' order by (name ilike :q || '%') desc, name, pc_0010_id limit :n) select p.*, (select string_agg(distinct co.name, ', ') from associations a join companies co on co.pc_0011_id = a.other_record_id where a.object = 'contacts' and a.other_object = 'companies' and a.record_id = p.id) as company from p order by (name ilike :q || '%') desc, name, id"
  - Ask for one more than you show (:n = shown + 1). When it comes back, show "More people match" with a Show more button that raises :n: two hundred people can share one full name, so typing more does not always help.
  - Under each name show what tells namesakes apart: company, phone or email.
  - Typed digits search the phone and an @ searches the email, each with a query of its own that is enabled only then. One query over name, phone and email together is several times slower.
  - Nothing found: say so, and say what was searched.
- "Load more" in a long list raises the list query's :limit; the total is a second query with cache_minutes, so more rows never count everything again. Never let the button disappear while there are more (rows are capped at ${ROW_CAP}): then say to narrow the list with a filter.
- An order by before a limit ends with the id, or records that tie change places and drop in and out.

## Rules (checked when saving; the error says what is wrong)
- One SELECT (or WITH ... SELECT). No writes, no semicolons, no comments (-- or /* */), no $ and no E'' strings.
- Read only the view_data schema. Unqualified names resolve there: "from deals" is view_data.deals. Nothing else is readable (no crm, reporting, meta, auth, pg_catalog tables).
- Only these functions: every aggregate (count, sum, avg, min, max, string_agg, array_agg, bool_or, json_agg, percentile_cont, ...) and window function (row_number, rank, lag, lead, ...); every operator (=, <, ||, LIKE, ILIKE, ~, date and interval math, @>, &&, ->, ->>, ...) and cast (::date, ::numeric, ...); and abs, ceil, floor, round, trunc, sign, mod, div, power, sqrt, exp, ln, log, pi, random, width_bucket; length, lower, upper, initcap, trim (btrim, ltrim, rtrim), substr, substring, left, right, replace, translate, concat, concat_ws, split_part, strpos, position, lpad, rpad, repeat, reverse, format, starts_with, regexp_replace, regexp_match, regexp_matches, regexp_split_to_array, string_to_array, array_to_string, md5, to_hex; to_char, to_number, to_date, to_timestamp; now, clock_timestamp, date_trunc, date_part, extract, date_bin, age, isfinite, make_date, make_time, make_timestamp, make_timestamptz, make_interval, justify_days, justify_hours, justify_interval, timezone (AT TIME ZONE); array_length, cardinality, array_position, array_positions, array_remove, array_replace, array_append, array_prepend, array_cat, unnest, generate_series, generate_subscripts; to_json, to_jsonb, row_to_json, json(b)_build_object, json(b)_build_array, json(b)_array_elements(_text), json(b)_each(_text), json(b)_object_keys, json(b)_typeof, json(b)_array_length, json(b)_extract_path(_text), jsonb_strip_nulls; num_nulls, num_nonnulls; similarity, word_similarity; convert_currency and currency_rate (see Money in different currencies). coalesce, nullif, greatest, least, CASE, EXISTS, IN, current_date and current_timestamp are SQL syntax and always fine. Anything else is refused when saving.
- Params are written :name and declared in "params" with a type: ${Object.keys(PARAM_TYPES).join(', ')}. ":name::date" casts as usual. :me is built in: the viewer's user id (text), useful with owner, e.g. "where owner = :me" (single-value owner) or ":me = any(owner)" (multi-value).
- Every query runs as the viewer with row-level security, read-only, 10 seconds at most, at most ${ROW_CAP} rows. Counts and sums therefore cover only what the viewer can see; say so if it matters.
- Never select * : a viewer whose roles hide a property gets an error for any query that reads it, so select only the columns you need.
- Output column names must be unique (alias them: "c.name as company").

## The view_data schema
- One view per object, named after the object's api_name (contacts, companies, deals, tickets, ...), active records only.
- The id column is <object code>_id, e.g. pc_0010_id for contacts (see topic schema). Alias it "as id" for tables and openRecord.
- Base columns on every object: object_type_id, <code>_id, name, created_at, updated_at, merged_ids, record_status.
- Email and phone properties are text (the primary address or number) plus <name>__all, the whole list as jsonb ([{"value", "label"}]); e.g. select ct.email, jsonb_array_length(ct.email__all) from contacts ct.
- Single-value dropdowns are text (the api_value) plus <name>__label (the label). Multi-value dropdowns are text[] plus <name>__label (text[] of labels). Filter on the api_value, show the label.
- owner is a dropdown of user ids (owner__label is the user's name).
- users: the CRM's users (pc_0000_id, name, first_name, last_name, email, status: active or deactivated). For an owner filter that lists everyone, not just people who own something: "select pc_0000_id as id, name from users where status = 'active' order by name". Records can be owned by users who are archived or deactivated, and those are not in that list (or, when archived, not in users at all), so add the owners found on the records: "select pc_0000_id as id, name from users where status = 'active' union select owner, owner__label from deals where owner is not null order by 2".
- How CRM features associate records (meetings with the booking page they were booked on, submissions with forms, lines with their parent, payments and invoices with quotes): see "How it is associated" for that object in topic schema, or how_associated in describe_object. Associations listed as associated_only_by_crm are made only by the feature, so they mean exactly that (every call associated with a booking page was booked through it).
- associations: one row per association, seen from both sides: association_id, label_id, label, object_type_id, record_id, other_object_type_id, other_record_id, side, created_at, object, other_object (the last two are api_names, like 'deals' and 'contacts'). It holds associations between every pair of objects, so always filter both object and other_object; joining contacts on other_record_id without other_object = 'contacts' matches ids of unrelated records. A deal's contacts:
  "select ct.pc_0010_id as id, ct.name from associations a join contacts ct on ct.pc_0010_id = a.other_record_id where a.object = 'deals' and a.other_object = 'contacts' and a.record_id = :deal"
  Contacts per deal, for a list or board (the deals first, then their contacts): "with d as materialized (select pc_0012_id as id, name, close_date from deals where owner = :owner order by close_date desc nulls last, pc_0012_id limit 100) select d.id, d.name, (select string_agg(distinct ct.name, ', ') from associations a join contacts ct on ct.pc_0010_id = a.other_record_id where a.object = 'deals' and a.other_object = 'contacts' and a.record_id = d.id) as contacts from d order by d.close_date desc nulls last, d.id"
  Always join to the other object's view (as above) rather than counting association rows, so hidden records are not counted, and use count(distinct ...) since two records can be associated under more than one label.
- objects, properties, property_options, association_labels, currencies: the CRM's setup. currencies: code, name, symbol, decimals, rate_to_base (1 of this currency in base units), is_base, rate_date, rate_source (manual or provider), rate_manual (pinned by an admin).
- currency_rates: the exchange rate history, one row per day and currency: rate_date, from_code, to_code (the base that day), rate (1 from_code = rate to_code), source (manual or provider), provider, created_at. Order dropdown values by property_options.display_order.
- <dropdown>__dates: when the record's dropdown was set to each value, jsonb kept on the record, so it needs no join. Over hundreds of thousands of records it still costs more than the value the record has now: use it where the question is about when, or ever. Prefer it to property_history for dropdowns: people can correct these dates, and property_history keeps the uncorrected ones. Shape: {"<api_value>": [["<from>", "<to>"], ["<from>"]]}, UTC times, oldest first; the value the record has now has no second item; from is null when not known; a value never set is not there. When a contact first became a customer is "(ct.lifecycle_stage__dates -> 'customer' -> 0 ->> 0)::timestamptz", the last time is "-> -1 ->> 0", ever is "ct.lifecycle_stage__dates ? 'customer'". Dates of imported records start when they were imported. When each of a person's deals entered the stage it is in now:
  "select pc_0012_id as id, name, stage__label as stage, (stage__dates -> stage -> -1 ->> 0)::timestamptz as entered_at from deals where owner = :owner order by entered_at nulls last, pc_0012_id limit 100"
  New customers this month:
  "select count(*) as n from contacts ct where (ct.lifecycle_stage__dates -> 'customer' -> 0 ->> 0)::timestamptz >= date_trunc('month', now())"
- dropdown_dates: the same, one row per period: object, object_type_id, record_id, property, value (api_value), started_at (null = not known), ended_at (null while is_current), is_current. Best for time in stage; always filter object and property. Average days in each deal stage:
  "select s.label, avg(extract(epoch from coalesce(d.ended_at, now()) - d.started_at) / 86400) as days from dropdown_dates d join property_options s on s.object_type_id = d.object_type_id and s.property = d.property and s.api_value = d.value where d.object = 'deals' and d.property = 'stage' and d.started_at is not null group by s.label, s.display_order order by s.display_order"
- property_history: every change to a property, one row per property per write (creating a record writes a row for each value set): object (api_name, like 'deals'), object_type_id, record_id, property (api_name), old_value and new_value (jsonb, as stored: dropdowns are arrays), old_text and new_text (the same as text: a dropdown's first value), changed_at, changed_by (an actor, as created_by), source, history_id (increasing; order by it for ties). Only records the viewer can read, and no properties their roles hide. Always filter object and property, and record_id or changed_at too: it holds every change ever made, so reading it for all records is slow. For properties that are not dropdowns, like who changed a deal's amount this week:
  "select h.record_id, h.old_text, h.new_text, h.changed_at, h.changed_by from property_history h where h.object = 'deals' and h.property = 'amount' and h.changed_at >= now() - interval '7 days' order by h.changed_at desc, h.history_id desc limit 200"
- property_options: object_type_id, property, api_value, label, display_order, record_status, parent_property, parent_values, is_closed, is_won, probability, color. color is the choice's color as #rrggbb (null = none); use it for badges and board columns. Pipeline stages use parent_property to probability: deals.stage has parent_property 'pipeline', each stage lists the pipelines it belongs to in parent_values (empty means every pipeline), and is_closed / is_won / probability say what the stage means. Never hard-code stage values like 'closed_won' for won, lost or open: join property_options instead, so renamed or added stages stay right. Open pipeline:
  "select d.currency, sum(d.amount) as open_amount from deals d join property_options s on s.object_type_id = 'pc_0012' and s.property = 'stage' and s.api_value = d.stage where not s.is_closed group by d.currency"
  Columns for one pipeline: "select api_value, label from property_options where object_type_id = 'pc_0012' and property = 'stage' and record_status = 'active' and (cardinality(parent_values) = 0 or :pipeline = any(parent_values)) order by display_order"
- Property api_names with capitals or dots must be double-quoted: "favorite.color".

## Money in different currencies
Money properties (amount on deals, quotes, invoices, payments, carts, orders) hold the amount in the record's own currency, kept in a currency dropdown (currency_property in describe_object, usually currency). Adding them raw mixes currencies. Convert first:
- Deals, quotes, invoices, orders and carts also have amount_base ("Amount in base currency"): the amount already converted to the base currency at the rate of the record's own date (deals close_date, quotes customer_signed_at, invoices due_date, orders and carts created_at; a day not passed yet, or no date, uses today's rate). For totals on those objects, sum(amount_base) is simplest and matches what the record pages show. It is null when the currency has no rate. Use convert_currency when you need other dates or another target currency.
- convert_currency(amount, from_currency, to_currency default the base, on_date default null): the amount in to_currency, or null when a rate is unknown. With no date it uses today's rates; with a date, the rate that was in effect that day (the latest stored rate on or before it).
- currency_rate(from_currency, to_currency default the base, on_date default null): the rate itself (1 from = rate to).
- The base currency: "select code from currencies where is_base". Format totals with formatMoney(total, base).
- Open pipeline in the base currency at today's rates:
  "select sum(convert_currency(d.amount, d.currency)) as open_amount, count(*) filter (where d.amount is not null and convert_currency(d.amount, d.currency) is null) as unconverted from deals d join property_options s on s.object_type_id = 'pc_0012' and s.property = 'stage' and s.api_value = d.stage where not s.is_closed"
- Won per month at the rate of each deal's close date: "select date_trunc('month', close_date)::date as month, sum(convert_currency(amount, currency, null, close_date)) as won from deals ... group by 1 order by 1"
- A null currency is unknown, not the base: use coalesce(currency, (select code from currencies where is_base)) only if the user says blank means the base.
- Count what could not be converted (no rate yet) and show it ("2 deals in KRW have no rate"), rather than silently leaving them out. Say which rates were used in the subtitle (today's, or the rate of each close date).`;

const PROPERTIES = `# Property tools (admins)

Ask the admin before creating or changing properties: it changes the CRM for everyone. Nothing can be deleted with these tools: archive instead (an admin can delete in Settings > Properties).

- create_property(object, api_name, label, type, description?, options?, dropdown_options?, calc_sql?, calc_output_type?)
- update_property(object, property, label?, description?, options?, calc_sql?, calc_output_type?). The api_name and type never change.
- archive_property / unarchive_property(object, property): archived properties are hidden everywhere and their data is kept. Blocked while a calculation reads it.
- add_dropdown_option(object, property, value, label, display_order?, color?), update_dropdown_option(object, property, value, label?, display_order?, color?), where color is #rrggbb or null for none, archive_dropdown_option / unarchive_dropdown_option(object, property, value). Archived options stay on records that have them but cannot be chosen again.
- test_calculation(object, record_id, calc_sql, calc_output_type): tries a calculation on one record, saves nothing.

## Naming
- api_name: letters, digits, dots, underscores; starts with a letter; at most 63; unique per object; permanent. Prefer lowercase snake_case.
- Reserved: id, object_type_id, name, created_at, updated_at, merged_ids, merged_into_id, record_status, created_by, updated_by, anything starting pc_ or row_, anything containing __.
- Labels: 1 to 63 characters, unique per object, sentence case.
- Option values: letters, digits, dots, underscores, at most 63; unique per property.

## Types and options
- Any type: phi (true or false). Health information such as a date of birth or medical conditions: on a computer the CRM shows the value hidden until someone points at it (phones show it normally). It only changes how the value shows, not who can read it. Set it on properties that hold patient health details; custom views should hide such values too unless the person asks to see them.
- text: single_line, display (plain, url, markdown, json, html, code: a grey monospace box, button: the value is a link (https, http, mailto, tel) shown as a button that opens it), button_label (the button's text, display button only; the property's label when unset), regex, regex_scope (all, ui), json_only, unique, case_insensitive (with unique).
- email: a list of addresses, [{"value": "jane@acme.com", "label": "work"}, {"value": "jane@gmail.com"}]. The first is the primary (the CRM sends to it). label is optional: work, personal or any text up to 40 characters. Addresses are stored lowercase. Option: unique (no two records share any address; contacts' and users' email are unique). Writing a plain string adds that address at the top (it becomes the primary) unless the record already has it; a list replaces the whole list.
- phone: a list of numbers, like email, each checked with Google's libphonenumber and stored as +18882345678ext9. Labels: cell, landline, work or any text. Option: unique.
- number: min, max, decimals (0 to 10), format (formatted, unformatted, currency, percentage), prefix, suffix, currency_code (fixed currency) or currency_property (a dropdown holding the currency).
- dropdown: single_value, allow_user_add, auto_append_users (users as options), default_value (an option value; never empty), parent_property (another single-value dropdown on the same object that this one depends on, like stage on pipeline), color_display (how choice colors show: none (default), dot for a large dot left of the label (single_value only) or pill). A yes/no is a single-value dropdown with options true and false.

## Stage details on options
Dropdown options can carry details, set with add_dropdown_option or update_dropdown_option: parent_values (values of the dropdown's parent_property this option belongs to, e.g. the pipelines a stage is in; empty = all), is_closed, is_won (also makes it closed) and probability (0 to 1, for open options; closed won is always 1 and closed lost always 0, set automatically, and a different value is refused). Settings shows these as Open, Closed won or Closed lost. describe_object shows them where set; views read them from view_data.property_options. Deal stages start with stage under pipeline, closed_won closed and won, closed_lost closed. Ask the admin before changing them: reports and views read them. A dropdown can share an option list (describe_object shared_option_list; list_option_lists shows them): its choices are the same as on every other dropdown on the list, and adding, relabeling, recoloring, reordering, archiving or deleting a choice on one does it on all, so say which other dropdowns a change reaches before making it.
- date (a calendar day), datetime (timezone display option), file (max_files).
- calculation: calc_sql is one SQL expression over the current record r (a row of crm.<object>), output type text, number, date or datetime. It may read crm, reporting and integrations, must return one value per record, and must run in under 1 second. Try it with test_calculation first. Options: display (a text calculation may use button, e.g. a link built from other properties), button_label, format, prefix, suffix, decimals, timezone, currency_code. To convert money, call currency_to_base(amount, currency, on_date) (on_date null or not passed yet: today's rate); such calculations are recalculated when rates change, and their currency_code follows the base currency.`;

const OUTSIDE_SERVICES = `# Outside services

Views have no network access of their own. To reach an outside service (an AI model, a lookup API, Slack, an n8n workflow), write an automation (automations_guide) and call it from the view with runAutomation(key, input). The automation runs on the CRM's server with credentials from Settings > Connections, so there is no CORS to deal with and no secret reaches the browser.

- Its settings need callable.from_views (and audience everyone for non-admins). It runs as the viewer, limited to its scopes.
- callable.read_only: it changes nothing in the CRM (it may still call outside services and ai()). The viewer is then not asked before it runs. Without it, the viewer is asked first, as for record changes.
- callable.interactive (needs read_only): for calls made while the viewer types (address autocomplete, lookups): 120 calls a minute per viewer instead of 30. Still debounce the input (300 ms or so).
- In the view: import { runAutomation } from '@pcrm/view'; then const r = await runAutomation('slack-message', { text }) from a button's onClick (or a debounced input for an interactive one). It resolves with { run_id, status, output, error }: output is what the automation returned. It rejects with an Error whose message says why (the automation failed, the viewer declined, the viewer may not use it). Show the message, and disable the button while it runs. Never call it on load or in an effect.
- Check it without a person: test_automation with the input the view will send, then render_view with automation_answers (canned outputs) or call_automations (read-only ones really run).

## Example
\`\`\`tsx
import { useState } from 'react';
import { Page, Card, Stack, TextInput, Button, ErrorBox, runAutomation } from '@pcrm/view';

export default function SlackNote() {
  const [text, setText] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  async function send() {
    setBusy(true); setError(null); setSent(false);
    try {
      await runAutomation('slack-message', { text });
      setText(''); setSent(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <Page title="Message the team">
      <Card>
        <Stack>
          <TextInput value={text} onChange={setText} placeholder="What should Slack hear?" />
          <Button variant="primary" disabled={busy || !text.trim()} onClick={send}>{busy ? 'Sending…' : 'Send to Slack'}</Button>
          {sent && <span className="muted small">Sent.</span>}
          <ErrorBox error={error} />
        </Stack>
      </Card>
    </Page>
  );
}
\`\`\``;

// How CRM features associate the records they make (all through associations,
// unlabeled unless said). Shown with the object in the schema topic and by
// describe_object. Keep in step with the features (routes/booking.ts,
// forms.ts, payments/fulfil.ts, migrations 0016, 0022, 0028).
export const FEATURE_ASSOCIATIONS: Record<string, string> = {
  booking_pages: 'A meeting booked on a booking page is a calls record (call_type meeting) associated with the page. Only bookings make this association (users cannot add or remove it), so every call associated with a booking page was booked through it; to count bookings per page, count calls associated with it. A cancelled booking keeps its association with call status cancelled. The meeting is also associated with the contact (found or created by the attendee email). The submissions of the page\'s forms are associated with the page and the contact, not with the meeting.',
  calls: 'Meetings booked through a booking page are associated with that page (an association only bookings make), and with the contact. Other calls are associated by people as usual. Activities (calls, emails, texts, notes, tasks, signing requests, form submissions) are never associated with each other.',
  forms: 'Each submission is a form_submissions record associated with its form; only the form makes this association.',
  form_submissions: 'Associated with its form (an association only the form makes), with the contact it filled in, and with the ticket when the form creates tickets.',
  lines: 'A line is associated with at most one product and at most one parent: a deal, quote, invoice, payment, cart, order or custom object record. Archiving or deleting the parent does the same to its lines.',
  payments: 'A payment is associated with the quote or invoice it pays and with that record\'s contacts and companies.',
  invoices: 'A paid quote creates a paid invoice associated with the quote, the payment, and the quote\'s deals, contacts and companies.',
  users: 'Users can be associated only with teams.',
  views: 'Views have no associations.'
};

// ---- dynamic topics ---------------------------------------------------------------

function columnType(p: PropertyDef): string {
  const t = p.type === 'calculation' ? p.calc_output_type ?? 'text' : p.type;
  if (t === 'dropdown') return isSingleValue(p) ? 'text (dropdown, single)' : 'text[] (dropdown, multi)';
  if (t === 'number') return 'numeric';
  if (t === 'datetime') return 'timestamptz';
  if (t === 'file') return 'text[] (file ids)';
  if (t === 'id') return 'text (record ID)';
  if (t === 'id_list') return 'text[]';
  if (t === 'actor') return 'text (who: user:<user id>, api:<key prefix>, system:<what> or public)';
  if (t === 'email') return `text (the primary address) plus ${p.api_name}__all (jsonb list)`;
  if (t === 'phone') return `text (the primary number, +18882345678ext9) plus ${p.api_name}__all (jsonb list)`;
  return t;
}

// Columns every object has: the list of all objects says them once.
const SHARED_COLUMNS = ['name', 'created_at', 'updated_at', 'merged_ids', 'created_by', 'updated_by'];

function describeObject(o: ObjectDef, p: Principal, detailed: boolean): string {
  const seen = o.properties.filter((pr) => pr.record_status === 'active' && pr.api_name !== 'object_type_id' && propertyAccess(p, pr) !== 'hidden');
  const props = detailed ? seen : seen.filter((pr) => pr.api_name !== o.id_column && !SHARED_COLUMNS.includes(pr.api_name));
  const missing = detailed ? [] : SHARED_COLUMNS.filter((name) => !seen.some((pr) => pr.api_name === name));
  const lines = [`## ${o.api_name} (${o.label_plural}, code ${o.object_type_id}, id column ${o.id_column})`];
  if (o.description) lines.push(o.description);
  if (o.aliases.length) lines.push(`Also called: ${o.aliases.join(', ')}`);
  if (FEATURE_ASSOCIATIONS[o.api_name]) lines.push(`How it is associated: ${FEATURE_ASSOCIATIONS[o.api_name]}`);
  if (missing.length) lines.push(`Without: ${missing.join(', ')}`);
  for (const pr of props) {
    let line = `- ${pr.api_name}: ${columnType(pr)}${pr.label !== pr.api_name ? `, "${pr.label}"` : ''}`;
    if (pr.type === 'phone') line += ', phone numbers (use PhoneInput for one)';
    if (pr.type === 'text' && pr.options.display === 'markdown') line += ', markdown (show with Markdown)';
    if (pr.type === 'date') line += ' (edit with DateInput)';
    if (pr.type === 'datetime') line += ' (edit with DateInput withTime)';
    if (pr.type === 'number' && typeof pr.options.currency_property === 'string') line += `, money in the currency held in ${pr.options.currency_property} (convert with convert_currency, topic sql)`;
    else if (pr.type === 'number' && typeof pr.options.currency_code === 'string') line += `, money in ${pr.options.currency_code}`;
    if (pr.type === 'dropdown') {
      line += `, also ${pr.api_name}__label${pr.api_name.length <= 56 ? ` and ${pr.api_name}__dates` : ''}`;
      const opts = pr.dropdown_options.filter((x) => x.record_status === 'active');
      if (pr.options.parent_property) line += `, depends on ${pr.options.parent_property}`;
      const details = (x: (typeof opts)[number]) => [
        x.parent_values.length ? `in ${x.parent_values.join('/')}` : '', x.is_won ? 'won' : x.is_closed ? 'closed' : '',
        x.probability !== null ? `${Math.round(x.probability * 100)}%` : ''
      ].filter(Boolean).join(', ');
      if (detailed && opts.length && !pr.options.auto_append_users) {
        line += `; values: ${opts.slice(0, 40).map((x) => `${x.api_value} (${[x.label, details(x)].filter(Boolean).join('; ')})`).join(', ')}${opts.length > 40 ? ', ...' : ''}`;
      }
      if (pr.options.auto_append_users) line += '; values are user ids';
    }
    if (detailed && pr.description) line += `. ${pr.description}`;
    lines.push(line);
  }
  if (o.associates_with.length) lines.push(`Can be associated with: ${o.associates_with.join(', ')}`);
  return lines.join('\n');
}

// What a query needs to know about an object, without what the overview says
// once for all of them.
function shortObject(o: ObjectDef, p: Principal): string {
  const lines = [`## ${o.api_name} (code ${o.object_type_id}, id ${o.id_column})`];
  if (FEATURE_ASSOCIATIONS[o.api_name]) lines.push(`How it is associated: ${FEATURE_ASSOCIATIONS[o.api_name]}`);
  for (const pr of o.properties) {
    if (pr.record_status !== 'active' || pr.api_name === 'object_type_id' || pr.api_name === o.id_column || SHARED_COLUMNS.includes(pr.api_name) || propertyAccess(p, pr) === 'hidden') continue;
    let line = `- ${pr.api_name}: ${pr.type === 'dropdown' ? (isSingleValue(pr) ? 'dropdown' : 'dropdown, several') : pr.type === 'email' || pr.type === 'phone' ? pr.type : columnType(pr)}`;
    if (pr.options.auto_append_users) line += ' of user ids';
    else if (pr.type === 'dropdown') {
      const opts = pr.dropdown_options.filter((x) => x.record_status === 'active');
      const kind = (x: (typeof opts)[number]) => (x.is_won ? ' (won)' : x.is_closed ? ' (closed)' : '');
      line += `: ${opts.slice(0, SHORT_OPTIONS).map((x) => x.api_value + kind(x)).join(', ')}${opts.length > SHORT_OPTIONS ? `, ... (${opts.length})` : ''}`;
    } else if (typeof pr.options.currency_property === 'string') line += `, money in ${pr.options.currency_property}`;
    else if (pr.description) line += `. ${pr.description.split(/(?<=\.)\s/)[0]!.slice(0, 120)}`;
    lines.push(line);
  }
  return lines.join('\n');
}
const SHORT_OPTIONS = 15;
const MAX_VIEWS_NAMED = 30;

// The quick guide, then the objects asked for and the views people already
// have, which it would otherwise take two more calls to learn.
async function overviewTopic(p: Principal, object?: string): Promise<string> {
  const reg = await getRegistry();
  const readable = reg.objects.filter((o) => o.record_status === 'active' && (!p.permissions || p.permissions.objects.get(o.object_type_id)?.read));
  const names = [...new Set((object ?? '').split(',').map((n) => n.trim()).filter(Boolean))];
  const found = names.map((n) => readable.find((o) => o.api_name === n || o.object_type_id === n));
  const unknown = names.filter((_, i) => !found[i]);
  const views = (await listViews(p)).filter((v) => v.status === 'published');
  const parts = [QUICK_GUIDE, '# The data', 'Every object also has name, created_at, updated_at, created_by, updated_by and merged_ids. Each dropdown also has <name>__label and <name>__dates; each email and phone <name>__all. users: pc_0000_id, name, email, status (active or deactivated).'];
  for (const o of found) if (o) parts.push(shortObject(o, p));
  if (unknown.length) parts.push(`No object you can read is called ${unknown.join(', ')}.`);
  if (!names.length || unknown.length) parts.push(`Objects (call again with topic schema and object for their columns): ${readable.map((o) => `${o.api_name} (${o.object_type_id})`).join(', ')}`);
  if (views.length) parts.push(`# Published views\n${views.slice(0, MAX_VIEWS_NAMED).map((v) => `- ${v.name}: /view/#${v.slug}`).join('\n')}${views.length > MAX_VIEWS_NAMED ? `\n${views.length - MAX_VIEWS_NAMED} more in list_views.` : ''}\nIf one already does this, say so in your reply. No need to read their code.`);
  return parts.join('\n\n');
}

async function schemaTopic(p: Principal, object?: string): Promise<string> {
  const reg = await getRegistry();
  const readable = reg.objects.filter((o) => o.record_status === 'active' && (!p.permissions || p.permissions.objects.get(o.object_type_id)?.read));
  if (object?.includes(',')) {
    const names = [...new Set(object.split(',').map((n) => n.trim()).filter(Boolean))];
    return (await Promise.all(names.map((n) => schemaTopic(p, n)))).join('\n\n');
  }
  if (object) {
    const o = readable.find((x) => x.api_name === object || x.object_type_id === object);
    if (!o) return `No object "${object}" you can read. Objects: ${readable.map((x) => x.api_name).join(', ')}`;
    return `# view_data.${o.api_name}\n\n${describeObject(o, p, true)}`;
  }
  return `# The data (view_data)\n\nEvery object below is a view in view_data with these columns, plus the ones all of them have: the id column (text, the record ID), name (text), created_at and updated_at (timestamptz), merged_ids (text[]), created_by and updated_by (text: user:<user id>, api:<key prefix>, system:<what> or public). Call view_guide with topic "schema" and an object for dropdown values and descriptions. Also: currencies and currency_rates (exchange rates; convert money with convert_currency, topic sql), users, associations, objects, properties, property_options.\n\n${readable.map((o) => describeObject(o, p, false)).join('\n\n')}`;
}

const OUTSIDE_CODE = `# Outside code: hosted scripts and npm packages

A view can use code from outside the CRM, but only from view script domains a Super Admin allowed (Settings > Security > View script domains). Each covers its subdomains, https only. From those domains a view may load scripts, styles, fonts, images and modules and send requests; everything else stays blocked. Scripts from an allowed domain can see the data the view shows, which is the trade the admin accepts.

When to use what:
- Server work with a secret key (an outside API, AI, Google Routes or Places with a server key): an automation, runAutomation (topic "outside_services"). Never put a server key in a view.
- A hosted browser SDK that must run in the viewer's browser: loadScript(url).
- A pure npm library (drag and drop, geometry, dates, CSV, charts beyond recharts): import it by pinned URL.

## Asking for a domain

Before writing code that loads from a domain, call list_view_domains. If it is missing, call request_view_domain (a preset when one fits: google_maps, esm_sh, jsdelivr) with the reason, and pass its message and link to the user. Nothing loads until a Super Admin allows it; save_view_draft answers with warnings while the code loads from a domain that is not allowed. In Strict mode a domain must also be on Settings > Security > Allowed domains.

## loadScript(url, { module? })

From @pcrm/view. Adds a <script> once per address and resolves when it has run; rejects with a message naming the setting when the domain is not allowed. Call it in an effect and keep the result in state; show <Loading /> until it resolves and an <ErrorBox> when it rejects.

## Pinned imports

import { DndContext } from 'https://esm.sh/@dnd-kit/core@6.1.0';
import confetti from 'https://esm.sh/canvas-confetti@1.9.3';

- https only, with an exact version (@1.2.3 or @1.2.3-beta.1): @latest, @1 and ranges are refused when saving. At most 20 per view.
- The domain (esm.sh, cdn.jsdelivr.net) must be an allowed view script domain.
- Prefer esm.sh. Packages that use React must share the view's React (two copies break hooks): on esm.sh the CRM adds ?external=react,react-dom by itself and maps react, react/jsx-runtime, react-dom and react-dom/client to the view's own. jsDelivr bundles its own React, so use it only for packages without React.
- They load before the view starts; a failed import shows "This view could not start" with the reason.

## Browser keys

useBrowserKey('google_maps') (or await getBrowserKey('google_maps')) gives { key, map_id, loading, error }: the browser key and map id from Settings > Google Maps. Browser keys are public by design (Google restricts them by website), so never ask the user for one and never write one into the code. key is null when none is set: say so in the view.

## Limits today

- Views run in a sandboxed frame with no origin of its own: localStorage, cookies and IndexedDB throw. Some SDKs need an origin and fail. Google Maps JavaScript is one of them: it loads, but the map never draws (tested 2026-12-08). Do not build a Google map in a view until the CRM gives views a host of their own (docs/plans/view-outside-code.md, part 1); tell the user so instead.
- render_view loads allowed domains too; a request the frame's policy refuses shows as a console error.`;

async function outsideCodeTopic(): Promise<string> {
  const domains = await viewScriptDomains();
  return `${OUTSIDE_CODE}\n\nAllowed view script domains now: ${domains.length ? domains.join(', ') : 'none'}.`;
}

export async function viewGuide(p: Principal, topic: GuideTopic = 'overview', object?: string, example?: string): Promise<string> {
  switch (topic) {
    case 'overview': return overviewTopic(p, object);
    case 'workflow': return WORKFLOW;
    case 'runtime': return RUNTIME;
    case 'ui_kit': return UI_KIT;
    case 'styling': return STYLING;
    case 'design': return DESIGN;
    case 'sql': return SQL;
    case 'schema': return schemaTopic(p, object);
    case 'properties': return PROPERTIES;
    case 'outside_services': return OUTSIDE_SERVICES;
    case 'outside_code': return outsideCodeTopic();
    case 'examples': return example ? exampleText(example) : examplesCatalog();
    case 'document_templates': return DOCUMENT_TEMPLATES;
    case 'landing_pages': return LANDING_PAGES;
  }
}
