import { memo, useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ChevronUp, SlidersHorizontal } from 'lucide-react';
import { api, API_BASE, ApiError, getSchema, type ObjectDef } from '../lib/api';
import { fetchView, forgetFetchedViews, FRAME_URL } from '../lib/view-prefetch';
import { useApp } from '../lib/app-context';
import { useIsMobile } from '../lib/use-mobile';
import { Modal } from '../components/ui';
import { Loading } from '../components/Loading';
import { useAddToMenu } from '../lib/use-add-to-menu';
import { fileInfo, fileLink, formatBytes, openFile, uploadFile } from '../lib/files';
import type { BridgeMethod, FromFrame, Params, PreviewBox, PreviewContent, RecordTab, RecordTabsContent, RuntimeError, ToFrame, ViewFile, ViewInit } from '../view-runtime/protocol';
import { checkExternalUrl } from '../view-runtime/external-url';
import { previewDocument } from '../view-runtime/preview-policy';
import { fieldsFromSchema } from '../lib/filters';
import { confirmDialog } from '../components/confirm';
import { loadSnippets, renderSnippet } from '../lib/snippets';
import type { ViewEmailRequest } from '../components/ViewEmailComposer';
import { keepRecordTabs, PAGE_ONLY, recordTabsKey } from '../lib/view-records';
import { lazyPart } from '../lib/lazy-part';
import type { PanelRecord } from '../components/ViewRecordPanel';
import { printDocument, saveBlob } from '../lib/print-document';

// what a view opens over itself, or draws with the CRM's own parts: only some views do
const LineItemsEditor = lazyPart(() => import('../components/LineItemsEditor').then((m) => m.LineItemsEditor), { dialog: (p) => p.onClose() });
const BulkDeleteModal = lazyPart(() => import('./ObjectTable').then((m) => m.BulkDeleteModal), { dialog: (p) => p.onClose() });
const BulkEditModal = lazyPart(() => import('./ObjectTable').then((m) => m.BulkEditModal), { dialog: (p) => p.onClose() });
const ViewEmailComposer = lazyPart(() => import('../components/ViewEmailComposer').then((m) => m.ViewEmailComposer), { dialog: (p) => p.onDone(false) });
const ViewRecordTabs = lazyPart(() => import('../components/ViewRecordTabs').then((m) => m.ViewRecordTabs));
const ViewRecordPanel = lazyPart(() => import('../components/ViewRecordPanel').then((m) => m.ViewRecordPanel), { dialog: (p) => p.onClose(), fallback: null, idle: true });

// A custom view (/view/#<slug>?param=value). The view's code runs in a
// sandboxed iframe (public/view-frame, opaque origin, no network); this page
// answers its bridge calls with the viewer's own session, so queries pass
// through the views API (row-level security) and record actions through the
// normal record API. Admins open the draft with /view/?draft=1#<slug>.

interface ViewPayload {
  id: string;
  name: string | null;
  slug: string;
  status: 'draft' | 'published';
  draft: boolean;
  module: string;
  queries: ViewInit['queries'];
  can_edit: boolean;
  // admins only: the draft differs from the published version
  unpublished_changes?: boolean;
  // someone allowed the view's record changes, so nobody is asked (0062)
  writes_allowed?: boolean;
  // the view's "Allow snippets" setting
  allow_snippets?: boolean;
  // where the HTML it previews may load images, styles and fonts from
  preview_sources?: string[];
}

// the CRM's address for links views build (crmUrl in the kit)
const CRM_URL = `${window.location.origin}${import.meta.env.BASE_URL}`.replace(/\/$/, '');
// whose /files/ links (public files) show in previewed HTML
const OWN_ORIGINS = [window.location.origin, API_BASE ? new URL(API_BASE, window.location.href).origin : ''];

// <HtmlPreview> in a view: the frame keeps a box and reports where it is; this
// page draws a sandboxed iframe over it, clipped to the part the view shows.
// html is drawn without scripts and loads only from where the view itself may
// (view-runtime/preview-policy.ts; srcdoc inherits this page's CSP too); a
// landing page is framed through its own shell, as on its record page.
// <RecordTabs> works the same way, with the record page's own tabs in the box.
const MAX_PREVIEWS = 10;
// each keeps a live connection open
const MAX_RECORD_TABS = 4;
const MAX_PREVIEW_HTML = 2_000_000;
const PREVIEW_SLUG = /^[a-z0-9][a-z0-9-]{1,58}[a-z0-9]$/;
type Preview = { content: PreviewContent; box: PreviewBox | null };

function previewContent(c: unknown): PreviewContent | null {
  if (!c || typeof c !== 'object') return null;
  const o = c as { html?: unknown; page?: { slug?: unknown; draft?: unknown }; record?: { object?: unknown; id?: unknown; tabs?: unknown } };
  if (typeof o.html === 'string') return o.html.length <= MAX_PREVIEW_HTML ? { html: o.html } : null;
  if (o.page && typeof o.page.slug === 'string' && PREVIEW_SLUG.test(o.page.slug)) return { page: { slug: o.page.slug, draft: o.page.draft === true } };
  if (o.record && typeof o.record.object === 'string' && /^[a-z][a-z0-9_]{0,62}$/.test(o.record.object)
    && typeof o.record.id === 'string' && /^[0-9a-f]{10}$/.test(o.record.id) && Array.isArray(o.record.tabs)) {
    const asked: unknown[] = o.record.tabs;
    const tabs = [...new Set(asked)].filter((t): t is RecordTab => t === 'emails' || t === 'sms');
    return tabs.length ? { record: { object: o.record.object, id: o.record.id, tabs } } : null;
  }
  return null;
}

// The box as reported now. One hidden with display: none has no size: its record
// tabs keep the last one, so nothing in them moves while they are out of sight, and
// ones hidden from the start still load, for their counts.
function boxNow(box: PreviewBox | undefined, last: PreviewBox | null): PreviewBox | null {
  if (box && box.rect.w > 0 && box.rect.h > 0) return box;
  if (!box) return last;
  return last ? { ...last, clip: null } : { id: box.id, rect: { x: 0, y: 0, w: 400, h: 560 }, clip: null };
}
// narrower than this, record tabs are laid out as on a phone
const NARROW = 480;

function PreviewLayer({ previews, sources, onPush, onCounts }: { previews: Record<string, Preview>; sources: string[] | undefined; onPush: () => void; onCounts: (id: string, counts: Record<RecordTab, number>) => void }) {
  return (
    <>
      {Object.entries(previews).map(([id, p]) => {
        const b = p.box;
        if (!b) return null;
        const { rect: r, clip: c } = b;
        const style = {
          left: r.x, top: r.y, width: r.w, height: r.h,
          visibility: c ? 'visible' as const : 'hidden' as const,
          // only when cut: a clip also cuts what sticks out of the box
          clipPath: c && (c.x > r.x || c.y > r.y || c.x + c.w < r.x + r.w || c.y + c.h < r.y + r.h) ? `inset(${c.y - r.y}px ${r.x + r.w - (c.x + c.w)}px ${r.y + r.h - (c.y + c.h)}px ${c.x - r.x}px)` : undefined
        };
        if ('record' in p.content) {
          return (
            <RecordTabsPlace key={`${id}-${recordTabsKey(p.content.record)}`} visible={!!c} w={r.w} h={r.h}
              // out of sight it is off the page, so its last place adds nothing to scroll to
              style={{ ...style, ...(c ? {} : { position: 'fixed', left: 0, top: 0 }), '--box-h': `${r.h}px` } as CSSProperties}>
              <RecordTabsBox id={id} content={p.content.record} onPush={onPush} onCounts={onCounts} />
            </RecordTabsPlace>
          );
        }
        return 'html' in p.content
          ? <iframe key={id} className="custom-view-preview" style={style} title="Preview" sandbox="" srcDoc={previewDocument(p.content.html, sources, OWN_ORIGINS)} />
          : <iframe key={id} className="custom-view-preview" style={style} title="Page preview"
              src={`${import.meta.env.BASE_URL}p/page/${p.content.page.slug}${p.content.page.draft ? '?draft=1' : ''}`} />;
      })}
    </>
  );
}
// Its box on the page. While it takes up a good part of the screen it is marked,
// and a phone's bottom bar makes room for an open conversation or email
// (styles.css). Hidden, or scrolled past in a long view, the bar is there: it can
// be the only way out of the view. Measured against the whole screen, which the
// bar coming and going does not change, so the two never chase each other.
const FILLS = 0.4;
const STEPS = Array.from({ length: 21 }, (_, i) => i / 20);
function RecordTabsPlace({ visible, w, h, style, children }: { visible: boolean; w: number; h: number; style: CSSProperties; children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  const [fills, setFills] = useState(false);
  useEffect(() => {
    if (!visible || !ref.current) return setFills(false);
    const watch = new IntersectionObserver((seen) => setFills(seen[seen.length - 1].intersectionRect.height >= window.innerHeight * FILLS), { threshold: STEPS });
    watch.observe(ref.current);
    return () => watch.disconnect();
  }, [visible, w, h]);
  return <div ref={ref} className={`record-page view-record-tabs${w < NARROW ? ' narrow' : ''}${fills ? ' fills-screen' : ''}`} style={style}>{children}</div>;
}
// (memo: the box moves often, what is in it does not change with it)
const RecordTabsBox = memo(function RecordTabsBox({ id, content, onPush, onCounts }: { id: string; content: RecordTabsContent; onPush: () => void; onCounts: (id: string, counts: Record<RecordTab, number>) => void }) {
  const counted = useCallback((counts: Record<RecordTab, number>) => onCounts(id, counts), [id, onCounts]);
  return <ViewRecordTabs {...content} onPush={onPush} onCounts={counted} />;
});
// the colours the frame gets, with the ones lib/theme.ts works out (derivedTokens)
const THEME_VARS = ['--primary', '--primary-fill', '--page-background', '--surface', '--raised', '--text', '--muted-text', '--border', '--control-edge', '--money', '--danger', '--danger-fill'];
// The frame stays hidden behind the spinner until the view's first queries
// have answered, then shows once, whole: SETTLE_MS of quiet after the last
// answer (a query that starts when another answers still counts), at most
// MAX_HIDDEN_MS, so a slow or stuck query cannot hide the view for good.
const SETTLE_MS = 30;
const MAX_HIDDEN_MS = 10_000;
// the calls that read what the view first shows (a query often waits on a setting)
const HOLDING_CALLS = new Set<string>(['query', 'getSettings', 'objectFields', 'getFiles']);
// (not a query the view said it can show without: useQuery's hold: false)
const holds = (method: string, args: unknown): boolean => HOLDING_CALLS.has(method)
  && !(method === 'query' && Array.isArray(args) && (args[2] as { hold?: unknown } | null | undefined)?.hold === false);

// the CRM's colours as they are now, read from <html> once lib/theme.ts has set them
function currentTheme(): { theme: Record<string, string>; mode: 'light' | 'dark' } {
  const root = document.documentElement;
  const style = getComputedStyle(root);
  const theme = Object.fromEntries(THEME_VARS.map((k) => [k, style.getPropertyValue(k).trim()]).filter(([, val]) => val));
  return { theme, mode: root.dataset.mode === 'dark' ? 'dark' : 'light' };
}

function parseHash(hash: string): { slug: string; params: Params } {
  const raw = hash.replace(/^#/, '');
  const q = raw.indexOf('?');
  const slug = decodeURIComponent(q < 0 ? raw : raw.slice(0, q)).trim().toLowerCase();
  const params: Params = {};
  if (q >= 0) new URLSearchParams(raw.slice(q + 1)).forEach((v, k) => (params[k] = v));
  return { slug, params };
}

type Ask = { title: string; lines: string[] };
// the view a question is about: the one whose frame asked, whatever is open when it is answered
type AskedBy = { slug: string; draft: boolean; name: string; frame: Window };

// What a view asks to change, in words for the confirmation (values cut short)
function describeChange(label: (o: string) => string, method: 'createRecord' | 'updateRecord' | 'associateRecords' | 'uploadFile' | 'editLineItems' | 'addOption' | 'updateOption' | 'runAutomation', args: unknown[]): Ask {
  const short = (v: unknown) => {
    const s = typeof v === 'string' ? v : JSON.stringify(v);
    return s.length > 80 ? s.slice(0, 79) + '…' : s;
  };
  const props = (v: unknown) => {
    const entries = Object.entries((v ?? {}) as Record<string, unknown>);
    return [...entries.slice(0, 12).map(([k, x]) => `${k}: ${x === null ? '(cleared)' : short(x)}`), ...(entries.length > 12 ? [`and ${entries.length - 12} more`] : [])];
  };
  if (method === 'uploadFile') {
    const blob = args[0] as Blob;
    return { title: 'Upload a file', lines: [`${String(args[1] ?? '') || (blob as File).name || 'file'} (${formatBytes(blob.size)})`] };
  }
  if (method === 'runAutomation') return { title: `Run the automation ${String(args[0] ?? '')}`, lines: ['as you: it may change records you can change', ...(args[1] !== null && args[1] !== undefined ? [`with: ${short(args[1])}`] : [])] };
  const obj = String(args[0] ?? '');
  if (method === 'editLineItems') return { title: `Edit the line items of ${label(obj)} record ${String(args[1] ?? '')}`, lines: ['in the line items editor, where you see each change before saving'] };
  if (method === 'addOption') return { title: `Add a choice to ${String(args[1] ?? '')} on ${label(obj)}`, lines: [short(args[2])] };
  if (method === 'updateOption') {
    const b = (args[3] ?? {}) as { label?: unknown; record_status?: unknown };
    return { title: `Change a choice of ${String(args[1] ?? '')} on ${label(obj)}`, lines: [String(args[2] ?? ''), b.record_status === 'archived' ? 'archive it' : `label: ${short(b.label)}`] };
  }
  if (method === 'createRecord') return { title: `Create a record in ${label(obj)}`, lines: props(args[1]) };
  if (method === 'updateRecord') return { title: `Change ${label(obj)} record ${String(args[1] ?? '')}`, lines: props(args[2]) };
  return { title: 'Associate two records', lines: [`${label(obj)} ${String(args[1] ?? '')}`, `with ${label(String(args[2] ?? ''))} ${String(args[3] ?? '')}`] };
}

// Links a view opens (openUrl). The viewer is asked "You're leaving the CRM
// for <domain>" each time, unless they ticked "Don't ask again" for that exact
// domain, which this browser remembers for them (not a shared allowlist: a
// link carries no CRM data on its own, so trusting a site is each viewer's
// call). A link the viewer did not just tap or click always asks, so a view
// cannot open tabs by itself, and the dialog's Open button is a real link the
// viewer taps, which phones accept as the user's own gesture.
const trustedKey = (userId: string | null | undefined) => `pcrm.trustedLinkDomains.${userId ?? 'anon'}`;
function trustedDomains(userId: string | null | undefined): string[] {
  try {
    const list = JSON.parse(localStorage.getItem(trustedKey(userId)) ?? '[]');
    return Array.isArray(list) ? list.filter((d): d is string => typeof d === 'string') : [];
  } catch {
    return [];
  }
}
function trustDomain(userId: string | null | undefined, host: string) {
  try {
    const list = [host, ...trustedDomains(userId).filter((d) => d !== host)].slice(0, 200);
    localStorage.setItem(trustedKey(userId), JSON.stringify(list));
  } catch {
    // private window or blocked storage: it asks again next time
  }
}
// The viewer tapped or clicked within the last few seconds. A tap inside the
// view's frame counts for this page too (browsers pass it up to the frame's
// parents), and the bridge message arrives well within that time.
function hasUserGesture(): boolean {
  const ua = (navigator as Navigator & { userActivation?: { isActive: boolean } }).userActivation;
  return ua?.isActive === true;
}
function openTab(url: string): void {
  window.open(url, '_blank', 'noopener,noreferrer');
}

type LinkAsk = { url: string; host: string; resolve: (opened: boolean) => void };

function buildHash(slug: string, params: Params): string {
  const qs = new URLSearchParams(params).toString();
  return `#${slug}${qs ? `?${qs}` : ''}`;
}

export function CustomView() {
  const { me, toast, reloadCustomViews, objectByName } = useApp();
  const location = useLocation();
  const navigate = useNavigate();
  const mobile = useIsMobile();
  const { slug, params } = parseHash(location.hash);
  const draft = new URLSearchParams(location.search).get('draft') === '1';
  const [view, setView] = useState<ViewPayload | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [height, setHeight] = useState(400);
  // fill views (export const frame = 'fill') get the visible height and scroll themselves
  const [fill, setFill] = useState(false);
  const [fillHeight, setFillHeight] = useState(400);
  // true until the frame has loaded the view's code and starts drawing it
  const [starting, setStarting] = useState(true);
  // false until the first queries have answered (SETTLE_MS); the frame lays out hidden until then
  const [settled, setSettled] = useState(false);
  const settledRef = useRef(false);
  const pendingQueries = useRef(0);
  const settleTimer = useRef<number | undefined>(undefined);
  const maxTimer = useRef<number | undefined>(undefined);
  const [reloads, setReloads] = useState(0);
  // a new frame for each view opened; it loads beside the view's code, not after it
  const frameKey = `${slug}|${draft}|${reloads}`;
  // the frame that has said it is ready, and the one sent its view
  const readyFrame = useRef<Window | null>(null);
  const startedFrame = useRef<Window | null>(null);
  const [busy, setBusy] = useState(false);
  // A view's record changes are asked about once per view: the first yes
  // allows them for everyone, from then on (0062). Calls made while the
  // question is open wait for the same answer. Integrations are never asked:
  // an admin turning one on is the approval.
  const [asking, setAsking] = useState<(Ask & { by: AskedBy; resolve: (ok: boolean) => void }) | null>(null);
  const askingRef = useRef(asking);
  askingRef.current = asking;
  // a file the view asked to open when the browser blocked the new tab: the
  // viewer opens it with a click of their own
  const [blockedOpen, setBlockedOpen] = useState<string | null>(null);
  // the line items editor a view opened (editLineItems); resolve answers the
  // frame when the viewer closes it
  const [lineEditor, setLineEditor] = useState<{ object: string; id: string; resolve: (v: { saved: boolean }) => void } | null>(null);
  const lineEditorRef = useRef(lineEditor);
  // the email composer a view opened (composeEmail), with the view's promise
  const [emailing, setEmailing] = useState<(ViewEmailRequest & { resolve: (v: { sent: boolean }) => void }) | null>(null);
  const emailingRef = useRef(emailing);
  emailingRef.current = emailing;
  lineEditorRef.current = lineEditor;
  // Edit all / Delete all a view opened (bulkEdit, bulkDelete); resolve gets how many changed
  const [bulk, setBulk] = useState<{ kind: 'edit' | 'delete'; object: string; schema: ObjectDef; ids: string[]; resolve: (n: number) => void } | null>(null);
  const bulkRef = useRef(bulk);
  bulkRef.current = bulk;
  const [leaving, setLeaving] = useState<LinkAsk | null>(null);
  const [dontAskAgain, setDontAskAgain] = useState(false);
  const leavingRef = useRef<LinkAsk | null>(null);
  leavingRef.current = leaving;
  const allowWrites = useRef(false);
  const pendingAsk = useRef<Promise<boolean> | null>(null);
  // the frame loads once; a second load means the view navigated it away
  const frameLoads = useRef(0);
  // ends the open view's running queries once the viewer has left it
  const queriesOf = useRef(new AbortController());
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [previews, setPreviews] = useState<Record<string, Preview>>({});
  // the latest values for the message handler, which is set up once per frame
  const latest = useRef({ slug, params, draft, view });
  latest.current = { slug, params, draft, view };
  const menu = useAddToMenu(view?.status === 'published' ? view.slug : null);
  // admins: the bar always shows on a draft, and on a published view only once they open it
  const [barOpen, setBarOpen] = useState(false);
  // the history step a view added by opening a record (setParams below): its address and the one before it
  const pushedOpen = useRef<{ slug: string; hash: string; backHash: string } | null>(null);

  useEffect(() => {
    setView(null);
    setError(null);
    if (!slug) return;
    let live = true;
    fetchView<ViewPayload>(slug, draft)
      .then((v) => {
        if (!live) return;
        setView(v);
        allowWrites.current = v.writes_allowed === true;
      })
      .catch((e: Error) => live && setError(e instanceof ApiError && e.status === 404 ? 'This view does not exist or has not been published.' : e.message));
    return () => {
      live = false;
    };
  }, [slug, draft, reloads]);

  useEffect(() => {
    // another view opens at its top, not at the last one's scroll position
    frameRef.current?.closest('.main')?.scrollTo({ top: 0 });
    allowWrites.current = false;
    pendingAsk.current = null;
    leavingRef.current?.resolve(false);
    leavingRef.current = null;
    setLeaving(null);
    lineEditorRef.current?.resolve({ saved: false });
    setLineEditor(null);
    bulkRef.current?.resolve(0);
    setBulk(null);
    emailingRef.current?.resolve({ sent: false });
    setEmailing(null);
  }, [slug]);
  const reveal = useCallback(() => {
    window.clearTimeout(settleTimer.current);
    window.clearTimeout(maxTimer.current);
    settledRef.current = true;
    setSettled(true);
  }, []);
  // shows the frame once no query has been waiting for SETTLE_MS
  const settleSoon = useCallback(() => {
    window.clearTimeout(settleTimer.current);
    settleTimer.current = window.setTimeout(() => {
      if (pendingQueries.current === 0) reveal();
    }, SETTLE_MS);
  }, [reveal]);
  useEffect(() => () => {
    window.clearTimeout(settleTimer.current);
    window.clearTimeout(maxTimer.current);
  }, []);

  useEffect(() => {
    frameLoads.current = 0;
    // a question the last frame left open is answered no: it is not this view's
    askingRef.current?.resolve(false);
    setAsking(null);
    pendingAsk.current = null;
    setPreviews({});
    setFill(false);
    setStarting(true);
    window.clearTimeout(settleTimer.current);
    window.clearTimeout(maxTimer.current);
    pendingQueries.current = 0;
    settledRef.current = false;
    setSettled(false);
    // the new frame reports its own height; do not keep the last view's
    setHeight(400);
    const queries = new AbortController();
    queriesOf.current = queries;
    return () => queries.abort();
  }, [frameKey]);

  // The view cannot see the CRM page scroll, so tell it where it is: how much
  // of the frame is scrolled out of sight above, and how tall the visible area
  // is (useViewport in the kit). Fill views get a fixed height instead.
  useEffect(() => {
    const frame = frameRef.current;
    if (!view || !frame) return;
    const scroller = frame.closest('.main') ?? document.documentElement;
    let raf = 0;
    const update = () => {
      raf = 0;
      const area = scroller.getBoundingClientRect();
      const top = Math.max(area.top, 0);
      const bottom = Math.min(area.bottom, window.innerHeight);
      if (fill) {
        // from the frame's top (when scrolled to the top) to the bottom of the visible area
        setFillHeight(Math.max(300, Math.floor(bottom - (frame.getBoundingClientRect().top + scroller.scrollTop))));
        return;
      }
      const rect = frame.getBoundingClientRect();
      send({ type: 'pcrm:viewport', viewport: { scrollTop: Math.max(0, Math.round(top - rect.top)), viewportHeight: Math.max(0, Math.round(bottom - top)) } });
    };
    const schedule = () => {
      if (!raf) raf = requestAnimationFrame(update);
    };
    scroller.addEventListener('scroll', schedule, { passive: true });
    window.addEventListener('resize', schedule);
    const ro = new ResizeObserver(schedule);
    ro.observe(scroller);
    schedule();
    return () => {
      scroller.removeEventListener('scroll', schedule);
      window.removeEventListener('resize', schedule);
      ro.disconnect();
      if (raf) cancelAnimationFrame(raf);
    };
  }, [view, frameKey, fill, height, settled]); // eslint-disable-line react-hooks/exhaustive-deps

  // what went wrong in the frame goes to the API, where the view's builder
  // (an admin's AI) reads it with get_view_runtime_errors
  const reportErrors = useCallback((errors: RuntimeError[], { slug: s, draft: d }: { slug: string; draft: boolean }) => {
    if (!s || !errors.length) return;
    api('POST', `/v1/views/${encodeURIComponent(s)}/errors${d ? '?draft=1' : ''}`, { errors: errors.slice(0, 20) }).catch(() => undefined);
  }, []);

  // frame: the one that asked. Once another has taken its place the answer is
  // no, also to a change that was already waiting.
  const confirmWrite = useCallback(async (change: Ask, frame: Window): Promise<boolean> => {
    const current = () => frameRef.current?.contentWindow === frame;
    if (!current()) return false;
    if (allowWrites.current) return true;
    let asked = pendingAsk.current;
    if (!asked) {
      const { slug: s, draft: d, view: v } = latest.current;
      asked = new Promise<boolean>((resolve) => setAsking({ ...change, by: { slug: s, draft: d, name: v?.name ?? s, frame }, resolve }));
      pendingAsk.current = asked;
      const mine = asked;
      asked.then(() => { if (pendingAsk.current === mine) pendingAsk.current = null; });
    }
    return (await asked) && current();
  }, []);

  function answer(said: boolean) {
    if (!asking) return;
    const { slug: s, draft: d, frame } = asking.by;
    const ok = said && frameRef.current?.contentWindow === frame;
    if (ok) {
      allowWrites.current = true;
      // remembered for everyone; if it fails, only this visit is allowed
      if (s) api('POST', `/v1/views/${encodeURIComponent(s)}/allow-writes${d ? '?draft=1' : ''}`).catch(() => undefined);
    }
    asking.resolve(ok);
    setAsking(null);
  }

  const finishLink = (opened: boolean) => {
    const ask = leavingRef.current;
    if (!ask) return;
    if (opened && dontAskAgain) trustDomain(me.user?.id, ask.host);
    ask.resolve(opened);
    setLeaving(null);
  };

  // the draft bar's Publish and Revert to published (admins)
  async function draftAction(action: 'publish' | 'revert') {
    const v = latest.current.view;
    if (!v) return;
    const ok = action === 'publish'
      ? await confirmDialog('Everyone who can open this view will see it.', { title: 'Publish the draft?', confirmLabel: 'Publish' })
      : await confirmDialog('The draft\'s changes are thrown away and the view goes back to the published version. This cannot be undone.', { title: 'Revert to published?', confirmLabel: 'Revert', danger: true });
    if (!ok) return;
    setBusy(true);
    try {
      await api('POST', `/v1/views/${encodeURIComponent(v.slug)}/${action}`);
      forgetFetchedViews();
      toast(action === 'publish' ? 'Published' : 'Draft reverted');
      reloadCustomViews().catch(() => undefined);
      setReloads((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const send = useCallback((msg: ToFrame) => frameRef.current?.contentWindow?.postMessage(msg, '*'), []);

  // The record openRecord opened beside the view. It lives in the history
  // entry, like the record tabs' place: Back closes it and a reload keeps it.
  const panelRecord = (location.state as { recordPanel?: PanelRecord } | null)?.recordPanel ?? null;
  const panelStep = useRef<number | null>(null);
  const historyStep = () => (window.history.state as { idx?: number } | null)?.idx ?? null;
  const setPanel = (next: PanelRecord | undefined, replace: boolean) => {
    const { search, hash } = window.location;
    navigate({ pathname: location.pathname, search, hash }, { replace, state: { ...keepRecordTabs(), recordPanel: next } });
  };
  const openPanel = (next: PanelRecord) => {
    const open = !!keepRecordTabs()?.recordPanel;
    // the step this adds; another row while it is open swaps the record without one
    if (!open) panelStep.current = (historyStep() ?? 0) + 1;
    setPanel(next, open);
  };
  const closePanel = () => {
    const pushed = panelStep.current !== null && panelStep.current === historyStep();
    panelStep.current = null;
    // the step that opened it is taken back; after a view's own step or a reload it only goes away
    if (pushed) navigate(-1);
    else setPanel(undefined, true);
  };

  // an email opened in the view's record tabs is a history step of its own, so
  // closing the view's panel can no longer be a step back (setParams below)
  const tabsPushed = useCallback(() => { pushedOpen.current = null; }, []);
  const tabsCounted = useCallback((id: string, counts: Record<RecordTab, number>) => send({ type: 'pcrm:record-counts', id, counts }), [send]);

  // light, dark or the palette changed: the open view repaints at once. Watches
  // <html> itself, since lib/theme.ts sets the colours there after React renders.
  useEffect(() => {
    const root = document.documentElement;
    let frame = 0;
    const watch = new MutationObserver(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => send({ type: 'pcrm:theme', ...currentTheme() }));
    });
    watch.observe(root, { attributes: true, attributeFilter: ['style', 'data-mode'] });
    return () => {
      watch.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [send]);

  // address params changed (back/forward, or the view's own setParams)
  const paramKey = JSON.stringify(params);
  useEffect(() => {
    if (view) send({ type: 'pcrm:params', params });
  }, [paramKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // callId: the frame's id for this call, for upload progress messages.
  // frame: the one that asked; changes and answers are for it alone.
  const runCall = useCallback(async (method: BridgeMethod, args: unknown[], callId: number, frame: Window): Promise<unknown> => {
    const { slug: s, params: current, draft: d } = latest.current;
    const str = (v: unknown, what: string) => {
      if (typeof v !== 'string' || v === '') throw new Error(`${what} must be a string`);
      // the browser reads these as steps up the address, encoded or not
      if (v === '.' || v === '..') throw new Error(`${what} is not valid`);
      return encodeURIComponent(v);
    };
    const fileId = (v: unknown) => {
      if (typeof v !== 'string' || !/^[0-9a-f]{10}$/.test(v)) throw new Error('a file id is 10 characters, 0-9 and a-f');
      return v;
    };
    const asViewFile = (f: { id: string; name: string | null; mime_type: string | null; size_bytes: number | null }): ViewFile =>
      ({ id: f.id, name: f.name, mime_type: f.mime_type, size_bytes: f.size_bytes });
    switch (method) {
      case 'openFile': {
        // the tab opens before any await, while the viewer's click still counts
        const id = fileId(args[0]);
        if (args[1] === true) {
          await openFile(id, true);
          return null;
        }
        const tab = window.open('', '_blank');
        if (!tab) {
          setBlockedOpen(id);
          return null;
        }
        try {
          const url = await fileLink(id);
          tab.opener = null;
          tab.location.href = url;
        } catch (err) {
          tab.close();
          throw err;
        }
        return null;
      }
      case 'getFiles': {
        const ids = args[0];
        if (!Array.isArray(ids) || ids.length > 100) throw new Error('getFiles takes a list of up to 100 file ids');
        const wanted = [...new Set(ids.map(fileId))];
        return (await fileInfo(wanted)).map(asViewFile);
      }
      case 'fileBlob': {
        // the frame cannot load links, so the page reads the bytes and hands them over
        const res = await fetch(`${API_BASE}/v1/files/${fileId(args[0])}/content`, { credentials: 'include' });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new ApiError(res.status, data?.message ?? `Could not read the file (HTTP ${res.status})`, data?.error);
        }
        return res.blob();
      }
      case 'query':
        return api('POST', `/v1/views/${str(s, 'slug')}/queries/${str(args[0], 'query name')}${d ? '?draft=1' : ''}`, { params: args[1] ?? {} }, queriesOf.current.signal);
      case 'getSettings':
        return (await api<{ settings: Record<string, unknown> }>('GET', `/v1/views/${str(s, 'slug')}/settings${d ? '?draft=1' : ''}`)).settings;
      case 'setSetting':
        return api('PUT', `/v1/views/${str(s, 'slug')}/settings/${str(args[0], 'setting key')}${d ? '?draft=1' : ''}`, { value: args[1] ?? null });
      case 'openRecord':
        // a click on a row or card: beside the view, not instead of it
        if (args[2] === 'panel' && !PAGE_ONLY.has(str(args[0], 'object'))) {
          openPanel({ object: str(args[0], 'object'), id: str(args[1], 'id') });
          return null;
        }
        // the trail (lib/trail.tsx) brings the viewer back here, to this address with its open panel and filters
        navigate(`/objects/${str(args[0], 'object')}/${str(args[1], 'id')}`);
        return null;
      case 'phoneRegions': {
        // a public route: without cookies, or the browser refuses the answer (no allow-credentials)
        const res = await fetch(`${API_BASE}/v1/public/phone/regions`, { credentials: 'omit' });
        if (!res.ok) throw new Error(`Could not load the phone countries (HTTP ${res.status})`);
        return res.json();
      }
      case 'checkPhone':
        if (typeof args[0] !== 'string') throw new Error('checkPhone takes the number as a string');
        return api('POST', '/v1/phone/validate', { number: args[0] });
      case 'snippets': {
        if (latest.current.view?.allow_snippets === false) return [];
        // what the # menu needs; no ownership details
        return (await loadSnippets()).map((x) => ({ id: x.id, shortcut: x.shortcut, name: x.name, body: x.body, shared: x.shared }));
      }
      case 'renderSnippet': {
        if (latest.current.view?.allow_snippets === false) throw new Error('this view does not allow snippets');
        const snippet = (await loadSnippets()).find((x) => x.id === args[0]);
        if (!snippet) throw new Error('no such snippet');
        // a view has no record of its own: {{r.…}} merge fields use their fallbacks
        return renderSnippet(snippet, null);
      }
      case 'navigate': {
        const path = args[0];
        // only places inside the CRM
        if (typeof path !== 'string' || !path.startsWith('/') || path.startsWith('//')) throw new Error('navigate takes a path inside the CRM, like /objects/deals');
        navigate(path);
        return null;
      }
      case 'setParams': {
        const next: Params = { ...current };
        for (const [k, v] of Object.entries((args[0] ?? {}) as Record<string, unknown>)) {
          if (v === undefined || v === null || v === '') delete next[k];
          else next[k] = String(v);
        }
        const hash = buildHash(s, next);
        const was = buildHash(s, current);
        // Opening a record inside the view (a param going from empty to a record id or "new": a panel, a picked
        // row) adds a history step, so the browser's Back closes it instead of leaving the view; so does
        // push: true. Everything else (filters, tabs, typing) replaces the address as before.
        const opened = Object.keys(next).filter((k) => !current[k] && (/^[0-9a-f]{10}$/.test(next[k]) || next[k] === 'new'));
        const push = opened.length > 0 || (args[1] as { push?: unknown } | undefined)?.push === true;
        const open = pushedOpen.current;
        // closing it again (back to exactly the address it was opened from) takes that step back, not a new one
        // (not while the record panel is open: the last step is that one's)
        if (open && open.slug === s && open.hash === was && open.backHash === hash && !keepRecordTabs()?.recordPanel) {
          pushedOpen.current = null;
          navigate(-1);
          return null;
        }
        if (push && hash !== was) pushedOpen.current = { slug: s ?? '', hash, backHash: was };
        else if (open && open.hash === was) pushedOpen.current = hash === was ? open : null;
        // an email open in the view's record tabs stays open
        navigate({ pathname: location.pathname, search: location.search, hash }, { replace: !push, state: keepRecordTabs() });
        return null;
      }
      case 'editLineItems': {
        const object = String(args[0] ?? '');
        const id = String(args[1] ?? '');
        const obj = objectByName.get(object);
        if (!obj) throw new Error(`no object called ${object}`);
        if (!/^[0-9a-f]{10}$/.test(id)) throw new Error('editLineItems takes a record id (10 characters, 0-9 and a-f)');
        if (lineEditorRef.current) throw new Error('The line items editor is already open');
        if (!(await confirmWrite(describeChange((o) => objectByName.get(o)?.label_plural ?? o, method, args), frame))) throw new Error('The viewer did not allow this change');
        return new Promise<{ saved: boolean }>((resolve) => setLineEditor({ object, id, resolve }));
      }
      case 'bulkEdit':
      case 'bulkDelete': {
        const object = String(args[0] ?? '');
        if (!objectByName.get(object)) throw new Error(`no object called ${object}`);
        const ids = args[1];
        if (!Array.isArray(ids) || ids.length === 0) throw new Error(`${method} takes a list of record ids`);
        if (ids.length > 10000) throw new Error(`${method} takes at most 10,000 records at once`);
        if (!ids.every((x) => typeof x === 'string' && /^[0-9a-f]{10}$/.test(x))) throw new Error(`${method} takes record ids (10 characters, 0-9 and a-f)`);
        if (bulkRef.current) throw new Error('An Edit all or Delete all dialog is already open');
        const schema = await getSchema(object);
        if (frameRef.current?.contentWindow !== frame) throw new Error('The view was closed');
        const kind = method === 'bulkEdit' ? 'edit' : 'delete';
        const n = await new Promise<number>((resolve) => setBulk({ kind, object, schema, ids: [...new Set(ids as string[])], resolve }));
        return kind === 'edit' ? { updated: n } : { deleted: n };
      }
      // an upload is a change like the others (it creates a file record)
      case 'uploadFile':
      case 'createRecord':
      case 'updateRecord':
      case 'addOption':
      case 'updateOption':
      case 'associateRecords': {
        if (method === 'uploadFile') {
          if (!(args[0] instanceof Blob)) throw new Error('uploadFile takes a File or Blob');
          if (args[1] !== null && args[1] !== undefined && typeof args[1] !== 'string') throw new Error('the file name must be a string');
        }
        const label = (o: string) => objectByName.get(o)?.label_plural ?? o;
        if (!(await confirmWrite(describeChange(label, method, args), frame))) throw new Error('The viewer did not allow this change');
        break;
      }
      case 'openUrl': {
        const link = checkExternalUrl(args[0]);
        if (!link.ok) throw new Error(link.error);
        // the CRM's own pages (crmUrl in the kit) are not leaving the CRM
        const own = new URL(link.url).origin === window.location.origin;
        if (hasUserGesture() && (own || trustedDomains(me.user?.id).includes(link.host))) {
          openTab(link.url);
          return { opened: true };
        }
        if (leavingRef.current) throw new Error('Another link is already waiting for the viewer');
        const opened = await new Promise<boolean>((resolve) => {
          const ask = { url: link.url, host: link.host, resolve };
          leavingRef.current = ask;
          setDontAskAgain(false);
          setLeaving(ask);
        });
        return { opened };
      }
      case 'objectFields': {
        if (typeof args[0] !== 'string' || !/^[a-z][a-z0-9_]{0,62}$/i.test(args[0])) throw new Error('useObjectFields takes an object api_name');
        return fieldsFromSchema((await getSchema(args[0])).properties);
      }
      case 'composeEmail': {
        const object = String(args[0] ?? '');
        const id = String(args[1] ?? '');
        const obj = objectByName.get(object);
        if (!obj) throw new Error(`no object called ${object}`);
        if (!/^[0-9a-f]{10}$/.test(id)) throw new Error('composeEmail takes a record id (10 characters, 0-9 and a-f)');
        if (emailingRef.current) throw new Error('An email is already open');
        const o = (args[2] && typeof args[2] === 'object' ? args[2] : {}) as { to?: unknown; subject?: unknown; html?: unknown; files?: unknown };
        const list = (v: unknown, what: string) => {
          if (v === undefined || v === null) return [];
          if (!Array.isArray(v) || !v.every((x) => typeof x === 'string')) throw new Error(`composeEmail: ${what} is a list of strings`);
          return [...new Set(v as string[])];
        };
        const to = list(o.to, 'to').map((a) => a.trim().toLowerCase()).filter(Boolean).slice(0, 50);
        const files = list(o.files, 'files').map(fileId).slice(0, 20);
        const subject = typeof o.subject === 'string' ? o.subject.slice(0, 900) : '';
        const html = typeof o.html === 'string' ? o.html.slice(0, 500_000) : '';
        return new Promise<{ sent: boolean }>((resolve) => setEmailing({ object, id, label: obj.label_singular, to, subject, html, files, resolve }));
      }
      case 'downloadFile': {
        if (!(args[0] instanceof Blob)) throw new Error('downloadFile takes a Blob or text');
        if (args[0].size > 50 * 1024 ** 2) throw new Error('downloadFile takes at most 50 MB');
        saveBlob(args[0], typeof args[1] === 'string' ? args[1] : 'file');
        return { saved: true };
      }
      case 'downloadQuotePdf': {
        const id = String(args[0] ?? '');
        if (!/^[0-9a-f]{10}$/.test(id)) throw new Error('downloadQuotePdf takes a quote id (10 characters, 0-9 and a-f)');
        const q = await api<{ properties: Record<string, unknown> }>('GET', `/v1/objects/quotes/${id}?properties=name,status,public_key`);
        const key = typeof q.properties.public_key === 'string' ? q.properties.public_key : '';
        if (!key) throw new Error('This quote has no customer link yet: make one on the quote (Make link) or send it first');
        if (!q.properties.status || q.properties.status === 'draft') throw new Error('A draft quote has no PDF: change its status first');
        const res = await fetch(`${API_BASE}/v1/public/quotes/${encodeURIComponent(key)}/pdf`, { credentials: 'include' });
        if (!res.ok) {
          const data = await res.json().catch(() => null);
          throw new ApiError(res.status, data?.message ?? `Could not make the PDF (HTTP ${res.status})`, data?.error);
        }
        const name = `${String(q.properties.name ?? 'quote').replace(/[^A-Za-z0-9 _.-]+/g, '').trim().replace(/\s+/g, '-') || 'quote'}.pdf`;
        saveBlob(await res.blob(), name);
        return { saved: true, name };
      }
      case 'printDocument':
        return printDocument(String(args[0] ?? ''), typeof args[1] === 'string' && args[1] ? args[1] : latest.current.view?.name ?? 'Document');
      case 'browserKey': {
        const r = await api<{ key: string | null; map_id: string | null }>('GET', `/v1/view-browser-keys/${encodeURIComponent(str(args[0], 'name'))}`);
        return { key: r.key, map_id: r.map_id };
      }
      case 'copyText': {
        if (typeof args[0] !== 'string') throw new Error('copyText takes a string');
        if (args[0].length > 1_000_000) throw new Error('copyText takes at most 1,000,000 characters');
        await navigator.clipboard.writeText(args[0]);
        return { copied: true };
      }
      case 'runAutomation': {
        // read-only automations run without asking; any other is answered
        // 428 confirm_needed, and runs once the viewer allows it
        const path = `/v1/automations/${str(args[0], 'automation key')}/call`;
        const body = { input: args[1] ?? null, view: str(s, 'slug'), draft: d };
        try {
          return await api('POST', path, body);
        } catch (err) {
          if (!(err instanceof ApiError && err.code === 'confirm_needed')) throw err;
        }
        const label = (o: string) => objectByName.get(o)?.label_plural ?? o;
        if (!(await confirmWrite(describeChange(label, method, args), frame))) throw new Error('The viewer did not allow this change');
        return api('POST', path, { ...body, confirmed: true });
      }
    }
    switch (method) {
      case 'createRecord':
        return api('POST', `/v1/objects/${str(args[0], 'object')}`, { properties: args[1] ?? {}, associations: args[2] ?? [] });
      case 'updateRecord':
        return api('PATCH', `/v1/objects/${str(args[0], 'object')}/${str(args[1], 'id')}`, { properties: args[2] ?? {} });
      case 'uploadFile': {
        const blob = args[0] as Blob;
        const name = (typeof args[1] === 'string' && args[1].trim()) || (blob instanceof File && blob.name) || 'file';
        const file = blob instanceof File && blob.name === name ? blob : new File([blob], name, { type: blob.type });
        const t = args[2] as { object?: unknown; id?: unknown; property?: unknown } | null;
        const target = t && typeof t === 'object'
          ? { object: String(t.object ?? ''), record_id: String(t.id ?? ''), property: String(t.property ?? '') }
          : null;
        if (target && (!target.object || !target.record_id || !target.property)) throw new Error('uploadFile: object, id and property go together');
        const id = await uploadFile(file, target, (fraction) => frame.postMessage({ type: 'pcrm:progress', id: callId, fraction } satisfies ToFrame, '*'));
        const [info] = await fileInfo([id]);
        return info ? asViewFile(info) : { id, name, mime_type: file.type || null, size_bytes: file.size };
      }
      case 'addOption': {
        const label = typeof args[2] === 'string' ? args[2].trim() : '';
        if (!label) throw new Error('addOption needs a label');
        const base = `/v1/schema/${str(args[0], 'object')}/properties/${str(args[1], 'property')}`;
        let value = typeof args[3] === 'string' && args[3] ? args[3] : '';
        if (!value) {
          // the internal value from the label, unused even among archived choices
          const prop = await api<{ dropdown_options?: { api_value: string }[] }>('GET', base);
          const taken = new Set((prop.dropdown_options ?? []).map((o) => o.api_value));
          const stem = label.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 56) || 'choice';
          value = stem;
          for (let n = 2; taken.has(value); n++) value = `${stem}_${n}`;
        }
        await api('POST', `${base}/options`, { api_value: value, label });
        return { value, label };
      }
      case 'updateOption': {
        const b = (args[3] ?? {}) as { label?: unknown; record_status?: unknown };
        const body: Record<string, unknown> = {};
        if (typeof b.label === 'string' && b.label.trim()) body.label = b.label.trim();
        if (b.record_status === 'archived' || b.record_status === 'active') body.record_status = b.record_status;
        if (!Object.keys(body).length) throw new Error('updateOption takes { label } or { record_status }');
        await api('PATCH', `/v1/schema/${str(args[0], 'object')}/properties/${str(args[1], 'property')}/options/${str(args[2], 'value')}`, body);
        return undefined;
      }
      case 'associateRecords':
        return api('PUT', `/v1/objects/${str(args[0], 'object')}/${str(args[1], 'id')}/associations/${str(args[2], 'object')}/${str(args[3], 'id')}`, {});
    }
    throw new Error(`unknown call ${method}`);
  }, [navigate, location.pathname, location.search, location.hash, objectByName, confirmWrite, send, me.user?.id]); // eslint-disable-line react-hooks/exhaustive-deps

  // The view starts once both are here, in either order: the frame (its ready
  // message) and the view's code.
  const startFrame = useCallback(() => {
    const v = latest.current.view;
    const frame = frameRef.current?.contentWindow;
    if (!v || !frame || readyFrame.current !== frame || startedFrame.current === frame) return;
    startedFrame.current = frame;
    send({
      type: 'pcrm:init',
      module: v.module,
      queries: v.queries,
      ...currentTheme(),
      me: { id: me.user?.id ?? null, name: me.user?.name ?? null, is_admin: me.is_admin },
      params: latest.current.params,
      view: { id: v.id, name: v.name, slug: v.slug, draft: v.draft },
      snippets: v.allow_snippets !== false,
      crm_url: CRM_URL
    });
  }, [me, send]);
  useEffect(() => { startFrame(); }, [view, startFrame]);

  useEffect(() => {
    const onMessage = (e: MessageEvent<FromFrame>) => {
      if (!frameRef.current || e.source !== frameRef.current.contentWindow || !e.data || typeof e.data !== 'object') return;
      const msg = e.data;
      const frame = e.source as Window;
      if (msg.type === 'pcrm:ready') {
        readyFrame.current = frameRef.current.contentWindow;
        startFrame();
      } else if (msg.type === 'pcrm:mode') {
        setFill(msg.fill === true);
        setStarting(false);
        // the view's first queries start as it first draws, just after this
        if (!settledRef.current) {
          settleSoon();
          window.clearTimeout(maxTimer.current);
          maxTimer.current = window.setTimeout(reveal, MAX_HIDDEN_MS);
        }
      } else if (msg.type === 'pcrm:report') {
        // the width is measured here: people who may not read a report's text still see it
        const width = frameRef.current.clientWidth;
        if (Array.isArray(msg.errors)) reportErrors(msg.errors.map((x) => ({ ...x, width })), latest.current);
      } else if (msg.type === 'pcrm:preview') {
        const id = String(msg.id ?? '').slice(0, 40);
        const content = previewContent(msg.content);
        setPreviews((cur) => {
          const next = { ...cur };
          if (!content) delete next[id];
          else if ('record' in content && !(next[id] && 'record' in next[id].content) && Object.values(next).filter((p) => 'record' in p.content).length >= MAX_RECORD_TABS) return cur;
          else if (next[id] || Object.keys(next).length < MAX_PREVIEWS) next[id] = { content, box: next[id]?.box ?? null };
          return next;
        });
      } else if (msg.type === 'pcrm:preview-boxes') {
        const boxes = Array.isArray(msg.boxes) ? msg.boxes : [];
        setPreviews((cur) => {
          const next: Record<string, Preview> = {};
          for (const [id, p] of Object.entries(cur)) {
            const box = boxes.find((b) => b && b.id === id);
            next[id] = { ...p, box: 'record' in p.content ? boxNow(box, p.box) : box ?? null };
          }
          return next;
        });
      } else if (msg.type === 'pcrm:height') {
        setHeight(Math.max(200, Math.min(Number(msg.height) || 0, 100_000)));
      } else if (msg.type === 'pcrm:error') {
        setStarting(false);
        reveal();
        setError(`This view could not start: ${msg.message}`);
      } else if (msg.type === 'pcrm:call') {
        // queries asked for before the view shows hold it back until they answer
        // the view that asked: an answer that comes after another view took its
        // place goes to nobody
        const { slug: askedSlug, draft: askedDraft } = latest.current;
        const current = () => frameRef.current?.contentWindow === frame;
        const reply = (m: ToFrame) => { if (current()) frame.postMessage(m, '*'); };
        const first = holds(msg.method, msg.args) && !settledRef.current;
        if (first) {
          pendingQueries.current += 1;
          window.clearTimeout(settleTimer.current);
        }
        runCall(msg.method, Array.isArray(msg.args) ? msg.args : [], msg.id, frame)
          .finally(() => {
            if (!first || !current()) return;
            pendingQueries.current = Math.max(0, pendingQueries.current - 1);
            if (pendingQueries.current === 0 && !settledRef.current) settleSoon();
          })
          .then((value) => {
            reply({ type: 'pcrm:reply', id: msg.id, ok: true, value });
            if (msg.method === 'createRecord' || msg.method === 'updateRecord' || msg.method === 'associateRecords') toast();
          })
          .catch((err: Error) => {
            reply({ type: 'pcrm:reply', id: msg.id, ok: false, error: { message: err.message, status: err instanceof ApiError ? err.status : undefined } });
            // (a query ended because the viewer left is no error)
            if (msg.method === 'query' && err.name !== 'AbortError') reportErrors([{ kind: 'query', message: err.message, detail: `query ${String(msg.args?.[0] ?? '')} with params ${JSON.stringify(msg.args?.[1] ?? {}).slice(0, 1000)}` }], { slug: askedSlug, draft: askedDraft });
          });
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [startFrame, runCall, send, toast, reportErrors, reveal, settleSoon]);

  return (
    <>
      <div className="custom-view">
        {/* in the page's top right gutter (a row of its own on phones), clear of the view's content */}
        {view?.can_edit && !view.draft && !barOpen && (
          <div className="custom-view-bar-show-row">
            <button className="custom-view-bar-show" title="Show view tools" aria-label="Show view tools" onClick={() => setBarOpen(true)}>
              <SlidersHorizontal size={14} />
            </button>
          </div>
        )}
        {view?.can_edit && (view.draft || barOpen) && (
          <div className="custom-view-bar">
            <span className="muted">{view.name}</span>
            {view.draft && <span className="pill">Draft</span>}
            <span className="spacer" />
            {/* on a phone the bar keeps only the name and the draft/published switch */}
            {!mobile && view.draft && view.unpublished_changes && (
              <>
                {view.status === 'published' && (
                  <button className="btn small" disabled={busy} onClick={() => draftAction('revert')}>Revert to published</button>
                )}
                <button className="btn small primary" disabled={busy} onClick={() => draftAction('publish')}>Publish</button>
              </>
            )}
            {view.status === 'published' && (
              <Link to={{ pathname: '/view/', search: draft ? '' : '?draft=1', hash: location.hash }}>{draft ? 'See published' : 'See draft'}</Link>
            )}
            {!mobile && menu && <Link to={menu.to}>{menu.inMenu ? 'In menu' : 'Add to menu'}</Link>}
            {!mobile && <Link to={`/objects/views/${view.id}`}>Code</Link>}
            {!view.draft && (
              <button className="link-btn custom-view-bar-hide" title="Hide view tools" aria-label="Hide view tools" onClick={() => setBarOpen(false)}>
                <ChevronUp size={16} />
              </button>
            )}
          </div>
        )}
        {!slug && <div className="page"><p className="muted">No view picked. Admins can see every view under <Link to="/objects/views">Views</Link>.</p></div>}
        {error && <div className="page"><div className="error">{error}</div></div>}
        {slug && !error && (!view || starting || !settled) && (
          <Loading className="view-loading muted" />
        )}
        {slug && !error && (
          <div className={`custom-view-stage${settled ? '' : ' laying-out'}`}>
          <iframe
            key={frameKey}
            ref={frameRef}
            className="custom-view-frame"
            // a name for screen readers; a title would also pop up the app's
            // tooltip over the whole view whenever the pointer rests on it
            aria-label={view?.name ?? slug}
            src={FRAME_URL}
            sandbox="allow-scripts"
            // stays hidden (but running) until the view starts drawing, then
            // lays out at its real size, still hidden and out of the page's
            // flow, until its first queries answer, so it shows once, whole
            style={starting ? { height: 0, visibility: 'hidden' } : settled ? { height: fill ? fillHeight : height } : { height: fill ? fillHeight : height, visibility: 'hidden', position: 'absolute', top: 0, left: 0 }}
            onLoad={() => {
              frameLoads.current += 1;
              if (frameLoads.current > 1) setError('This view tried to open another page, so it was stopped.');
            }}
          />
          {!starting && settled && <PreviewLayer previews={previews} sources={view?.preview_sources} onPush={tabsPushed} onCounts={tabsCounted} />}
          </div>
        )}
      </div>
      {panelRecord && slug && !error && (
        <ViewRecordPanel key={`${panelRecord.object}:${panelRecord.id}`} {...panelRecord} onClose={closePanel} onChanged={() => send({ type: 'pcrm:records-changed' })} />
      )}
      {lineEditor && (
        <LineItemsEditor
          parent={{ object: lineEditor.object, id: lineEditor.id }}
          onSaved={() => {
            const e = lineEditorRef.current;
            setLineEditor(null);
            e?.resolve({ saved: true });
            toast();
          }}
          onClose={() => {
            const e = lineEditorRef.current;
            setLineEditor(null);
            e?.resolve({ saved: false });
          }}
        />
      )}
      {bulk?.kind === 'edit' && (
        <BulkEditModal object={bulk.object} schema={bulk.schema} target={{ ids: bulk.ids }}
          onClose={() => { bulkRef.current?.resolve(0); setBulk(null); }}
          onDone={({ length: n }) => { bulkRef.current?.resolve(n); setBulk(null); toast(`${n.toLocaleString()} ${n === 1 ? 'record' : 'records'} updated`); }} />
      )}
      {bulk?.kind === 'delete' && (
        <BulkDeleteModal object={bulk.object} schema={bulk.schema} target={{ ids: bulk.ids }}
          onClose={() => { bulkRef.current?.resolve(0); setBulk(null); }}
          onDone={({ length: n }) => { bulkRef.current?.resolve(n); setBulk(null); toast(`${n.toLocaleString()} ${n === 1 ? 'record' : 'records'} archived`); }} />
      )}
      {emailing && (
        <ViewEmailComposer request={emailing} onDone={(sent) => {
          const e = emailingRef.current;
          setEmailing(null);
          e?.resolve({ sent });
          if (sent) toast('Email sent');
        }} />
      )}
      {blockedOpen && (
        <Modal
          title="Open the file?"
          onClose={() => setBlockedOpen(null)}
          footer={
            <>
              <button className="btn" onClick={() => setBlockedOpen(null)}>Cancel</button>
              <button
                className="btn primary"
                onClick={() => {
                  const id = blockedOpen;
                  setBlockedOpen(null);
                  openFile(id).catch((e: Error) => setError(e.message));
                }}
              >
                Open
              </button>
            </>
          }
        >
          <p className="muted small" style={{ margin: 0 }}>The browser stopped the view from opening a new tab. Open the file here instead.</p>
        </Modal>
      )}
      {leaving && (
        <Modal
          title={leaving.host === window.location.host ? 'Open in a new tab?' : "You're leaving the CRM"}
          onClose={() => finishLink(false)}
          footer={
            <>
              <button className="btn" onClick={() => finishLink(false)}>Cancel</button>
              {/* a real link, so the tap itself opens the tab (phones block tabs opened later) */}
              <a className="btn primary" href={leaving.url} target="_blank" rel="noopener noreferrer" onClick={() => finishLink(true)}>
                Open {leaving.host}
              </a>
            </>
          }
        >
          <p style={{ marginTop: 0 }}>The view "{view?.name ?? slug}" wants to open {leaving.host === window.location.host ? 'a page of this CRM' : <>a page on <strong>{leaving.host}</strong></>} in a new tab.</p>
          <p className="muted small" style={{ wordBreak: 'break-all' }}>{leaving.url.length > 300 ? leaving.url.slice(0, 299) + '…' : leaving.url}</p>
          {leaving.host !== window.location.host && <label className="small" style={{ display: 'flex', alignItems: 'center', gap: 8, marginBottom: 0 }}>
            <input type="checkbox" checked={dontAskAgain} onChange={(e) => setDontAskAgain(e.target.checked)} />
            Don't ask again for {leaving.host}
          </label>}
        </Modal>
      )}
      {asking && (
        <Modal
          title="Allow this view to make changes?"
          onClose={() => answer(false)}
          footer={
            <>
              <button className="btn" onClick={() => answer(false)}>Don't allow</button>
              <button className="btn primary" onClick={() => answer(true)}>Allow</button>
            </>
          }
        >
          <p className="muted small" style={{ marginTop: 0 }}>The view "{asking.by.name}" wants to make this change as you:</p>
          <p style={{ fontWeight: 500 }}>{asking.title}</p>
          {asking.lines.length > 0 && <ul className="small" style={{ margin: 0, paddingLeft: 18 }}>{asking.lines.map((l, i) => <li key={i}>{l}</li>)}</ul>}
          <p className="muted small" style={{ marginBottom: 0 }}>Allowing it lets this view make changes for everyone who uses it, from now on, without asking again. Each person's changes still follow their own permissions.</p>
        </Modal>
      )}
    </>
  );
}
