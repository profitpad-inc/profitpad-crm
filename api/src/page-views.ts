import type pg from 'pg';
import { pool } from './db.js';
import { TRACKING_PARAMS, trackingFromUrl } from './form-tracking.js';

// Page view analytics (db/migrations/0132_page_views.sql). Websites load
// /p/track.js, the CRM's landing pages are tracked by their shell; both post
// here through POST /v1/public/track (routes/page-views.ts). Forms and booking
// pages send the same visitor id, and a submission that finds or creates a
// contact ties the visitor to it (applySubmission in forms.ts).

type Db = pg.Pool | pg.PoolClient;

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;

// A visitor id from a browser: a v4 UUID, lower case, else null.
export function readVisitorId(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const v = raw.trim().toLowerCase();
  return UUID_RE.test(v) ? v : null;
}

// Crawlers and link previewers that run scripts. Not a full list: just the
// ones that would fill a contact's card with noise.
const BOT_RE = /bot|crawl|spider|slurp|headless|lighthouse|pagespeed|preview|facebookexternalhit|embedly|monitor|pingdom|uptime/i;
export const isBot = (userAgent: string | null | undefined) => !userAgent || BOT_RE.test(userAgent);

const oneLine = (v: unknown, max: number): string | null => {
  if (typeof v !== 'string') return null;
  const s = v.replace(/[\r\n\t]+/g, ' ').trim().slice(0, max);
  return s || null;
};

export interface PageViewInput {
  visitorId: string;
  source: 'website' | 'landing_page';
  url: string;
  title?: unknown;
  referrer?: unknown;
  landingPageId?: string | null;
}

// The page address as stored: http(s) only, no #fragment, at most 2000
// characters. Null for anything else.
export function cleanPageUrl(raw: unknown): URL | null {
  if (typeof raw !== 'string' || raw.length > 4000) return null;
  let u: URL;
  try {
    u = new URL(raw);
  } catch {
    return null;
  }
  if (u.protocol !== 'https:' && u.protocol !== 'http:') return null;
  u.hash = '';
  u.username = '';
  u.password = '';
  return u.href.length <= 2000 ? u : null;
}

// Stores one view. The visitor row is created or touched first; a known
// visitor's view goes straight to its contact.
export async function recordPageView(db: Db, v: PageViewInput): Promise<void> {
  const url = cleanPageUrl(v.url);
  if (!url) return;
  const referrer = cleanPageUrl(v.referrer)?.href ?? null;
  // from the address as sent, so tags after # (/#/page?utm_source=x) count
  // even though the stored url drops the #part
  const tracking = trackingFromUrl(v.url);
  const tags = TRACKING_PARAMS.map((k) => tracking[k] ?? null);
  const cols = TRACKING_PARAMS.join(', ');
  const slots = TRACKING_PARAMS.map((_, i) => `$${9 + i}`).join(', ');
  await db.query(
    `with visitor as (
       insert into auth.web_visitors (visitor_id) values ($1)
       on conflict (visitor_id) do update set last_seen_at = now()
       returning contact_id
     )
     insert into auth.page_views (visitor_id, contact_id, source, landing_page_id, url, host, path, title, referrer, ${cols})
     select $1, contact_id, $2, $3, $4, $5, $6, $7, $8, ${slots} from visitor`,
    [v.visitorId, v.source, v.landingPageId ?? null, url.href, url.host.slice(0, 255), url.pathname.slice(0, 2000), oneLine(v.title, 300), referrer, ...tags]
  );
}

// A form sent from this browser found or created the contact: later views go
// to it, and views not yet tied to anyone move to it. Views already on another
// contact (a shared computer, someone else sent a form before) stay where they
// are.
export async function identifyVisitor(db: Db, visitorId: string, contactId: string): Promise<void> {
  await db.query(
    `insert into auth.web_visitors (visitor_id, contact_id, identified_at) values ($1, $2, now())
     on conflict (visitor_id) do update set contact_id = $2, identified_at = now(), last_seen_at = now()`,
    [visitorId, contactId]
  );
  await db.query('update auth.page_views set contact_id = $2 where visitor_id = $1 and contact_id is null', [visitorId, contactId]);
}

export interface PageViewOut {
  id: string;
  viewed_at: string;
  source: 'website' | 'landing_page';
  url: string;
  host: string;
  path: string;
  title: string | null;
  referrer: string | null;
  landing_page_id: string | null;
  // the campaign tags and click ids that were in the address (TRACKING_PARAMS)
  tracking: Partial<Record<(typeof TRACKING_PARAMS)[number], string>>;
}

// A contact's views, newest first, including those of contacts merged into
// it. Paged by id (before = the last id seen).
export async function contactPageViews(contactId: string, limit: number, before: string | null): Promise<{ results: PageViewOut[]; total: number; first_viewed_at: string | null }> {
  const ids = `select $1::text union select unnest(merged_ids) from crm.pc_0010 where pc_0010_id = $1`;
  const [list, stats] = await Promise.all([
    pool.query(
      `select id::text, viewed_at, source, url, host, path, title, referrer, landing_page_id,
         jsonb_strip_nulls(jsonb_build_object(${TRACKING_PARAMS.map((k) => `'${k}', ${k}`).join(', ')})) as tracking
       from auth.page_views
       where contact_id in (${ids}) and ($2::bigint is null or id < $2)
       order by id desc limit $3`,
      [contactId, before, limit]
    ),
    pool.query(`select count(*)::int as total, min(viewed_at) as first from auth.page_views where contact_id in (${ids})`, [contactId])
  ]);
  return { results: list.rows as PageViewOut[], total: stats.rows[0].total, first_viewed_at: stats.rows[0].first };
}

// ---- consent -------------------------------------------------------------------

// Whether visitors are asked before the CRM tracks them (Settings > Embed
// domains > Tracking consent, ui.settings key "tracking"; docs/gdpr.md).
// Read by /p/track.js and the landing page shell through
// GET /v1/public/track/config. Without the setting the CRM asks.
//   banner  the CRM shows its own banner (websites and landing pages)
//   site    the website's own consent tool calls window.pcrmConsent(true);
//           the CRM's landing pages still show the banner
//   none    no asking (only for visitors outside the EU, UK and similar laws)
// No page view, visitor id or cookie until the visitor accepts.
export type ConsentMode = 'banner' | 'site' | 'none';
export interface TrackingSettings {
  consent: ConsentMode;
  message: string | null;
  privacy_url: string | null;
}

export const DEFAULT_TRACKING: TrackingSettings = { consent: 'banner', message: null, privacy_url: null };
export const CONSENT_MESSAGE_MAX = 500;

export async function loadTrackingSettings(db: Db = pool): Promise<TrackingSettings> {
  const { rows } = await db.query("select value from ui.settings where key = 'tracking'");
  const v = (rows[0]?.value ?? {}) as Partial<TrackingSettings>;
  return {
    consent: v.consent === 'site' || v.consent === 'none' ? v.consent : 'banner',
    message: typeof v.message === 'string' && v.message.trim() ? v.message : null,
    privacy_url: typeof v.privacy_url === 'string' && v.privacy_url ? v.privacy_url : null
  };
}

// Checks a tracking setting; throws a message for the field that is wrong.
export function readTrackingSettings(raw: unknown): TrackingSettings {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (b.consent !== 'banner' && b.consent !== 'site' && b.consent !== 'none') throw new Error('consent must be banner, site or none');
  let message: string | null = null;
  if (b.message !== undefined && b.message !== null && b.message !== '') {
    if (typeof b.message !== 'string') throw new Error('message must be text');
    message = b.message.replace(/\s+/g, ' ').trim();
    if (message.length > CONSENT_MESSAGE_MAX) throw new Error(`the banner text can be ${CONSENT_MESSAGE_MAX} characters at most`);
    if (!message) message = null;
  }
  let privacy: string | null = null;
  if (b.privacy_url !== undefined && b.privacy_url !== null && b.privacy_url !== '') {
    if (typeof b.privacy_url !== 'string') throw new Error('privacy_url must be a web address');
    let url: URL;
    try {
      url = new URL(b.privacy_url.trim());
    } catch {
      throw new Error('the privacy policy link must be a full web address, like https://example.com/privacy');
    }
    if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('the privacy policy link must start with https://');
    if (url.href.length > 500) throw new Error('the privacy policy link is too long');
    privacy = url.href;
  }
  return { consent: b.consent, message, privacy_url: privacy };
}
