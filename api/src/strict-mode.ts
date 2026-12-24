import { checkDbLogin, pool } from './db.js';
import { ApiError } from './errors.js';
import { SANDBOX_MODE } from './sandbox-mode.js';

// Strict mode (migration 0172, Settings > Security): for installs that hold
// sensitive data, such as health records. It is PCRM_STRICT_MODE in the
// install's .env, read once at startup, so no CRM admin can turn it off.
// While it is on:
//   - nothing is sent to an outside service until an admin confirms a data
//     protection agreement (such as a BAA) with it (requireVendor)
//   - webhooks, automation fetch() calls (and every redirect they follow) and
//     ai() with an OpenAI or Gemini connection only reach allowed domains
//     (requireAllowedHost); ai() with Anthropic needs the Anthropic agreement
//   - the MCP server and campaign tracking are off unless turned on
// Never call this "HIPAA compliant" in the UI: that depends on the whole setup.

// never in sandbox mode (sandbox-mode.ts): anyone signed in there is an admin
export const STRICT_MODE = !SANDBOX_MODE && /^(1|true|yes|on)$/i.test((process.env.PCRM_STRICT_MODE ?? '').trim());

export const VENDORS = {
  postmark: { name: 'Postmark', usedFor: 'Marketing and one-off emails' },
  google_workspace: { name: 'Google Workspace', usedFor: 'Gmail mailboxes, Google Calendar, Meet recordings' },
  microsoft_365: { name: 'Microsoft 365', usedFor: 'Outlook mailboxes, Outlook Calendar, Teams recordings' },
  zoom: { name: 'Zoom', usedFor: 'Zoom meetings and recordings' },
  anthropic: { name: 'Anthropic', usedFor: 'Card scanner with Claude, ai() in automations, call summaries' },
  google_maps: { name: 'Google Maps Platform', usedFor: 'Address autocomplete' },
  stripe: { name: 'Stripe', usedFor: 'Payments on quotes and forms' },
  twilio: { name: 'Twilio', usedFor: 'Text messages and phone calls with contacts' }
} as const;
export type Vendor = keyof typeof VENDORS;
export const isVendor = (v: unknown): v is Vendor => typeof v === 'string' && Object.hasOwn(VENDORS, v);

export interface SecuritySettings {
  strictMode: boolean;
  strictModeSince: Date | null;
  mcpEnabled: boolean;
  // a copy of MCP tool calls goes to ProfitPad (mcp-usage.ts); never in Strict mode
  mcpUsageSharing: boolean;
  campaignTracking: boolean;
  idleMinutes: number | null;
  maxSessionHours: number | null;
  accessLogDays: number;
}

// ---- cached reads (asked on every request and every send) ------------------------

const TTL_MS = 15_000;
let settingsCache: { at: number; value: SecuritySettings } | null = null;
let agreementsCache: { at: number; value: Set<Vendor> } | null = null;
let domainsCache: { at: number; value: string[] } | null = null;

export function forgetSecuritySettings(): void {
  settingsCache = null;
  agreementsCache = null;
  domainsCache = null;
}

export async function securitySettings(): Promise<SecuritySettings> {
  if (settingsCache && Date.now() - settingsCache.at < TTL_MS) return settingsCache.value;
  const { rows } = await pool.query('select strict_mode_since, mcp_enabled, mcp_usage_sharing, campaign_tracking, idle_minutes, max_session_hours, access_log_days from auth.security_settings');
  const r = rows[0];
  const value: SecuritySettings = {
    strictMode: STRICT_MODE,
    strictModeSince: r?.strict_mode_since ?? null,
    // Strict mode turns these off until an admin turns them on again; the
    // saved value is what the admin picked (null never happens: not null)
    mcpEnabled: r ? r.mcp_enabled : !STRICT_MODE,
    mcpUsageSharing: !STRICT_MODE && Boolean(r?.mcp_usage_sharing),
    campaignTracking: r ? r.campaign_tracking : !STRICT_MODE,
    idleMinutes: r?.idle_minutes ?? null,
    maxSessionHours: r?.max_session_hours ?? null,
    accessLogDays: r?.access_log_days ?? 2190
  };
  settingsCache = { at: Date.now(), value };
  return value;
}

// How often people sign in, set by Super Admins in Settings > Security
// (migration 0178): minutes without use before a session ends, and hours
// after signing in before signing in again. null keeps the built-in policy
// (auth.ts SESSION_POLICY). Strict mode does not change them.
export interface SessionLimits {
  idleMinutes: number | null;
  maxHours: number | null;
}

export async function sessionLimits(): Promise<SessionLimits> {
  const s = await securitySettings();
  return { idleMinutes: s.idleMinutes, maxHours: s.maxSessionHours };
}

export async function idleMinutesOverride(): Promise<number | null> {
  return (await sessionLimits()).idleMinutes;
}

async function agreements(): Promise<Set<Vendor>> {
  if (agreementsCache && Date.now() - agreementsCache.at < TTL_MS) return agreementsCache.value;
  const { rows } = await pool.query('select vendor from auth.vendor_agreements');
  const value = new Set<Vendor>(rows.map((r) => r.vendor));
  agreementsCache = { at: Date.now(), value };
  return value;
}

// The allow list (Settings > Security). Also the hosts landing pages and the
// CRM app may load scripts, styles, fonts, images, frames and connections
// from in Strict mode (strictSourceDomains).
async function outboundDomains(): Promise<string[]> {
  if (domainsCache && Date.now() - domainsCache.at < TTL_MS) return domainsCache.value;
  const { rows } = await pool.query('select domain from auth.outbound_domains order by domain');
  const value = rows.map((r) => r.domain as string);
  domainsCache = { at: Date.now(), value };
  return value;
}

// ---- the checks ---------------------------------------------------------------------

export class StrictModeError extends ApiError {
  constructor(message: string) {
    super(409, message, 'strict_mode_locked');
  }
}

export async function vendorAllowed(vendor: Vendor): Promise<boolean> {
  if (!STRICT_MODE) return true;
  return (await agreements()).has(vendor);
}

// Call before sending anything to an outside service.
export async function requireVendor(vendor: Vendor): Promise<void> {
  if (await vendorAllowed(vendor)) return;
  throw new StrictModeError(`Strict mode is on: an admin must confirm a data protection agreement with ${VENDORS[vendor].name} in Settings > Security before the CRM sends anything to it.`);
}

export const domainCovers = (domain: string, host: string): boolean => host === domain || host.endsWith(`.${domain}`);

export async function hostAllowed(url: string): Promise<boolean> {
  if (!STRICT_MODE) return true;
  let host: string;
  try {
    host = new URL(url).hostname.toLowerCase().replace(/\.$/, '');
  } catch {
    return false;
  }
  return (await outboundDomains()).some((d) => domainCovers(d, host));
}

// In Strict mode, the allowed domains as content sources (landing page CSP,
// the app's image policy); null when Strict mode is off, meaning no limit.
// The table's check constraint already keeps them to plain domain names; the
// filter makes sure nothing else ever reaches a header.
export const SOURCE_DOMAIN_RE = /^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
export async function strictSourceDomains(): Promise<string[] | null> {
  if (!STRICT_MODE) return null;
  return (await outboundDomains()).filter((d) => SOURCE_DOMAIN_RE.test(d));
}

// CSP sources for allowed domains: https only, the domain and its subdomains.
export const cspSources = (domains: string[]): string[] => domains.flatMap((d) => [`https://${d}`, `https://*.${d}`]);

// The CRM's own public addresses (UI_URL, PUBLIC_API_URL, PAGES_URL) as
// origins: always allowed as content sources, since they are this install.
export function ownOrigins(): string[] {
  const out = new Set<string>();
  for (const v of [process.env.UI_URL, process.env.PUBLIC_API_URL, process.env.PAGES_URL]) {
    try {
      if (v?.trim()) out.add(new URL(v.trim()).origin);
    } catch {
      // not an address: skip it
    }
  }
  return [...out];
}

// Strict mode: where the CRM app may load images from besides itself, data:
// and blob: (/v1/me, web/src/lib/strict-csp.ts); null when Strict mode is off.
export async function strictImageSources(): Promise<string[] | null> {
  const domains = await strictSourceDomains();
  return domains ? [...ownOrigins(), ...cspSources(domains)] : null;
}

// Call before sending to an address that is not a confirmed vendor: a
// webhook endpoint, an automation's fetch() (and each redirect it follows),
// ai() with an OpenAI or Gemini connection.
export type OutboundUse = 'webhook' | 'fetch' | 'redirect' | 'ai';
export async function requireAllowedHost(url: string, use: OutboundUse = 'webhook'): Promise<void> {
  if (await hostAllowed(url)) return;
  let host = url;
  try {
    host = new URL(url).hostname;
  } catch {
    // keep the raw text
  }
  const add = 'An admin can add it in Settings > Security.';
  const msg = {
    webhook: `${host} is not an allowed domain. ${add}`,
    fetch: `automations can only fetch() from allowed domains, and ${host} is not one. ${add}`,
    redirect: `fetch() was redirected to ${host}, which is not an allowed domain. ${add}`,
    ai: `ai() sends prompts to ${host}, which is not an allowed domain. An admin can add it in Settings > Security once a data protection agreement with that AI provider is in place.`
  }[use];
  throw new StrictModeError(`Strict mode is on: ${msg}`);
}

export async function requireMcpEnabled(): Promise<void> {
  if ((await securitySettings()).mcpEnabled) return;
  throw new ApiError(403, 'Connecting AI apps (MCP) is turned off for this CRM. An admin can turn it on in Settings > Security.', 'mcp_disabled');
}

// ---- outside services in use --------------------------------------------------------

// Which outside services this CRM is set up to use, so Settings > Security
// can show what Strict mode locked.
export async function vendorsInUse(): Promise<Set<Vendor>> {
  const used = new Set<Vendor>();
  const one = async (sql: string) => (await pool.query(sql)).rows.length > 0;
  const [postmark, google, microsoft, zoom, anthropic, maps, twilio] = await Promise.all([
    one('select 1 from auth.email_settings where enabled and server_token is not null'),
    one(`select 1 from auth.mailbox_providers where provider = 'google' and enabled
         union all select 1 from auth.calendar_connections where provider = 'google' and status = 'active'`),
    one(`select 1 from auth.mailbox_providers where provider = 'microsoft' and enabled
         union all select 1 from auth.calendar_connections where provider = 'microsoft' and status = 'active'`),
    one('select 1 from auth.meeting_settings where zoom_enabled'),
    one(`select 1 from auth.card_scan_settings where reader = 'claude'
         union all select 1 from auth.automation_connections where type = 'anthropic'
         union all select 1 from auth.call_settings, auth.card_scan_settings where summaries and anthropic_key is not null`),
    one('select 1 from auth.address_settings where enabled and google_key is not null'),
    one('select 1 from auth.sms_settings where enabled union all select 1 from auth.call_settings where enabled')
  ]);
  if (postmark) used.add('postmark');
  if (google) used.add('google_workspace');
  if (microsoft) used.add('microsoft_365');
  if (zoom) used.add('zoom');
  if (anthropic) used.add('anthropic');
  if (maps) used.add('google_maps');
  if (twilio) used.add('twilio');
  if (process.env.STRIPE_SECRET_KEY) used.add('stripe');
  return used;
}

// ---- startup ----------------------------------------------------------------------------

// The API's database login must be one that can only act as pc_api
// (pc_api_login on installs). With more (pc_migrator, a superuser) it warns,
// and Settings > Security shows it; in Strict mode it refuses to start.
export async function verifyDbLogin(log: { warn: (msg: string) => void }): Promise<void> {
  const { login, problems } = await checkDbLogin();
  if (!problems.length) return;
  const msg = `the API's database login ${login} ${problems.join(' and ')}; connect as pc_api_login instead (PGUSER and PGPASSWORD, db/bootstrap/001_api_login.sql)`;
  if (STRICT_MODE) throw new Error(`Strict mode: ${msg}`);
  log.warn(msg);
}

// Logs a change of Strict mode (the .env line added or removed) once, and
// keeps the date it was turned on. Turning it on also switches the MCP server
// and campaign tracking off; an admin may turn them on again.
export async function syncStrictMode(log: { info: (msg: string) => void }): Promise<void> {
  const { rows } = await pool.query('select strict_mode from auth.security_settings');
  const was = rows[0]?.strict_mode ?? false;
  if (was === STRICT_MODE) return;
  const inUse = STRICT_MODE ? [...(await vendorsInUse())] : [];
  await pool.query(
    `update auth.security_settings set strict_mode = $1,
       strict_mode_since = case when $1 then now() else null end,
       mcp_enabled = case when $1 then false else mcp_enabled end,
       campaign_tracking = case when $1 then false else campaign_tracking end,
       updated_by = 'system', updated_at = now()
     where id`,
    [STRICT_MODE]
  );
  const agreed = await pool.query('select vendor from auth.vendor_agreements');
  const confirmed = new Set(agreed.rows.map((r) => r.vendor));
  await pool.query(
    `insert into auth.security_events (event, actor, details) values ($1, 'system', $2)`,
    [STRICT_MODE ? 'strict_mode.turned_on' : 'strict_mode.turned_off', JSON.stringify(STRICT_MODE ? { locked: inUse.filter((v) => !confirmed.has(v)) } : {})]
  );
  forgetSecuritySettings();
  log.info(`Strict mode turned ${STRICT_MODE ? 'on' : 'off'}`);
}

// For /v1/me: what the app shell shows admins.
export async function strictModeSummary(): Promise<{ on: boolean; locked: Vendor[] }> {
  if (!STRICT_MODE) return { on: false, locked: [] };
  const [used, agreed] = await Promise.all([vendorsInUse(), agreements()]);
  return { on: true, locked: [...used].filter((v) => !agreed.has(v)) };
}

