import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pool } from './db.js';
import { ApiError, badRequest } from './errors.js';
import { type Principal } from './auth.js';
import { STRICT_MODE, SOURCE_DOMAIN_RE, cspSources, domainCovers, hostAllowed, ownOrigins } from './strict-mode.js';

// Outside code in custom views (docs/plans/view-outside-code.md, parts 2
// and 3; migration 0206). Super Admins list the domains views may load
// scripts, styles, fonts, images and modules from and connect to (Settings >
// Security > View script domains). The view frame is served by the API
// (GET /v1/view-frame, routes/views.ts) with a Content-Security-Policy header
// built from that list on every load; with no domains it is the frame's own
// strict policy, byte for byte. Views import npm packages by pinned URL from
// an allowed domain (import x from 'https://esm.sh/pkg@1.2.3'); the frame
// loads them before the view starts (web/src/view-runtime/main.tsx).

// ---- presets ------------------------------------------------------------------------

// Common services, so nobody has to know their domains. Google Maps: the
// domains the CRM app's own policy allows for the territory map
// (web/vite.config.ts).
export const VIEW_DOMAIN_PRESETS = {
  google_maps: { label: 'Google Maps', domains: ['googleapis.com', 'gstatic.com', 'google.com', 'ggpht.com', 'googleusercontent.com'] },
  esm_sh: { label: 'esm.sh (npm packages as modules)', domains: ['esm.sh'] },
  jsdelivr: { label: 'jsDelivr (npm packages)', domains: ['cdn.jsdelivr.net'] }
} as const;
export type ViewDomainPreset = keyof typeof VIEW_DOMAIN_PRESETS;
export const isViewDomainPreset = (v: unknown): v is ViewDomainPreset => typeof v === 'string' && Object.hasOwn(VIEW_DOMAIN_PRESETS, v);

// "maps.example.com", "*.example.com." or "https://example.com/x" -> "maps.example.com" / "example.com"
export function normalizeDomain(input: unknown): string {
  let d = typeof input === 'string' ? input.trim().toLowerCase() : '';
  d = d.replace(/^[a-z]+:\/\//, '').replace(/[/?#].*$/, '').replace(/:\d+$/, '').replace(/^\*\./, '').replace(/\.$/, '');
  if (!SOURCE_DOMAIN_RE.test(d) || d.length > 253) throw badRequest(`"${String(input ?? '')}" is not a domain: give one such as maps.googleapis.com (it also covers its subdomains)`);
  return d;
}

// ---- the list -----------------------------------------------------------------------

export interface ViewDomainRow {
  domain: string;
  status: 'requested' | 'allowed';
  note: string | null;
  requested_by: string | null;
  requested_at: Date | null;
  added_by: string | null;
  added_at: Date | null;
}

let cache: { at: number; value: string[] } | null = null;
const TTL_MS = 30_000;

export function forgetViewDomains(): void {
  cache = null;
}

// The domains view frames may use: allowed ones, and in Strict mode only
// those also on Strict mode's allowed domains.
export async function viewScriptDomains(): Promise<string[]> {
  if (cache && Date.now() - cache.at < TTL_MS) return cache.value;
  const { rows } = await pool.query<{ domain: string }>("select domain from auth.view_script_domains where status = 'allowed' order by domain");
  const value: string[] = [];
  for (const r of rows) {
    if (!SOURCE_DOMAIN_RE.test(r.domain)) continue;
    if (STRICT_MODE && !(await hostAllowed(`https://${r.domain}/`))) continue;
    value.push(r.domain);
  }
  cache = { at: Date.now(), value };
  return value;
}

export const coveredBy = (domains: string[], host: string): boolean => domains.some((d) => domainCovers(d, host.toLowerCase()));

// Settings > Security: every row, with whether Strict mode holds it back and
// which views name it (their draft or published code).
export async function listViewDomains(): Promise<(ViewDomainRow & { held_back: boolean; used_by: { slug: string; name: string | null }[] })[]> {
  const [{ rows }, views] = await Promise.all([
    pool.query<ViewDomainRow>('select domain, status, note, requested_by, requested_at, added_by, added_at from auth.view_script_domains order by status desc, domain'),
    pool.query<{ slug: string; name: string | null; draft_source: string | null; source: string | null }>(
      "select slug, name, draft_source, source from crm.pc_0055 where record_status = 'active'"
    )
  ]);
  const hostsByView = views.rows.map((v) => ({ slug: v.slug, name: v.name, hosts: new Set([...outsideHosts(v.draft_source ?? ''), ...outsideHosts(v.source ?? '')]) }));
  const out = [];
  for (const r of rows) {
    const held = STRICT_MODE && r.status === 'allowed' && !(await hostAllowed(`https://${r.domain}/`));
    const used = hostsByView.filter((v) => [...v.hosts].some((h) => domainCovers(r.domain, h))).map((v) => ({ slug: v.slug, name: v.name }));
    out.push({ ...r, held_back: held, used_by: used });
  }
  return out;
}

export async function allowViewDomains(domains: string[], actor: string, note: string | null): Promise<void> {
  for (const d of domains) {
    await pool.query(
      `insert into auth.view_script_domains (domain, status, note, added_by, added_at) values ($1, 'allowed', $2, $3, now())
       on conflict (domain) do update set status = 'allowed', added_by = excluded.added_by, added_at = now(),
         note = coalesce(excluded.note, auth.view_script_domains.note)`,
      [d, note, actor]
    );
  }
  forgetViewDomains();
}

export async function removeViewDomain(domain: string): Promise<boolean> {
  const { rowCount } = await pool.query('delete from auth.view_script_domains where domain = $1', [domain]);
  forgetViewDomains();
  return (rowCount ?? 0) > 0;
}

// MCP request_view_domain: the AI building a view asks; a Super Admin allows.
export async function requestViewDomains(p: Principal, input: { domain?: string; preset?: string; reason?: string }): Promise<Record<string, unknown>> {
  const reason = (input.reason ?? '').trim().slice(0, 500) || null;
  let domains: string[];
  if (input.preset !== undefined) {
    if (!isViewDomainPreset(input.preset)) throw badRequest(`unknown preset "${input.preset}": ${Object.keys(VIEW_DOMAIN_PRESETS).join(', ')}`);
    domains = [...VIEW_DOMAIN_PRESETS[input.preset].domains];
  } else if (input.domain !== undefined) {
    domains = [normalizeDomain(input.domain)];
  } else {
    throw badRequest('give a domain or a preset');
  }
  for (const d of domains) {
    await pool.query(
      `insert into auth.view_script_domains (domain, status, note, requested_by, requested_at) values ($1, 'requested', $2, $3, now())
       on conflict (domain) do update set note = coalesce(excluded.note, auth.view_script_domains.note),
         requested_by = excluded.requested_by, requested_at = now()
       where auth.view_script_domains.status = 'requested'`,
      [d, reason, p.actor]
    );
  }
  const { rows } = await pool.query<{ domain: string; status: string }>('select domain, status from auth.view_script_domains where domain = any($1) order by domain', [domains]);
  const effective = await viewScriptDomains();
  const result = rows.map((r) => ({
    domain: r.domain,
    status: r.status === 'allowed' ? (effective.includes(r.domain) ? 'allowed' : 'held_back_by_strict_mode') : 'requested'
  }));
  const waiting = result.filter((r) => r.status !== 'allowed');
  const url = viewDomainsUrl();
  return {
    domains: result,
    settings_url: url,
    message: waiting.length === 0
      ? 'Already allowed: views can load from these domains now.'
      : `Tell the user: a Super Admin has to allow ${waiting.map((r) => r.domain).join(', ')} in Settings > Security > View script domains (${url}) before the view can load from ${waiting.length === 1 ? 'it' : 'them'}.${waiting.some((r) => r.status === 'held_back_by_strict_mode') ? ' Strict mode is on, so each also has to be on Settings > Security > Allowed domains.' : ''} Scripts from an allowed domain can see the data shown in any view that loads them.`
  };
}

export const viewDomainsUrl = () => `${(process.env.UI_URL ?? '').replace(/\/$/, '')}/settings/security#view-script-domains`;

// ---- URL imports (part 3) ----------------------------------------------------------

export const MAX_URL_IMPORTS = 20;
const URL_RE = /^https:\/\/([a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+)(\/[^\s'"`#?]*)(\?[^\s'"`#]*)?$/;
// a package with an exact version in the path: /pkg@1.2.3, /@scope/pkg@1.2.3-beta.1, /npm/pkg@1.2.3/+esm
const PINNED_RE = /(^|\/)(@[a-z0-9._-]+\/)?[a-z0-9._-]+@\d+\.\d+\.\d+(-[0-9a-z.-]+)?(?=[/?]|$)/i;

export const isUrlImport = (spec: string): boolean => spec.startsWith('https://') || spec.startsWith('http://');

// Why a URL import is refused, or null when its form is fine. Whether its
// domain is allowed is checked separately (a warning when saving: an admin
// may allow it later).
export function urlImportProblem(spec: string): string | null {
  if (!spec.startsWith('https://')) return `"${spec}": imports from the web must use https://`;
  const m = URL_RE.exec(spec);
  if (!m) return `"${spec}" is not a module address views can import (https://host/path, no #fragment)`;
  const path = m[5] + (m[6] ?? '');
  if (!PINNED_RE.test(path)) return `"${spec}" has no exact version: pin the package, e.g. https://esm.sh/canvas-confetti@1.9.3 (not @latest, @1 or a range), so the view never changes under you`;
  return null;
}

export const urlHost = (spec: string): string => {
  try {
    return new URL(spec).hostname.toLowerCase();
  } catch {
    return '';
  }
};

// The compiled module's URL requires, in order, once each.
export function urlImports(code: string): string[] {
  const out: string[] = [];
  for (const m of code.matchAll(/\brequire\(\s*(['"])(https?:\/\/[^'"]+)\1\s*\)/g)) if (!out.includes(m[2])) out.push(m[2]);
  return out;
}

// Hosts a view's code loads from: its URL imports and loadScript('https://...')
// calls with a literal address. Links (openUrl, ExternalLink, <a href>) are
// not loads and are left out.
export function outsideHosts(source: string): string[] {
  const hosts = new Set<string>();
  for (const m of source.matchAll(/\bfrom\s+(['"])(https:\/\/[^'"]+)\1/g)) hosts.add(urlHost(m[2]));
  for (const m of source.matchAll(/\bimport\s*\(\s*(['"])(https:\/\/[^'"]+)\1/g)) hosts.add(urlHost(m[2]));
  for (const m of source.matchAll(/\bloadScript\(\s*(['"`])(https:\/\/[^'"`$]+)/g)) hosts.add(urlHost(m[2]));
  hosts.delete('');
  return [...hosts];
}

// Warnings for save_view_draft: hosts the code loads from that views may not
// use yet.
export async function outsideCodeWarnings(source: string | null): Promise<string[]> {
  if (!source) return [];
  const hosts = outsideHosts(source);
  if (!hosts.length) return [];
  const allowed = await viewScriptDomains();
  const missing = hosts.filter((h) => !coveredBy(allowed, h));
  if (!missing.length) return [];
  return [`The code loads from ${missing.join(', ')}, which ${missing.length === 1 ? 'is' : 'are'} not an allowed view script domain, so ${missing.length === 1 ? 'it' : 'they'} will not load. Ask for ${missing.length === 1 ? 'it' : 'them'} with request_view_domain (a preset when there is one) and pass its message to the user.`];
}

// ---- the frame ----------------------------------------------------------------------

// The built view frame (web/public/view-frame/index.html, served by the UI).
// Read from VIEW_FRAME_FILE, or fetched from VIEW_FRAME_URL or UI_URL, or in
// local development read from this checkout; kept 5 minutes.
let frameHtml: { html: string; at: number } | null = null;

export async function loadFrameHtml(): Promise<string> {
  if (frameHtml && Date.now() - frameHtml.at < 5 * 60_000) return frameHtml.html;
  let html: string;
  if (process.env.VIEW_FRAME_FILE) {
    html = await readFile(process.env.VIEW_FRAME_FILE, 'utf8');
  } else {
    const url = process.env.VIEW_FRAME_URL || (process.env.UI_URL ? `${process.env.UI_URL.replace(/\/$/, '')}/view-frame/index.html` : '');
    let fetched: string | null = null;
    if (url) {
      const res = await fetch(url, { signal: AbortSignal.timeout(10_000) }).catch(() => null);
      if (res?.ok) fetched = await res.text();
    }
    if (fetched === null) {
      // api/src or api/dist -> web/public/view-frame (a local checkout)
      fetched = await readFile(new URL('../../web/public/view-frame/index.html', import.meta.url), 'utf8').catch(() => null);
    }
    if (fetched === null) throw new ApiError(503, `the view frame could not be loaded (${url || 'set VIEW_FRAME_URL or UI_URL'})`, 'not_configured');
    html = fetched;
  }
  frameHtml = { html, at: Date.now() };
  return html;
}

const META_CSP_RE = /<meta\s+http-equiv=["']Content-Security-Policy["'][^>]*>\s*/i;

// The frame's HTML without its own <meta> policy (two policies would both
// apply, the stricter winning), and the hashes of its inline scripts (the
// runtime and the import map), which the header policy allows.
export function frameParts(html: string): { html: string; scriptHashes: string[] } {
  const scriptHashes: string[] = [];
  for (const m of html.matchAll(/<script(\s[^>]*)?>([\s\S]*?)<\/script>/gi)) {
    if (/\ssrc\s*=/i.test(m[1] ?? '')) continue;
    scriptHashes.push(`'sha256-${createHash('sha256').update(m[2]).digest('base64')}'`);
  }
  return { html: html.replace(META_CSP_RE, ''), scriptHashes };
}

// The frame's policy. With no domains it is the build's own (vite.frame.config.ts);
// each allowed domain (and its subdomains, https only) is added for scripts,
// styles, fonts, images, media, connections, workers and frames, plus blob:
// and 'wasm-unsafe-eval' (Google Maps' workers and label renderer) and data:
// scripts (the import map's React shims, part 3). ancestors: who may frame it.
export function frameCsp(scriptHashes: string[], domains: string[], ancestors: string[] | null): string {
  const src = cspSources(domains);
  const any = src.length > 0;
  const list = (...parts: (string | false)[]) => parts.filter(Boolean).join(' ');
  return [
    "default-src 'none'",
    `script-src ${list(...scriptHashes, "'unsafe-eval'", any && "'wasm-unsafe-eval'", any && 'blob:', any && 'data:', ...src)}`,
    `style-src ${list("'unsafe-inline'", ...src)}`,
    `img-src ${list('data:', 'blob:', ...src)}`,
    `font-src ${list('data:', ...src)}`,
    `connect-src ${any ? list(...src, 'data:', 'blob:') : "'none'"}`,
    ...(any ? [`media-src ${list('data:', 'blob:', ...src)}`, `worker-src ${list('blob:', ...src)}`, `frame-src ${list(...src)}`] : []),
    "base-uri 'none'",
    "form-action 'none'",
    ...(ancestors ? [`frame-ancestors ${ancestors.length ? ancestors.join(' ') : "'none'"}`] : [])
  ].join('; ');
}

// What GET /v1/view-frame sends: the HTML and its policy, framed only by the
// CRM itself ('self' covers the UI when the API shares its address, as in
// the install and in local development behind Vite's proxy).
// etag covers both, so a browser keeps its copy until either changes (weak:
// the proxies compress it). The hashing is done once per build of the frame.
let parts: { built: string; html: string; scriptHashes: string[]; hash: string } | null = null;

export async function viewFrameResponse(): Promise<{ html: string; csp: string; etag: string }> {
  const built = await loadFrameHtml();
  if (parts?.built !== built) {
    const p = frameParts(built);
    parts = { built, ...p, hash: createHash('sha256').update(p.html).digest('base64url') };
  }
  const { html, scriptHashes, hash } = parts;
  const csp = frameCsp(scriptHashes, await viewScriptDomains(), ["'self'", ...ownOrigins()]);
  return { html, csp, etag: `W/"${createHash('sha256').update(hash).update(csp).digest('base64url')}"` };
}

// If-None-Match may list several, or be *
export function sameEtag(ifNoneMatch: string | undefined, etag: string): boolean {
  const bare = (t: string) => t.trim().replace(/^W\//, '');
  return !!ifNoneMatch && ifNoneMatch.split(',').some((t) => t.trim() === '*' || bare(t) === bare(etag));
}
