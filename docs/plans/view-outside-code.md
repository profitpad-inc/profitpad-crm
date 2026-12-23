# Views: their own host, allowed script domains and CDN imports

Design, written 2026-12-08. Parts 2 and 3 built 2026-12-08 (migration 0206, `api/src/view-outside-code.ts`; see "Built" at the end); part 1 not built.

## Why

Custom views should be able to grow into large tools (the Sales Blitz route planner from the Fairbank sales site is the first example) without the CRM's maintainer adding code for each one. Every CRM has its own admins building views through their AI, so whatever opens views up has to be something each CRM's admin controls, not a component the maintainer writes per outside service.

Today two limits stop that:

1. **Fixed imports.** A view may import only `react`, `@pcrm/view` and `recharts` (`VIEW_MODULES`, `api/src/views.ts:17`, enforced at `api/src/views.ts:196` and again in the frame's `require`, `web/src/view-runtime/main.tsx:33`). Even pure libraries that never touch the network (dnd-kit, d3, turf, date-fns) are out.
2. **No outside code or network in the browser.** The frame's CSP is `connect-src 'none'` and allows only its own script by hash plus `'unsafe-eval'` for the view's module (`web/vite.frame.config.ts:35-39`). Hosted browser SDKs (Google Maps JavaScript, Mapbox, Stripe Elements, players, schedulers) cannot load.

Server-side calls are not a problem: automations can already reach any outside API with stored credentials (`docs/automations.md`, "Credentials"). This design is only about code that has to run in the viewer's browser.

Three parts, each usable on its own:

- **Part 1, a view host:** views run on a second host name, so they get a real origin (storage, cookies, SDKs that need an origin).
- **Part 2, allowed script domains:** each CRM's admin lists domains a view may load scripts from and talk to.
- **Part 3, imports from a CDN:** views import npm packages by pinned URL from an allowed domain.

## How views run today

- The page (`web/src/pages/CustomView.tsx:840-858`) frames `view-frame/index.html` with `sandbox="allow-scripts"`, so the frame has an opaque origin: no `localStorage`, no cookies, no network.
- Data and actions go through a `postMessage` bridge. The parent sends with target `'*'` (`CustomView.tsx:407`) and checks `e.source` on what comes back (`CustomView.tsx:721`). The frame learns the parent's origin from the first message (`web/src/view-runtime/bridge.ts:85`).
- The frame's CSP is a `<meta>` tag baked in at build time (`web/vite.frame.config.ts:50`), the same for every CRM.
- The renderer (`render_view`) loads the frame from `VIEW_FRAME_URL` (`deploy/install/docker-compose.yml:175`).
- Landing pages already have the "own host" idea: with `PAGES_URL` set their sandbox also gets `allow-same-origin`, never on the CRM's own host (`api/src/landing-pages.ts:18-25`, `:275`, `:671-684`). `PAGES_URL` is not in the install's compose file or `docs/self-hosting.md`, so installs made with `install.sh` do not have it today.

## Part 1: a view host

### What it is

An optional `VIEWS_URL` (for example `https://views.crm.example.com`). When set, the CRM frames views from that host with `sandbox="allow-scripts allow-same-origin"`. The frame then has a real origin of its own: `localStorage`, cookies and SDKs that need an origin work. When it is not set, views run exactly as today.

### Not the landing page host

Views must not share `PAGES_URL`. An origin is the whole host, not a path, so anything on one host shares `localStorage` and cookies. Landing pages are public and run third-party embeds (chat widgets, analytics tags); on a shared host those scripts could read whatever views keep in storage. So it is two hosts: `PAGES_URL` for landing pages, `VIEWS_URL` for views. (This corrects an earlier suggestion in conversation that one host could serve both.)

### Setup for each install

- `install.sh` asks for the view host name as an optional step (one DNS record pointing at the server), writes `VIEWS_URL`, and Caddy gets the certificate on its own.
- Caddy gets a second site block for that host that serves only the view frame and its assets. Everything else on that host answers 404, so neither the CRM app nor the API is reachable there.
- `docs/self-hosting.md`, `SETUP_WITH_AI.md` and `get_setup_status` gain the step.

### Security

- **Session cookie:** over https it is `__Host-` prefixed, Secure, `Path=/`, no `Domain` (`api/src/auth.ts:105-114`), so the browser never sends it to the view host and the view host can never set it.
- **Writes from the view host:** a session-cookie write must come from the CRM's own origin or `CORS_ORIGINS`, else it is refused (`api/src/auth.ts:229-236`). `VIEWS_URL` must never be added to `CORS_ORIGINS`; the API should refuse to start if it is.
- **Reads from the view host:** CORS only answers the CRM's own origins (`api/src/server.ts:107`, `:137-139`), so a script on the view host cannot read API answers. API JSON is `nosniff` with `default-src 'none'` (`server.ts:155-166`).
- **The bridge:** with a real origin on each side, both ends name each other. The parent posts to the view host's origin instead of `'*'`; the frame accepts messages only from the CRM's UI origin, which the frame is told when it is served (Part 2's frame page). The existing `e.source` checks stay.
- **Views share one origin with each other.** Every view of a CRM runs on the same host, so one view can read what another view put in `localStorage`. Views are all written by that CRM's own admins, but their audiences differ. The guide tells view builders to keep only UI state there (panel widths, last filters), never record data. A host per view would avoid this but needs wildcard DNS and certificates; not worth it for v1.
- **Never on the CRM's own host.** `allow-same-origin` is added only when the frame's host differs from the UI's host, the same rule landing pages use.

### Referrer and API keys

Browser keys such as Google's Maps key are restricted by referrer. The API sends `referrer-policy: no-referrer` on everything it serves (`api/src/server.ts:168`), so the frame page must send `strict-origin-when-cross-origin` instead, and the key must list the view host. Settings > Google Maps should say so next to the browser key once `VIEWS_URL` is set.

## Part 2: allowed script domains

### The setting

Settings > Security > View script domains: a list of domains views may load code from and connect to, kept per CRM in a new table (say `auth.view_script_domains`: domain, note, added_by, added_at). Domain names only, checked with the same `SOURCE_DOMAIN_RE` as Strict mode (`api/src/strict-mode.ts:149`), each allowing the domain and its subdomains over https (`cspSources`, `strict-mode.ts:155`).

- Adding one needs the security permission and a recent sign-in, like connections.
- **Presets** for common services, so nobody has to know the list. "Google Maps" adds the domains the CRM's own app policy already uses for the territory map: `googleapis.com`, `gstatic.com`, `google.com`, `ggpht.com`, `googleusercontent.com` (`web/vite.config.ts:43-44`).
- **Strict mode:** a domain must also be on Strict mode's allowed domains (`outboundDomains`), so the health CRM's data-protection list stays the one place outbound traffic is approved.
- The page lists which views use each domain (found when a draft is saved), so an admin can see what removing one would break.

### How the frame gets the policy

A `<meta>` CSP and a header CSP both apply and the stricter one wins, so per-CRM domains cannot be added while the baked `<meta>` tag stays. The frame page is instead served by the API, the way the landing page shell already is (`PAGE_SHELL_URL`, `api/src/landing-pages.ts:581-586`): the API fetches the built frame from the web container, drops the `<meta>` CSP and sends the policy as a header:

- `script-src` the frame's own hash, `'unsafe-eval'`, plus the allowed domains, `blob:` and `'wasm-unsafe-eval'` when any domain is allowed (Google Maps needs both for its workers and label renderer, per the comment at `web/vite.config.ts:20-23`).
- `connect-src`, `img-src`, `style-src`, `font-src`, `frame-src`: the allowed domains (plus today's `data:` and `blob:` where they apply). `worker-src 'self' blob:`.
- With no domains allowed, the policy is today's, byte for byte.
- The renderer loads the frame through the same route, so `render_view` sees what viewers see.

### What views get

- `loadScript(url)` in `@pcrm/view`: adds a `<script>` and resolves when it loads, and rejects with a clear message when the domain is not allowed ("maps.googleapis.com is not an allowed view script domain. An admin can add it in Settings > Security > View script domains."). A plain `<script>` added by hand also works; the helper is for the message.
- `useBrowserKey(name)` in `@pcrm/view`: the browser keys the CRM already keeps for its own pages (for now `google_maps`, the browser key and map id from Settings > Google Maps that `TerritoryMap.tsx` reads), so a view never has a key pasted into its code. Browser keys are public by design; server keys stay in Settings > Connections and are only used from automations.
- The view guide gets a topic, "outside_code": when to use an allowed domain versus an automation, the shared-origin rule from Part 1, keys, and a worked Google Maps example.

### For the AI building views

- An MCP tool `request_view_domain(domain, reason)` that does what `request_connection` does: it records the request and answers with a link to the setting plus a sentence to pass on. The AI cannot add a domain itself.
- `save_view_draft` warns (not refuses) when the source names an `https://` host that is not allowed, so the AI asks for it before the viewer hits it.
- `render_view` reports blocked loads (the CSP violation) as their own issue.

### Security

An allowed script runs inside the same sandbox as the view. It cannot reach the CRM's cookies, session or API (Part 1, "Security"). What it can do is see everything the view shows and send it to its own servers. That is the trade the admin makes when allowing a domain, and the setting says so in plain words: "Scripts from this domain can see the data in any view that loads them."

## Part 3: imports from a CDN

### The syntax

```tsx
import { DndContext } from 'https://esm.sh/@dnd-kit/core@6.1.0';
```

- Only `https://` URLs on an allowed script domain (Part 2), with an exact version (`@1.2.3`). Ranges, `latest` and unversioned URLs are refused when the draft is saved.
- The CDN is the admin's choice: no CDN is allowed by default. `esm.sh` and `cdn.jsdelivr.net` serve npm packages as ES modules.

### How it loads

The compiled view is CommonJS with a synchronous `require` (`api/src/views.ts:175-197`, `web/src/view-runtime/main.tsx:30-41`). The compiler collects URL imports into a list sent with the code; the frame `await import(url)`s each one before running the module and puts the results in `MODULES`, so `require(url)` finds them.

### One React

A package that imports `react` must get the frame's React, or hooks break with two copies. With esm.sh, URLs need `?external=react,react-dom`, and the frame provides `react` through an import map that points at a `blob:` module re-exporting the frame's own React. The compiler can add the `external` parameter itself for esm.sh URLs. **Needs a spike:** import maps must be in place before the first module import, and the CSP has to allow them; not tried.

### Pinning and vendoring

Dynamic `import()` cannot carry an integrity hash, so a pinned URL trusts the CDN to keep serving the same bytes. Phase 2 removes that: on publish, the API fetches each import once, stores the bytes with their hash, and serves them from the view host (or the CRM) instead of the CDN. That also keeps views working through a CDN outage and in Strict mode without allowing the CDN at view time.

## Google Maps in views: two routes (not built, not decided; written 2026-12-23)

Where it stands: Part 2 lets a view load Google's script and read the browser key, but the map never draws, because the view's frame has no origin (see "Test" below). It came up again with the NPS surveys view (`scripts/sample-views/nps-surveys.tsx`), whose Places tab is bars by province or state instead of the map on Fairbank Sales' NPS page.

**Route A, a map piece in the kit, drawn by the CRM page.** `<RecordTabs>` and `<HtmlPreview>` already work this way: the frame keeps an empty box and reports where it is (`pcrm:preview`, `pcrm:preview-boxes` in `web/src/view-runtime/protocol.ts`), and the CRM page draws over it (`PreviewLayer` in `web/src/pages/CustomView.tsx`). The CRM page has a real origin, already runs Google Maps for the territory map, and its content security policy allows Google.
- In a view: `<GoogleMap points={[{ id, lat, lng, color, label, size? }]} onPointClick={(id) => ...} height={360} />`. The view sends data, never code or HTML, so labels are drawn as text.
- To build: a `map` kind of preview content, checked and size-limited like the others in `previewContent`; a component that draws it, with `loadGoogle` moved out of `web/src/pages/TerritoryMap.tsx` and shared; clicks sent back to the frame; nearby points grouped, as on the Fairbank page; the view guide (`ui_kit`, `outside_code`); a labelled box in `render_view` (`api/src/render.ts`), as for RecordTabs.
- Good: no DNS, certificate or setup per install; the same key and website list as the territory map; every CRM with a browser key gets it with a release.
- Limits: only what the piece offers (points and clicks at first). Menus of the view that open over the map hide it, as for RecordTabs. It uses paid map loads, so the sandbox's limits need a look.

**Route B, the view host (Part 1).** A view then runs Google's own code and can do anything the SDK can: routes, drawing, custom layers, and other SDKs that need an origin. It costs a host name, DNS and certificate per install, and the security work in Part 1.

**Recommended:** B, since the goal is letting views run outside code without the maintainer adding each service (see "Why"), and it covers the NPS map too. First test that Google accepts the browser key from the view host (see "Open questions"). A is the smaller job if only maps are ever needed.

**Either route needs coordinates.** Contacts and companies hold an address but no latitude and longitude, and a view cannot read the zip table the territories use (`auth.zip_reference`). Decide first: read-only coordinates for views from the postal code, or the address looked up once and kept. The sample contacts have a city and province but no postal code, so the seed script needs one too.

**Without Google:** province and state outlines built into the view as SVG, colored by score. It works today with no key, but has no streets or zooming. Natural Earth's outlines are public domain (`ne_50m_admin_1_states_provinces.geojson`, 2.3 MB before shrinking; a view's code is limited to 200,000 characters).

## How Sales Blitz would use this

- Part 2 with the Google Maps preset, `useBrowserKey('google_maps')` and `loadScript` for the map, pins, dots and drive line, all with Google's own code.
- Part 1, since Google Maps JavaScript does not draw without an origin (tested 2026-12-08, see "Test" below).
- Automations (no change needed) for Google Routes, Places and the coordinate write-back, with keys in Settings > Connections.
- Part 3 optional (a drag and drop library for reordering rows).
- The rest of what Sales Blitz needs from the CRM (coordinates on companies, sales figures, a saved routes object, manager role) is separate from this design.

## Test: Google Maps in a frame with and without an origin (2026-12-08)

A local test page framed the same Maps page (Part 2's proposed CSP as a `<meta>` tag, Google's domains allowed, a map with a marker and a polyline) four ways, in the desktop app's browser pane (Chromium). No API key was used: Google then draws its "For development purposes only" map and a "This page can't load Google Maps correctly" box, but the map itself still draws, which is enough to compare the frames.

| Frame | Origin | localStorage | Map |
|---|---|---|---|
| A: no sandbox (control) | the page's own | works | drew (`idle`, `tilesloaded`, 52 tiles) |
| B: `sandbox="allow-scripts"`, today's view frame | opaque (`null`) | throws SecurityError | **never drew**: the script loaded and `new Map()` ran, then nothing, no event and no error, checked again after about 30 seconds |
| B2: the same frame as B plus `allow-same-origin` | the page's own | works | drew (52 tiles) |
| C: another host (`views.localhost`) with `allow-scripts allow-same-origin`, Part 1 | its own | works | drew (49 tiles) |

So **Google Maps JavaScript needs an origin: Part 1 is required for any view that shows a Google map.** B and B2 differ only in `allow-same-origin`. Allowing the script domains (Part 2) alone is not enough, and the failure is silent, so `render_view` and the guide should say so.

Limits of the test:
- B was loaded as `srcdoc`, not from a URL: in the browser pane, a sandboxed frame with an opaque origin never ran when loaded from the local server (`127.0.0.1`), while `srcdoc` did. That looks like the browser keeping opaque-origin frames off loopback addresses, which would not happen on a real host. Not looked into further.
- No real key, so Google's referrer check of a browser key from the view host is still untested.
- Chromium only.

## Build order

1. **Part 2** first: the frame served by the API with a header CSP, the setting, presets, `loadScript`, `useBrowserKey`, `request_view_domain`, renderer and guide. It is useful on its own for scripts that need no storage.
2. **Spike (done 2026-12-08):** Google Maps JavaScript does not draw in today's opaque frame (see "Test" above), so Part 1 is needed for maps.
3. **Part 1:** `VIEWS_URL`, install and Caddy, sandbox flag, bridge origins, referrer policy, setup docs.
4. **Part 3:** URL imports, the import map for React.
5. **Part 3 phase 2:** vendoring on publish.

## Open questions

- Answered 2026-12-08: Google Maps JavaScript does not draw in a frame with an opaque origin (see "Test" above).
- Whether Google's referrer check for browser keys passes from the view host with `strict-origin-when-cross-origin`. Unverified.
- Whether views shared across audiences on one origin (Part 1, "Security") is acceptable, or a host per view is worth wildcard DNS.
- The import map approach for one React (Part 3). Unverified.
- Whether `request_view_domain` should notify the CRM's admins (email or the CRM's own notifications) or only give the AI a link to pass on.
- Whether a view should declare what it needs (`export const needs = ['origin', 'maps.googleapis.com']`) so the CRM can show "this view needs the view host" instead of a broken map.

## Built (2026-12-08): parts 2 and 3

Differences from the design above:
- Adding and removing domains is for Super Admins with a recent sign-in, like the rest of Settings > Security (no separate security permission exists).
- A URL import from a domain that is not allowed is a warning when saving (`save_view_draft` answers with `warnings`), not a refusal, so the AI can save, ask for the domain and wait. The form (https, exact version, at most 20) is still refused.
- `GET /v1/view-frame` needs no sign-in: the frame holds no data, and its policy only names domains. Its `frame-ancestors` are `'self'` and the CRM's own addresses.
- The MCP also has `list_view_domains`. The kit has `getBrowserKey(name)` next to `useBrowserKey(name)`; the key comes from `GET /v1/view-browser-keys/google_maps` (any signed-in user).
- Not built: the view host (part 1), vendoring imports on publish (part 3 phase 2), a view declaring what it needs, notifying admins of requests.

Checked: API typecheck and tests (new `view-outside-code.test.ts`), web build, `db/test-local.sh`. Then in headless Chrome (Playwright) against a local CRM (API, Vite, the `db/test-local.sh` cluster, a test admin), 2026-12-08:
- The Reporting view drew its live numbers through `/v1/view-frame`, with no console errors; the frame answers with the header policy, no `<meta>` policy and no `x-frame-options`.
- A test view importing `https://esm.sh/use-debounce@10.0.4` (a React hook) and `https://esm.sh/canvas-confetti@1.9.3` (default import): the hook worked across a click (count and debounced count both 1), so **the import map gives esm.sh packages the view's React** (Part 3 "One React" works in Chrome).
- `loadScript` from an allowed domain (cdn.jsdelivr.net) loaded; from unpkg.com it was refused with the Settings message, and loaded right after unpkg.com was allowed in Settings.
- `useBrowserKey('google_maps')` answered "none set" (no key in that database).
- Settings > Security > View script domains: presets, Allowed and Requested rows, Used by, Allow through the confirm dialog. Two fixes from this check: the service picker now sits beside its button, and a request's note shows under its domain so the actions fit.
- `requestViewDomains` and `outsideCodeWarnings` against the local database gave the expected answer and warning.

Not checked: the MCP tools over a real MCP connection, `render_view` (no local renderer), Strict mode, Firefox and Safari. The desktop app's browser pane cannot test views locally: it blocks every sandboxed frame from a local address (`ERR_BLOCKED_BY_CLIENT`), the old static frame included.
