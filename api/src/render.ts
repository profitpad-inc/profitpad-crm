import { chromium, type Browser, type BrowserContext, type BrowserContextOptions, type ConsoleMessage } from 'playwright-core';
import { pool } from './db.js';
import { ApiError, badRequest } from './errors.js';
import { requireScope, type Principal } from './auth.js';
import { addRun, opensAfter, ranQueries, type RanQuery, withSpeedAdvice } from './view-speed.js';
import { getViewSettings, loadView, openView, runViewQuery } from './views.js';
import { checkPhone, DEFAULT_REGION, phoneRegions } from './phone.js';
import { CONTENT_MAX_BYTES, fileSummaries, readFileBytes } from './files.js';
import { checkExternalUrl } from './external-url.js';
import { loadSettings as loadAddressSettings } from './address.js';
import { coveredBy, frameCsp, frameParts, loadFrameHtml, urlHost, viewScriptDomains } from './view-outside-code.js';

// render_view (MCP): draws a custom view in a headless Chromium as the
// caller and reports what it looks like: a screenshot, the boxes of the
// elements on screen, and the console errors and failed queries of that
// render, so the AI building a view can check layout without a person.
//
// The browser runs in its own container (deploy/renderer, RENDERER_WS_URL);
// for local work RENDERER_LOCAL=1 launches one here instead. This process
// plays the CRM page's part: it serves the view frame and a host page from a
// made-up origin, answers the frame's bridge calls (queries run as the
// caller, with row-level security), and refuses everything else the page
// asks for, so a view cannot reach the network or change data while rendering.

const ORIGIN = 'https://render.pcrm.invalid';
const HOST_URL = `${ORIGIN}/`;
const FRAME_URL = `${ORIGIN}/view-frame/index.html`;
const MAX_RENDERS = 2;
const SETTLE_MS = 400;
const LOAD_TIMEOUT = 15_000;
const MAX_FULL_HEIGHT = 8000;
const MAX_BOXES = 400;
// a view follows a new screen size at once; what it loads then is waited for
const RESIZE_MS = 150;
// a whole render: this long, and more for each step, up to the most
const RENDER_LIMIT_MS = 60_000;
const STEP_LIMIT_MS = 20_000;
const MAX_RENDER_LIMIT_MS = 180_000;
const MAX_FILE_BYTES = 100 * 1024 ** 2;

// ---- the browser ----------------------------------------------------------------

let browser: Promise<Browser> | null = null;

export function getBrowser(): Promise<Browser> {
  if (browser) return browser;
  const ws = process.env.RENDERER_WS_URL;
  if (!ws && process.env.RENDERER_LOCAL !== '1') {
    throw new ApiError(503, 'render_view is not set up on this server (no renderer: RENDERER_WS_URL)', 'not_configured');
  }
  const started = ws ? chromium.connect(ws, { timeout: 15_000 }) : chromium.launch();
  // only this one: a new browser may already have taken its place
  const mine: Promise<Browser> = started.then((b) => {
    b.on('disconnected', () => forgetBrowser(mine));
    return b;
  });
  browser = mine;
  mine.catch(() => forgetBrowser(mine));
  return mine;
}

function forgetBrowser(which: Promise<Browser>): void {
  if (browser === which) browser = null;
}

// at most max at once; others wait their turn
type Slots = <T>(fn: () => Promise<T>) => Promise<T>;
function slots(max: number): Slots {
  let running = 0;
  const waiting: (() => void)[] = [];
  return async (fn) => {
    if (running >= max) await new Promise<void>((resolve) => waiting.push(resolve));
    else running++;
    try {
      return await fn();
    } finally {
      const next = waiting.shift();
      if (next) next(); // takes over this place
      else running--;
    }
  };
}
// Views, landing pages and templates that someone (mostly the AI) is checking,
// which may take minutes, and apart from them the PDFs customers wait for:
// quotes and signed documents.
const checkSlots = slots(MAX_RENDERS);
export const documentSlots = slots(MAX_RENDERS);

// How long closing a stuck page may take before its browser is given up.
const CLOSE_WAIT_MS = 5_000;

// One drawing in a browser context of its own, in a slot, for at most limitMs.
// The page's own code can hold up any wait on it (a promise that never
// settles, a loop that never ends), so the time is kept here: when it is up,
// the context is closed, whatever still waits on it fails, and the slot goes
// to the next one. A browser that cannot close the context is dropped, and the
// next drawing starts a new one.
export function withContext<T>(
  options: BrowserContextOptions, limitMs: number, run: (context: BrowserContext) => Promise<T>, closeWaitMs = CLOSE_WAIT_MS, slot = checkSlots
): Promise<T> {
  return slot(async () => {
    const using = getBrowser();
    const b = await using;
    let over = false;
    const opened = b.newContext(options);
    const work = opened.then((context) => {
      if (over) throw new Error('the render was stopped');
      return run(context);
    });
    let limit: NodeJS.Timeout | undefined;
    const late = new Promise<never>((_, reject) => {
      limit = setTimeout(() => reject(new ApiError(504, `the page was still busy after ${Math.round(limitMs / 1000)} seconds, so drawing it was stopped`, 'timeout')), limitMs);
    });
    try {
      return await Promise.race([work, late]);
    } finally {
      over = true;
      clearTimeout(limit);
      // after a stop, the work fails on the closed context: nobody waits for it
      work.catch(() => undefined);
      let wait: NodeJS.Timeout | undefined;
      const closed = await Promise.race([
        opened.then((context) => context.close()).then(() => true, () => true),
        new Promise<boolean>((resolve) => { wait = setTimeout(() => resolve(false), closeWaitMs); })
      ]);
      clearTimeout(wait);
      if (!closed) {
        forgetBrowser(using);
        b.close().catch(() => undefined);
      }
    }
  });
}

// The files one drawing reads for the view: one at a time, and at most
// maxBytes together, since each is held in memory whole. A file larger than
// what is left is refused before it is read. stop: no more reads.
export function fileReader<F extends { bytes: Buffer }>(read: (id: string, maxBytes: number) => Promise<F>, maxBytes: number) {
  let left = maxBytes;
  let stopped = false;
  let last: Promise<unknown> = Promise.resolve();
  return {
    read(id: string): Promise<F> {
      const next = last.then(async () => {
        if (stopped) throw new Error('the render has ended');
        if (left <= 0) throw badRequest(`a render reads at most ${Math.round(maxBytes / 1024 ** 2)} MB of files`);
        const file = await read(id, Math.min(CONTENT_MAX_BYTES, left));
        left -= file.bytes.length;
        return file;
      });
      last = next.catch(() => undefined);
      return next;
    },
    stop() { stopped = true; }
  };
}

// ---- the frame's HTML ------------------------------------------------------------

// The built view frame and its policy come from view-outside-code.ts, as the
// CRM serves them (GET /v1/view-frame), so allowed view script domains load
// here too and everything else is still refused.

// The host page: an iframe like the CRM's (sandboxed, opaque origin) and the
// page's side of the bridge (pages/CustomView.tsx), with calls that need the
// server handed to the exposed pcrmCall.
function hostHtml(init: unknown): string {
  const json = JSON.stringify(init).replace(/</g, '\\u003c');
  return `<!doctype html><html><head><meta charset="utf-8">
<style>html,body{margin:0;background:var(--page-background,#fff)}body{position:relative}#f{display:block;width:100%;height:400px;border:0}
.pv{position:absolute;z-index:1;border:0;border-radius:6px;background:#fff;box-sizing:border-box}
.pv-page{display:grid;place-items:center;padding:16px;text-align:center;font:13px/1.4 sans-serif;color:#555;background:#f4f5f7;border:1px dashed #b8bec8}</style>
</head><body><iframe id="f" sandbox="allow-scripts" src="${FRAME_URL}"></iframe><script>
const INIT = ${json};
const f = document.getElementById('f');
const st = { ready: false, pending: 0, last: Date.now(), fill: false, long: false, params: INIT.params };
const send = (m) => f.contentWindow.postMessage(m, '*');
// HtmlPreview boxes, drawn over the frame as the CRM page does (CustomView.tsx).
// Nothing loads from the network here, so html is drawn (images stay blank)
// and a landing page or a record's tabs (RecordTabs) show as a labelled box.
const previews = new Map();
function drawPreview(id) {
  const p = previews.get(id);
  if (!p) return;
  if (!p.el) {
    if (p.content.html !== undefined) {
      p.el = document.createElement('iframe');
      p.el.setAttribute('sandbox', '');
      p.el.srcdoc = p.content.html;
    } else {
      p.el = document.createElement('div');
      p.el.className = 'pv-page';
      if (p.content.record) p.el.textContent = 'Record tabs: ' + p.content.record.tabs.join(', ') + ' of ' + p.content.record.object + ' ' + p.content.record.id + '. The CRM draws its own tabs here for the viewer; render_view shows only where they go.';
      else p.el.textContent = 'Landing page preview: ' + p.content.page.slug + (p.content.page.draft ? ' (draft)' : '') + '. render_view does not draw landing pages; check the page with render_landing_page.';
    }
    p.el.classList.add('pv');
    document.body.appendChild(p.el);
  }
  const b = p.box;
  if (!b || !b.clip) { p.el.style.visibility = 'hidden'; return; }
  const fr = f.getBoundingClientRect();
  const r = b.rect, c = b.clip;
  Object.assign(p.el.style, {
    visibility: 'visible', left: (fr.left + window.scrollX + r.x) + 'px', top: (fr.top + window.scrollY + r.y) + 'px', width: r.w + 'px', height: r.h + 'px',
    clipPath: 'inset(' + (c.y - r.y) + 'px ' + (r.x + r.w - c.x - c.w) + 'px ' + (r.y + r.h - c.y - c.h) + 'px ' + (c.x - r.x) + 'px)'
  });
}
function viewport() {
  if (!st.fill) send({ type: 'pcrm:viewport', viewport: { scrollTop: Math.max(0, Math.round(window.scrollY - f.offsetTop)), viewportHeight: window.innerHeight } });
}
window.__pcrm = {
  settled: () => st.ready && st.pending === 0 && Date.now() - st.last > ${SETTLE_MS},
  fill: () => st.fill,
  long: () => st.long,
  previews: () => [...previews.values()].map((p) => ({ kind: p.content.html !== undefined ? 'html' : p.content.record ? 'record_tabs' : 'landing_page', ...(p.content.record || {}), ...(p.content.page ? { slug: p.content.page.slug, draft: p.content.page.draft } : {}), shown: !!(p.box && p.box.clip) }))
};
window.addEventListener('scroll', () => { st.last = Date.now(); viewport(); }, { passive: true });
window.addEventListener('message', async (e) => {
  if (e.source !== f.contentWindow || !e.data || typeof e.data !== 'object') return;
  const m = e.data;
  st.last = Date.now();
  if (m.type === 'pcrm:ready') {
    send({ ...INIT.init, params: st.params });
    st.ready = true;
    viewport();
  } else if (m.type === 'pcrm:preview') {
    const old = previews.get(m.id);
    if (old && old.el) old.el.remove();
    const c = m.content;
    const ok = c && (typeof c.html === 'string' || (c.page && typeof c.page.slug === 'string') || (c.record && typeof c.record.id === 'string' && Array.isArray(c.record.tabs)));
    if (!ok) previews.delete(m.id);
    else if (old || previews.size < 10) { previews.set(m.id, { content: c, box: old ? old.box : null, el: null }); drawPreview(m.id); }
  } else if (m.type === 'pcrm:preview-boxes') {
    for (const [id, p] of previews) { p.box = (m.boxes || []).find((b) => b && b.id === id) || null; drawPreview(id); }
  } else if (m.type === 'pcrm:height') {
    if (!st.fill) f.style.height = Math.max(200, Math.min(Number(m.height) || 0, 100000)) + 'px';
  } else if (m.type === 'pcrm:mode') {
    st.fill = m.fill === true;
    st.long = m.long === true;
    if (st.fill) f.style.height = window.innerHeight + 'px';
  } else if (m.type === 'pcrm:error' || m.type === 'pcrm:report') {
    window.pcrmEvent(m);
  } else if (m.type === 'pcrm:call') {
    st.pending++;
    try {
      if (m.method === 'setParams') {
        const next = { ...st.params };
        for (const [k, v] of Object.entries((m.args && m.args[0]) || {})) {
          if (v === undefined || v === null || v === '') delete next[k]; else next[k] = String(v);
        }
        st.params = next;
        send({ type: 'pcrm:reply', id: m.id, ok: true, value: null });
        send({ type: 'pcrm:params', params: next });
      } else {
        // a File cannot cross exposeFunction: uploads are refused by name only
        const args = m.method === 'uploadFile' ? [] : (Array.isArray(m.args) ? m.args : []);
        const r = await window.pcrmCall(m.method, args);
        // file bytes come back as base64 and reach the view as a Blob, as in the CRM
        if (r.ok && r.value && typeof r.value.__blob === 'string') {
          const bin = atob(r.value.__blob);
          const bytes = new Uint8Array(bin.length);
          for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
          r.value = new Blob([bytes], { type: r.value.type || '' });
        }
        send({ type: 'pcrm:reply', id: m.id, ...r });
      }
    } finally {
      st.pending--;
      st.last = Date.now();
    }
  }
});
</script></body></html>`;
}

// ---- reading the layout ----------------------------------------------------------

export interface Box {
  tag: string;
  class?: string;
  text?: string;
  x: number;
  y: number;
  w: number;
  h: number;
  depth: number;
  // what looks wrong: text_cut (text wider than its box), overflow (content
  // spills out or scrolls), off_right (past the right edge of the screen)
  issues?: string[];
  // in a table wider than the screen, which scrolls sideways in its own frame
  in_wide_table?: true;
  font?: string;
}

// Runs inside the frame: elements worth knowing about (with their own text,
// controls, kit pieces, images and charts), in document order. Plain script
// text, not a function: the TypeScript loader adds helpers to functions that
// do not exist in the browser.
const COLLECT_BOXES = `(opts) => {
  const out = [];
  let more = 0;
  const vw = document.documentElement.clientWidth;
  const vh = window.innerHeight;
  const ctx = document.createElement('canvas').getContext('2d');
  const CONTROLS = new Set(['INPUT', 'SELECT', 'BUTTON', 'TEXTAREA', 'IMG', 'SVG', 'CANVAS', 'TABLE', 'TH', 'TD']);
  const textWidth = (text, cs) => {
    if (!ctx) return 0;
    ctx.font = cs.fontStyle + ' ' + cs.fontWeight + ' ' + cs.fontSize + ' ' + cs.fontFamily;
    return ctx.measureText(text).width;
  };
  const walk = (el, depth, wide) => {
    const tag = el.tagName.toUpperCase();
    if (tag === 'SCRIPT' || tag === 'STYLE') return;
    const cs = getComputedStyle(el);
    if (cs.display === 'none') return;
    const r = el.getBoundingClientRect();
    const visible = cs.visibility !== 'hidden' && r.width >= 1 && r.height >= 1;
    const onScreen = opts.all || (r.bottom > 0 && r.top < vh);
    const own = Array.from(el.childNodes).filter((n) => n.nodeType === 3).map((n) => n.textContent || '').join(' ').replace(/\\s+/g, ' ').trim();
    const cls = typeof el.className === 'string' ? el.className.trim() : '';
    const kit = /(^|\\s)v-/.test(cls);
    if (visible && onScreen && (own || kit || CONTROLS.has(tag))) {
      if (out.length >= opts.max) more++;
      else {
        const box = { tag: tag.toLowerCase(), x: Math.round(r.left), y: Math.round(r.top), w: Math.round(r.width), h: Math.round(r.height), depth };
        if (cls) box.class = cls.split(/\\s+/).slice(0, 3).join(' ');
        const shown = tag === 'INPUT' || tag === 'TEXTAREA' ? (el.value || el.placeholder || '') : tag === 'SELECT' ? ((el.selectedOptions[0] && el.selectedOptions[0].text) || '') : own;
        if (shown) box.text = shown.length > 80 ? shown.slice(0, 79) + '\u2026' : shown;
        const issues = [];
        if (tag === 'INPUT' || tag === 'SELECT') {
          const room = el.clientWidth - parseFloat(cs.paddingLeft) - parseFloat(cs.paddingRight);
          if (shown && textWidth(shown, cs) > room + 1) issues.push('text_cut');
        } else if (tag !== 'SVG' && el.clientWidth > 0 && (el.scrollWidth > el.clientWidth + 1 || el.scrollHeight > el.clientHeight + 1)) {
          issues.push(cs.overflowX === 'visible' && cs.overflowY === 'visible' ? 'overflow' : own ? 'text_cut' : 'overflow');
        }
        if (r.right > vw + 1) issues.push('off_right');
        if (issues.length) box.issues = issues;
        if (wide) box.in_wide_table = true;
        if (opts.styles) box.font = cs.fontSize + '/' + cs.lineHeight + ' ' + cs.fontWeight;
        out.push(box);
      }
    }
    // chart internals are noise: the svg's own box is enough
    if (tag === 'SVG') return;
    const table = wide || (/(^|\\s)v-table-wrap(\\s|$)/.test(cls) && Array.from(el.querySelectorAll('table')).some((t) => t.getBoundingClientRect().right > vw + 1 || t.getBoundingClientRect().width > r.width + 1));
    for (const child of Array.from(el.children)) walk(child, depth + 1, table);
  };
  walk(document.body, 0, false);
  return { boxes: out, more, page_width: document.documentElement.scrollWidth };
}`;

// ---- rendering --------------------------------------------------------------------

export interface RenderOptions {
  width?: number;
  height?: number;
  scroll_y?: number;
  published?: boolean;
  params?: Record<string, string>;
  full_page?: boolean;
  screenshot?: boolean;
  // then the same page at these sizes too, resized rather than opened again
  sizes?: CheckSize[];
  styles?: boolean;
  // IANA zone the browser runs in; default the caller's (users.timezone)
  timezone?: string;
  // steps in order before the screenshot, found by visible text or a CSS
  // selector: a click, or with type, typing into that box (key by key, so
  // onChange and debounces run), each followed by wait_ms and a settle
  click?: { text?: string; selector?: string; type?: string; wait_ms?: number }[];
  // runAutomation while rendering: canned outputs per key (nothing runs),
  // and keys that really run (read-only automations only)
  automation_answers?: Record<string, unknown>;
  call_automations?: string[];
}

export interface CheckSize { name: string; width: number; height: number; screenshot?: boolean }

const MAX_STEPS = 8;
// after typing, long enough for a 300 ms debounce to fire before settling
const TYPE_WAIT_MS = 500;

const validZone = (z: string) => {
  try {
    new Intl.DateTimeFormat('en', { timeZone: z });
    return true;
  } catch {
    return false;
  }
};

// The zone dates should show in: the caller's own, else the one most users
// have, else UTC. There is no tenant-wide time zone setting.
async function defaultZone(p: Principal): Promise<{ zone: string; from: string }> {
  if (p.userId) {
    const { rows } = await pool.query('select timezone from crm.pc_0000 where pc_0000_id = $1', [p.userId]);
    if (rows[0]?.timezone && validZone(rows[0].timezone)) return { zone: rows[0].timezone, from: 'your user record' };
  }
  const { rows } = await pool.query(
    `select timezone from crm.pc_0000 where timezone is not null and timezone <> '' group by timezone order by count(*) desc, timezone limit 1`
  );
  if (rows[0]?.timezone && validZone(rows[0].timezone)) return { zone: rows[0].timezone, from: 'the zone most users have (yours is not set)' };
  return { zone: 'UTC', from: 'no user has a time zone set' };
}

export async function renderView(p: Principal, slug: string, o: RenderOptions = {}) {
  requireScope(p, 'schema');
  const width = Math.round(o.width ?? 1280);
  const height = Math.round(o.height ?? 800);
  const scrollY = Math.round(o.scroll_y ?? 0);
  if (!(width >= 320 && width <= 2400)) throw badRequest('width must be 320 to 2400');
  if (!(height >= 300 && height <= 2000)) throw badRequest('height must be 300 to 2000');
  if (!(scrollY >= 0 && scrollY <= 100_000)) throw badRequest('scroll_y must be 0 to 100000');
  const params = Object.fromEntries(Object.entries(o.params ?? {}).map(([k, v]) => [k, String(v)]));
  const draft = !o.published;
  if (o.timezone !== undefined && !validZone(o.timezone)) throw badRequest(`"${o.timezone}" is not a time zone (use names like America/Toronto)`);
  const zone = o.timezone ? { zone: o.timezone, from: 'the timezone you gave' } : await defaultZone(p);
  const clicks = o.click ?? [];
  if (clicks.length > MAX_STEPS) throw badRequest(`at most ${MAX_STEPS} steps`);
  for (const c of clicks) {
    if (!c || (typeof c.text === 'string') === (typeof c.selector === 'string')) throw badRequest('each step needs either text or selector');
    if (c.type !== undefined && (typeof c.type !== 'string' || c.type.length > 200)) throw badRequest('type is text up to 200 characters');
    if (c.wait_ms !== undefined && !(Number.isInteger(c.wait_ms) && c.wait_ms >= 0 && c.wait_ms <= 5000)) throw badRequest('wait_ms must be 0 to 5000');
  }
  const answers = o.automation_answers ?? {};
  const live = new Set(o.call_automations ?? []);
  if (live.size > 5) throw badRequest('call_automations takes at most 5 keys');
  for (const k of live) if (k in answers) throw badRequest(`automation "${k}" is in both automation_answers and call_automations`);

  const v = await loadView(pool, slug);
  const opened = openView(p, v, draft);
  const { rows: themeRows } = await pool.query("select value from ui.settings where key = 'theme'");
  const theme = Object.fromEntries(Object.entries((themeRows[0]?.value ?? {}) as Record<string, string>).map(([k, val]) => [`--${k.replace(/_/g, '-')}`, val]));
  const { rows: meRows } = p.userId ? await pool.query('select name from crm.pc_0000 where pc_0000_id = $1', [p.userId]) : { rows: [] };
  const init = {
    params,
    init: {
      type: 'pcrm:init',
      module: opened.module,
      queries: opened.queries,
      theme,
      me: { id: p.userId, name: meRows[0]?.name ?? null, is_admin: p.permissions === null },
      view: { id: v.id, name: v.name, slug: v.slug, draft: opened.draft },
      crm_url: (process.env.UI_URL ?? '').replace(/\/$/, ''),
      full_page: !!o.full_page
    }
  };
  const built = frameParts(await loadFrameHtml());
  const domains = await viewScriptDomains();
  const frame = built.html;
  const frameHeaders = { 'content-security-policy': frameCsp(built.scriptHashes, domains, null) };

  const files = fileReader((id, maxBytes) => readFileBytes(pool, p, id, maxBytes), MAX_FILE_BYTES);
  const limitMs = Math.min(RENDER_LIMIT_MS + clicks.length * STEP_LIMIT_MS, MAX_RENDER_LIMIT_MS);
  return withContext({ viewport: { width, height }, deviceScaleFactor: 1, serviceWorkers: 'block', acceptDownloads: false, timezoneId: zone.zone }, limitMs, async (context) => {
    const logs: { kind: string; message: string }[] = [];
    const seen = new Set<string>();
    const note = (kind: string, message: string) => {
      const m = message.slice(0, 1000);
      if (!m || seen.has(m) || logs.length >= 50) return;
      seen.add(m);
      logs.push({ kind, message: m });
    };
    const failedQueries: { query: string; message: string }[] = [];
    const ran: RanQuery[] = [];
    const refused: string[] = [];
    const navigations: string[] = [];
    const renderSettings: Record<string, unknown> = {};
    // what the view sent with runAutomation, and how it was answered
    const automationCalls: { key: string; input: unknown; answered: 'canned' | 'ran' | 'refused'; status?: string; error?: string }[] = [];
    const shortData = (d: unknown) => {
      const text = JSON.stringify(d ?? null);
      return text.length > 2000 ? `${text.slice(0, 2000)}...` : JSON.parse(text);
    };
    let blocked = 0;
    // nothing leaves the browser but https requests to allowed view script
    // domains (as in the CRM): the two pages come from here, the rest is refused
    await context.route('**/*', (route) => {
      const url = route.request().url();
      if (url === HOST_URL) return route.fulfill({ status: 200, contentType: 'text/html', body: hostHtml(init) });
      if (url === FRAME_URL) return route.fulfill({ status: 200, contentType: 'text/html', headers: frameHeaders, body: frame });
      if (url.startsWith('https://') && coveredBy(domains, urlHost(url))) return route.continue();
      blocked++;
      return route.abort('blockedbyclient');
    });
    const page = await context.newPage();
    page.on('console', (m: ConsoleMessage) => {
      if (m.type() === 'error' || m.type() === 'warning') note(m.type() === 'error' ? 'console.error' : 'console.warn', m.text());
    });
    page.on('pageerror', (err) => note('error', err.message));
    await page.exposeFunction('pcrmEvent', (m: { type: string; message?: string; errors?: { kind: string; message: string }[] }) => {
      if (m.type === 'pcrm:error' && m.message) note('start', m.message);
      for (const e of m.errors ?? []) note(e.kind, e.message);
    });
    await page.exposeFunction('pcrmCall', async (method: string, args: unknown[]) => {
      try {
        switch (method) {
          case 'query': {
            const name = String(args[0] ?? '');
            try {
              const result = await runViewQuery(p, v.slug, name, (args[1] ?? {}) as Record<string, unknown>, draft);
              addRun(ran, name, result, (args[2] as { hold?: unknown } | null | undefined)?.hold !== false);
              // as the CRM page gets it: dates as text, or tables sort them by weekday here
              return { ok: true, value: JSON.parse(JSON.stringify(result)) };
            } catch (err) {
              failedQueries.push({ query: name, message: (withSpeedAdvice(err) as Error).message });
              throw err;
            }
          }
          // the kit's PhoneInput: read only, answered here
          case 'phoneRegions':
            return { ok: true, value: { default: DEFAULT_REGION, regions: phoneRegions() } };
          case 'checkPhone':
            return { ok: true, value: checkPhone(String(args[0] ?? '')) };
          // files: reading works (as you), uploading is refused like other changes
          case 'getFiles':
            return { ok: true, value: await fileSummaries(pool, p, Array.isArray(args[0]) ? args[0].map(String) : []) };
          case 'fileBlob': {
            const file = await files.read(String(args[0] ?? ''));
            return { ok: true, value: { __blob: file.bytes.toString('base64'), type: file.mime_type } };
          }
          // the caller's own saved settings; saves stay in this render only
          case 'getSettings':
            return { ok: true, value: { ...(p.userId ? await getViewSettings(p, v.slug, draft) : {}), ...renderSettings } };
          case 'setSetting':
            renderSettings[String(args[0] ?? '')] = args[1] ?? null;
            refused.push('setSetting (kept for this render, not saved)');
            return { ok: true, value: { key: String(args[0] ?? ''), saved: false } };
          case 'openFile':
          case 'openRecord':
          case 'navigate':
            navigations.push(`${method}(${args.map((a) => JSON.stringify(a)).join(', ')})`);
            return { ok: true, value: null };
          // browser keys are public by design (view-outside-code.ts), so a map draws here too
          case 'browserKey': {
            if (args[0] !== 'google_maps') return { ok: false, error: { message: 'unknown browser key: google_maps is the only one' } };
            const s = await loadAddressSettings();
            return { ok: true, value: { key: s.mapsBrowserKey, map_id: s.mapsMapId } };
          }
          // nothing is copied while rendering
          case 'copyText':
            return { ok: true, value: { copied: false } };
          // nothing is saved, printed or emailed while rendering: the report's navigations says it was asked
          case 'downloadFile':
            navigations.push(`downloadFile(${JSON.stringify(String(args[1] ?? ''))}) (not saved while rendering)`);
            return { ok: true, value: { saved: false } };
          case 'downloadQuotePdf':
            navigations.push(`downloadQuotePdf(${JSON.stringify(args[0])}) (not saved while rendering)`);
            return { ok: true, value: { saved: false, name: '' } };
          case 'printDocument':
            navigations.push(`printDocument(${JSON.stringify(String(args[1] ?? ''))}) (not printed while rendering)`);
            return { ok: true, value: { printed: false } };
          case 'composeEmail':
            navigations.push(`composeEmail(${JSON.stringify(args[0])}, ${JSON.stringify(args[1])}) (no composer while rendering)`);
            return { ok: true, value: { sent: false } };
          // nothing is opened: the report's navigations shows the address
          case 'openUrl': {
            const link = checkExternalUrl(args[0]);
            if (!link.ok) throw new Error(link.error);
            navigations.push(`openUrl(${JSON.stringify(link.url)}) (not opened while rendering)`);
            return { ok: true, value: { opened: false } };
          }
          case 'runAutomation': {
            const key = String(args[0] ?? '');
            const input = args[1] ?? null;
            if (automationCalls.length >= 50) throw new Error('more than 50 automation calls in one render');
            if (key in answers) {
              automationCalls.push({ key, input: shortData(input), answered: 'canned', status: 'succeeded' });
              return { ok: true, value: { run_id: null, status: 'succeeded', output: answers[key], error: null } };
            }
            if (live.has(key)) {
              // never confirmed here: only read-only automations run, since rendering changes nothing
              try {
                const { callFromView } = await import('./automations/routes.js');
                const out = await callFromView(p, key, { input, view: v.slug, draft });
                automationCalls.push({ key, input: shortData(input), answered: 'ran', status: out.status });
                return { ok: true, value: out };
              } catch (err) {
                automationCalls.push({ key, input: shortData(input), answered: 'ran', error: (err as Error).message.slice(0, 300) });
                throw err;
              }
            }
            automationCalls.push({ key, input: shortData(input), answered: 'refused' });
            refused.push(method);
            throw new Error(`${method}("${key}") is not run while rendering: give render_view automation_answers or call_automations for it`);
          }
          default:
            refused.push(method);
            throw new Error(`${method} is not run while rendering (render_view changes nothing)`);
        }
      } catch (err) {
        return { ok: false, error: { message: (err as Error).message, status: err instanceof ApiError ? err.status : undefined } };
      }
    });

    const settle = () => page.waitForFunction('window.__pcrm && window.__pcrm.settled()', undefined, { timeout: LOAD_TIMEOUT, polling: 100 })
      .then(() => true, () => false);
    await page.goto(HOST_URL, { waitUntil: 'load', timeout: LOAD_TIMEOUT });
    let settled = await settle();
    const opened_after = opensAfter(ran);
    const fill = await page.evaluate('window.__pcrm.fill()') as boolean;
    const long = await page.evaluate('window.__pcrm.long()') as boolean;
    const view = page.frames().find((f) => f.url() === FRAME_URL);
    // steps (clicks and typing), each followed by whatever it loads
    const clicked: { click: string; ok: boolean; error?: string }[] = [];
    for (const c of clicks) {
      const where = c.text !== undefined ? `text "${c.text}"` : `selector ${c.selector}`;
      const what = c.type !== undefined ? `type "${c.type}" into ${where}` : where;
      if (!view) {
        clicked.push({ click: what, ok: false, error: 'the view did not load' });
        continue;
      }
      try {
        const target = c.text !== undefined ? view.getByText(c.text).first() : view.locator(c.selector!).first();
        await target.click({ timeout: 3000 });
        if (c.type !== undefined) await target.pressSequentially(c.type, { delay: 25, timeout: 10_000 });
        clicked.push({ click: what, ok: true });
      } catch (err) {
        clicked.push({ click: what, ok: false, error: (err as Error).message.split('\n')[0].slice(0, 300) });
      }
      await page.waitForTimeout(c.wait_ms ?? (c.type !== undefined ? TYPE_WAIT_MS : 100));
      settled = (await settle()) && settled;
    }
    if (scrollY > 0) {
      if (fill && view) await view.evaluate(`window.scrollTo(0, ${scrollY})`);
      else await page.evaluate(`window.scrollTo(0, ${scrollY})`);
      // let the view follow the scroll (Sticky, useViewport) and load what it needs
      await page.waitForTimeout(150);
      settled = (await settle()) && settled;
    }
    const previewsShown = await page.evaluate('window.__pcrm.previews()') as { kind: string; slug?: string; draft?: boolean; object?: string; id?: string; tabs?: string[]; shown: boolean }[];
    const iframe = await page.evaluate(`(() => {
      const r = document.getElementById('f').getBoundingClientRect();
      return { x: r.left, y: r.top, scrollY: window.scrollY, docHeight: document.documentElement.scrollHeight };
    })()`) as { x: number; y: number; scrollY: number; docHeight: number };
    const readLayout = async (w: number, all: boolean) => (view
      ? await view.evaluate(`(${COLLECT_BOXES})(${JSON.stringify({ styles: !!o.styles, max: MAX_BOXES, all })})`) as { boxes: Box[]; more: number; page_width: number }
      : { boxes: [], more: 0, page_width: w });
    const layout = await readLayout(width, !!o.full_page && !fill);
    // into screenshot pixels: the screen, or the whole page with full_page
    const full = !!o.full_page && !fill;
    for (const box of layout.boxes) {
      box.x += Math.round(iframe.x);
      box.y += Math.round(iframe.y + (full ? iframe.scrollY : 0));
    }
    const pageHeight = view && long ? await view.evaluate('document.documentElement.scrollHeight') as number : height;
    let image: string | null = null;
    if (o.screenshot !== false) {
      const shot = full
        ? await page.screenshot({ type: 'png', fullPage: true, clip: { x: 0, y: 0, width, height: Math.min(iframe.docHeight, MAX_FULL_HEIGHT) } })
        : await page.screenshot({ type: 'png' });
      image = shot.toString('base64');
    }
    const sizes: { name: string; width: number; height: number; page_width: number; boxes: Box[]; image: string | null }[] = [];
    for (const s of o.sizes ?? []) {
      await page.setViewportSize({ width: s.width, height: s.height });
      await page.waitForTimeout(RESIZE_MS);
      settled = (await settle()) && settled;
      const at = await readLayout(s.width, false);
      sizes.push({
        name: s.name, width: s.width, height: s.height, page_width: at.page_width, boxes: at.boxes,
        image: s.screenshot ? (await page.screenshot({ type: 'png' })).toString('base64') : null
      });
    }
    return {
      image,
      sizes,
      report: {
        view: v.slug,
        version: opened.draft ? 'draft' : 'published',
        width,
        height,
        scroll_y: scrollY,
        timezone: zone.zone,
        timezone_from: zone.from,
        ...(clicked.length ? { clicked } : {}),
        frame: long ? 'page' : 'fill',
        page_height: fill ? (long ? pageHeight : height) : Math.round(iframe.docHeight),
        page_width: layout.page_width,
        ...(full && iframe.docHeight > MAX_FULL_HEIGHT ? { note: `the screenshot stops at ${MAX_FULL_HEIGHT}px` } : {}),
        ...(settled ? {} : { warning: `the view was still loading after ${LOAD_TIMEOUT / 1000} seconds; this is what it showed then` }),
        console: logs,
        failed_queries: failedQueries,
        ...(opened_after ? { opens_after: opened_after } : {}),
        ...ranQueries(ran),
        ...(refused.length ? { not_run: [...new Set(refused)] } : {}),
        ...(automationCalls.length ? { automation_calls: automationCalls } : {}),
        ...(navigations.length ? { navigations } : {}),
        ...(previewsShown.length ? { previews: previewsShown } : {}),
        ...(blocked ? { blocked_requests: blocked } : {}),
        boxes: layout.boxes,
        ...(layout.more ? { more_boxes: layout.more } : {})
      }
    };
  }).finally(() => files.stop());
}
