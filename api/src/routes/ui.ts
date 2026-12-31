import { readyChannels } from '../sms/channels.js';
import { loadSmsConsentSettings, readSmsConsentSettings, smsConsentField, termsConsentField, type SmsConsentSettings } from '../sms/consent.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import type { FastifyInstance, FastifyRequest } from 'fastify';
import { pool } from '../db.js';
import { badRequest, forbidden, notFound } from '../errors.js';
import { grantedPermissions, noneHidden, requirePermission, requireScope, type Principal } from '../auth.js';
import { compileFilterGroups, type FilterGroup } from '../search.js';
import { filterAssociationContext } from '../records.js';
import { logEvent } from '../audit.js';
import { approveFields, approveUrl, canApprove, requestFields } from '../approval.js';
import { getObject, getProperty, getRegistry, type ObjectDef } from '../registry.js';
import { clearAllowedOriginsCache, normalizeOrigin } from './public.js';
import { ICON_NAMES } from '../icons.js';
import { readTrackingSettings, type TrackingSettings } from '../page-views.js';
import { photoInfo } from '../user-photos.js';
import { idleMinutesOverride, securitySettings, strictModeSummary, strictImageSources } from '../strict-mode.js';
import { noteTimeZone } from '../maintenance.js';

// Admins: keys with the admin scope, or user keys whose roles include an admin role.
export function isAdmin(p: Principal): boolean {
  return p.scopes.has('admin') || (p.userId !== null && p.permissions === null);
}

function requireAdmin(p: Principal): void {
  if (!isAdmin(p)) throw forbidden('only admins can change this');
}

function canRead(p: Principal, obj: ObjectDef): boolean {
  return !p.permissions || p.permissions.objects.get(obj.object_type_id)?.read === true;
}

// ---- theme -----------------------------------------------------------------

export const THEME_KEYS = [
  'primary', 'sidebar_background', 'sidebar_text', 'sidebar_active', 'page_background', 'surface', 'text', 'muted_text', 'border'
] as const;

function validateTheme(value: unknown): Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw badRequest('theme must be an object of colors');
  for (const [k, v] of Object.entries(value)) {
    if (!(THEME_KEYS as readonly string[]).includes(k)) throw badRequest(`unknown theme color "${k}" (allowed: ${THEME_KEYS.join(', ')})`);
    if (typeof v !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(v)) throw badRequest(`theme color "${k}" must look like #1a2b3c`);
  }
  return value as Record<string, string>;
}

// Defaults, kept in step with web/src/lib/theme.ts (DEFAULT_THEME,
// DEFAULT_DARK_THEME, DEFAULT_DROPDOWN_COLORS). Saved settings hold only what
// the admin changed on top of these.
export const DEFAULT_THEME: Record<string, string> = {
  primary: '#1d4ed8', sidebar_background: '#0f172a', sidebar_text: '#f1f5f9', sidebar_active: '#26344d',
  page_background: '#ffffff', surface: '#eef1f5', text: '#0b1220', muted_text: '#475467', border: '#cfd6df'
};
export const DEFAULT_DARK_THEME: Record<string, string> = {
  primary: '#3b76ef', sidebar_background: '#0a0f1a', sidebar_text: '#e2e8f0', sidebar_active: '#1e2a40',
  page_background: '#161b26', surface: '#0f131c', text: '#e6eaf0', muted_text: '#9aa4b4', border: '#2e3646'
};
export const DEFAULT_DROPDOWN_COLORS = [
  '#ef4444', '#f97316', '#f59e0b', '#eab308', '#84cc16', '#22c55e', '#10b981', '#14b8a6',
  '#06b6d4', '#0ea5e9', '#3b82f6', '#6366f1', '#8b5cf6', '#d946ef', '#ec4899', '#6b7280'
];

export interface ThemeState {
  light: Record<string, string>;
  dark: Record<string, string>;
  dropdown_colors: string[];
  has_logo: boolean;
}

// the colours in use (saved settings over the defaults), as Settings > Branding shows them
export async function loadTheme(): Promise<ThemeState> {
  const { rows } = await pool.query<{ key: string; value: any }>(
    "select key, value from ui.settings where key in ('theme', 'theme_dark', 'dropdown_colors', 'logo')"
  );
  const s = Object.fromEntries(rows.map((r) => [r.key, r.value]));
  return {
    light: { ...DEFAULT_THEME, ...(s.theme ?? {}) },
    dark: { ...DEFAULT_DARK_THEME, ...(s.theme_dark ?? {}) },
    dropdown_colors: s.dropdown_colors?.colors ?? [...DEFAULT_DROPDOWN_COLORS],
    has_logo: !!s.logo?.image
  };
}

export interface ThemeChanges {
  light?: Record<string, string>;
  dark?: Record<string, string>;
  dropdown_colors?: string[];
  reset?: ('light' | 'dark' | 'dropdown_colors')[];
}

// Changes some colours, keeping the rest. reset puts a palette back to the
// defaults first, so reset plus colours gives the defaults with those changes.
export async function updateTheme(p: Principal, changes: ThemeChanges, req?: FastifyRequest): Promise<ThemeState> {
  requireAdmin(p);
  const current = await loadTheme();
  const reset = new Set(changes.reset ?? []);
  const lower = (o: Record<string, string>) => Object.fromEntries(Object.entries(o).map(([k, v]) => [k, typeof v === 'string' ? v.toLowerCase() : v]));
  if (reset.has('light') || changes.light) {
    await saveSetting(p, 'theme', { ...(reset.has('light') ? DEFAULT_THEME : current.light), ...lower(changes.light ?? {}) }, req);
  }
  if (reset.has('dark') || changes.dark) {
    await saveSetting(p, 'theme_dark', { ...(reset.has('dark') ? DEFAULT_DARK_THEME : current.dark), ...lower(changes.dark ?? {}) }, req);
  }
  if (reset.has('dropdown_colors') || changes.dropdown_colors) {
    await saveSetting(p, 'dropdown_colors', { colors: changes.dropdown_colors ?? DEFAULT_DROPDOWN_COLORS }, req);
  }
  return loadTheme();
}

// ---- dropdown colours --------------------------------------------------------

// The 16 colours offered when picking a dropdown choice's colour, in order.
function validateDropdownColors(value: unknown): { colors: string[] } {
  const raw = (value as { colors?: unknown } | null)?.colors;
  if (!Array.isArray(raw) || raw.length !== 16) throw badRequest('colors must be a list of exactly 16 colors');
  for (const c of raw) if (typeof c !== 'string' || !/^#[0-9a-fA-F]{6}$/.test(c)) throw badRequest(`dropdown color "${String(c)}" must look like #1a2b3c`);
  return { colors: raw.map((c: string) => c.toLowerCase()) };
}

// ---- logo --------------------------------------------------------------------

// The workspace's logo (Settings > Branding), shown in the sidebar, the phone header
// and the login page. Stored inline as a data URL: the page shrinks raster
// images to 256px before sending, so they stay small. image null = the CRM mark.
const LOGO_MAX = 300 * 1024;

function validateLogo(value: unknown): { image: string | null } {
  const raw = (value as { image?: unknown } | null)?.image;
  if (raw === null || raw === undefined || raw === '') return { image: null };
  if (typeof raw !== 'string' || !/^data:image\/(png|jpeg|webp|gif|svg\+xml);base64,[A-Za-z0-9+/]+=*$/.test(raw)) {
    throw badRequest('image must be a base64 data URL of a PNG, JPEG, WebP, GIF or SVG image');
  }
  if (raw.length > LOGO_MAX) throw badRequest('the logo is too large (300 KB at most)');
  return { image: raw };
}

// Saves one portal setting (theme, theme_dark, dropdown_colors, logo) after
// checking it. req, when there is one, records the change in the security log.
export async function saveSetting(p: Principal, key: string, body: unknown, req?: FastifyRequest): Promise<unknown> {
  requireAdmin(p);
  const validators: Record<string, (v: unknown) => unknown> = {
    theme: validateTheme, theme_dark: validateTheme, dropdown_colors: validateDropdownColors, logo: validateLogo
  };
  const validate = validators[key];
  if (!validate) throw badRequest('unknown setting (supported: theme, theme_dark, dropdown_colors, logo, forms, tracking)');
  const value = await validate(body);
  await pool.query(
    `insert into ui.settings (key, value, updated_by) values ($1, $2, $3)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [key, JSON.stringify(value), p.actor]
  );
  if (req) await logEvent(req, 'settings.updated', { target: { type: 'setting', id: key } });
  return value;
}

// ---- forms -------------------------------------------------------------------

// Websites allowed to embed forms and booking pages (Settings, Embed
// domains). Stored as origins; full URLs are cut down to scheme://host[:port].
// Websites added from outside the CRM (an AI over MCP, an API key) wait in
// pending_origins until an admin signed in to the CRM allows them (approval.ts).
interface PendingOrigin {
  origin: string;
  requested_by: string;
  requested_via: string | null;
  requested_at: string;
}

export interface FormsSettings {
  allowed_origins: string[];
  pending_origins: PendingOrigin[];
}

export const EMBED_DOMAINS_URL = approveUrl('embed-domains', 'pending');

function readOrigins(raw: unknown, field: string): string[] {
  if (!Array.isArray(raw) || raw.length > 100) throw badRequest(`${field} must be a list of at most 100 websites`);
  const origins = new Set<string>();
  for (const r of raw) {
    const o = typeof r === 'string' ? normalizeOrigin(r) : null;
    if (!o) throw badRequest(`"${String(r)}" is not a website address like https://www.example.com`);
    origins.add(o);
  }
  return [...origins];
}

export async function loadFormsSettings(): Promise<FormsSettings> {
  const { rows } = await pool.query("select value from ui.settings where key = 'forms'");
  const v = rows[0]?.value ?? {};
  return { allowed_origins: v.allowed_origins ?? [], pending_origins: v.pending_origins ?? [] };
}

// Saves the embed domains: allowed_origins is the whole list wanted, and
// pending_origins (optional) the waiting websites to keep. From an admin
// signed in to the CRM the list is saved as given; from anywhere else
// removals apply and new websites are added to pending_origins instead.
export async function saveEmbedDomains(p: Principal, body: unknown, req?: FastifyRequest): Promise<FormsSettings & { requested: string[]; approve_url?: string }> {
  requirePermission(p, 'integrations');
  const b = (body ?? {}) as { allowed_origins?: unknown; pending_origins?: unknown };
  const wanted = readOrigins(b.allowed_origins, 'allowed_origins');
  const keep = b.pending_origins === undefined ? null : new Set(readOrigins(b.pending_origins, 'pending_origins'));
  const current = await loadFormsSettings();
  const approver = canApprove(p);
  const allowed = approver ? wanted : current.allowed_origins.filter((o) => wanted.includes(o));
  const added = wanted.filter((o) => !current.allowed_origins.includes(o));
  if (approver && added.length) approveFields(p);
  const requested = approver ? [] : added.filter((o) => !current.pending_origins.some((x) => x.origin === o));
  const ask = requestFields(p);
  const pending = [
    ...current.pending_origins.filter((x) => !allowed.includes(x.origin) && (!keep || keep.has(x.origin))),
    ...requested.map((origin) => ({ origin, requested_by: ask.requested_by, requested_via: ask.requested_via, requested_at: ask.requested_at.toISOString() }))
  ];
  if (pending.length > 100) throw badRequest('at most 100 websites can wait for approval');
  const value: FormsSettings = { allowed_origins: allowed, pending_origins: pending };
  await pool.query(
    `insert into ui.settings (key, value, updated_by) values ('forms', $1, $2)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [JSON.stringify(value), p.actor]
  );
  clearAllowedOriginsCache();
  const log = (event: 'settings.updated' | 'embed_domain.requested' | 'embed_domain.approved', details: Record<string, unknown>) => req
    ? logEvent(req, event, { target: { type: 'setting', id: 'forms' }, details })
    : pool.query(
      `insert into auth.security_events (event, actor, user_agent, target_type, target_id, details) values ($1, $2, $3, 'setting', 'forms', $4)`,
      [event, p.actor, p.oauth?.clientName ?? null, JSON.stringify({ ...details, ...(p.oauth ? { via: p.oauth.clientName } : {}) })]
    );
  await log('settings.updated', { value });
  if (requested.length) await log('embed_domain.requested', { origins: requested });
  if (approver && added.length) await log('embed_domain.approved', { origins: added });
  return { ...value, requested, ...(pending.length ? { approve_url: EMBED_DOMAINS_URL } : {}) };
}

// ---- text message consent on forms ---------------------------------------------

async function saveSmsConsent(p: Principal, body: unknown, req: FastifyRequest): Promise<SmsConsentSettings> {
  requirePermission(p, 'integrations');
  requireNotSandbox('sms');
  let value: SmsConsentSettings;
  try {
    value = readSmsConsentSettings(body);
  } catch (err) {
    throw badRequest((err as Error).message);
  }
  await pool.query(
    `insert into ui.settings (key, value, updated_by) values ('sms_consent', $1, $2)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [JSON.stringify(value), p.actor]
  );
  await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'sms_consent' }, details: { value } });
  return value;
}

// ---- sidebar menus -----------------------------------------------------------

type NavItem =
  | { type: 'home' | 'divider' }
  | { type: 'object'; object: string; label?: string }
  | { type: 'view'; object: string; view_id: number; label?: string }
  | { type: 'custom_view'; slug: string; label?: string }
  // the business card scanner page (/scan)
  | { type: 'card_scanner'; label?: string }
  // icon: a Lucide name (kebab case); without one the sidebar draws a folder
  | { type: 'section'; label: string; icon?: string; items: NavItem[] }
  // hotbar only: opens the full menu as a drawer
  | { type: 'menu' };

async function validateNav(items: unknown, depth = 0): Promise<NavItem[]> {
  if (!Array.isArray(items) || items.length > 100) throw badRequest('items must be an array of at most 100 menu items');
  const out: NavItem[] = [];
  for (const raw of items) {
    const it = raw as Record<string, unknown>;
    const label = it.label === undefined ? undefined : String(it.label);
    if (label !== undefined && (label.length < 1 || label.length > 63)) throw badRequest('menu labels must be 1 to 63 characters');
    switch (it.type) {
      case 'home':
      case 'divider':
        out.push({ type: it.type });
        break;
      case 'object': {
        const obj = await getObject(String(it.object));
        out.push({ type: 'object', object: obj.api_name, ...(label ? { label } : {}) });
        break;
      }
      case 'view': {
        const obj = await getObject(String(it.object));
        const { rows } = await pool.query('select 1 from ui.views where id = $1 and object_type_id = $2', [it.view_id, obj.object_type_id]);
        if (rows.length === 0) throw badRequest(`view ${it.view_id} does not exist on ${obj.api_name}`);
        out.push({ type: 'view', object: obj.api_name, view_id: Number(it.view_id), ...(label ? { label } : {}) });
        break;
      }
      // a custom view (crm.pc_0055, /view/#slug); hidden for users who cannot open it
      case 'custom_view': {
        const { rows } = await pool.query("select slug from crm.pc_0055 where lower(slug) = lower($1) and record_status = 'active'", [String(it.slug ?? '')]);
        if (rows.length === 0) throw badRequest(`custom view "${String(it.slug)}" does not exist`);
        out.push({ type: 'custom_view', slug: rows[0].slug, ...(label ? { label } : {}) });
        break;
      }
      case 'card_scanner':
        out.push({ type: 'card_scanner', ...(label ? { label } : {}) });
        break;
      case 'section':
        if (depth > 0) throw badRequest('sections cannot be nested');
        if (!label) throw badRequest('sections need a label');
        if (it.icon != null && !ICON_NAMES.has(String(it.icon))) throw badRequest(`"${String(it.icon)}" is not a Lucide icon name`);
        out.push({ type: 'section', label, ...(it.icon != null ? { icon: String(it.icon) } : {}), items: await validateNav(it.items ?? [], depth + 1) });
        break;
      default:
        throw badRequest(`unknown menu item type "${String(it.type)}"`);
    }
  }
  return out;
}

// The mobile hotbar: up to HOTBAR_MAX items (Search is always added after them). The first is always menu
// (opens the full menu) or home (on the home page it turns into menu), so Settings and Mentions stay reachable
// on a phone; then links and sections (open a sheet of their links) in any order. Stored whole in bottom_items.
export const HOTBAR_MAX = 4;
const isHotbarLead = (it: NavItem | undefined) => it?.type === 'menu' || it?.type === 'home';

function storedHotbar(items: unknown): NavItem[] {
  return (Array.isArray(items) ? items : []) as NavItem[];
}

async function validateBottom(items: unknown): Promise<NavItem[]> {
  if (!Array.isArray(items) || items.length > HOTBAR_MAX) throw badRequest(`bottom must be an array of at most ${HOTBAR_MAX} items`);
  const out: NavItem[] = [];
  for (const it of items) {
    if ((it as { type?: unknown })?.type === 'menu') out.push({ type: 'menu' });
    else out.push(...(await validateNav([it])));
  }
  if (out.some((it) => it.type === 'divider')) throw badRequest('the hotbar cannot hold dividers (sections in it can)');
  if (!isHotbarLead(out[0])) throw badRequest('the hotbar must start with menu or home');
  if (out.slice(1).some(isHotbarLead)) throw badRequest('menu and home can only be the first hotbar item');
  return out;
}

// ---- menu groups and who may change their own menu ----------------------------

export type MenuBody = { items: unknown; bottom?: unknown; more_hidden?: unknown; landing?: unknown };

// the start page: where the bare CRM address (/) sends people who see this menu. Home, or one link
// (object, saved view, custom view or the card scanner) in the same shape as a sidebar item.
const LANDING_TYPES = new Set(['home', 'object', 'view', 'custom_view', 'card_scanner']);
async function validateLanding(raw: unknown): Promise<NavItem> {
  const type = (raw as { type?: unknown } | null)?.type;
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw) || !LANDING_TYPES.has(String(type))) {
    throw badRequest('landing must be {"type":"home"} or one object, view, custom_view or card_scanner link');
  }
  const [item] = await validateNav([raw]);
  // a label means nothing on a start page
  const { label: _label, ...rest } = item as NavItem & { label?: string };
  return rest as NavItem;
}
const HOME: NavItem = { type: 'home' };

// objects left out of the sidebar's More menu (api_names); they stay reachable everywhere else.
// The entry "*" turns More off altogether; the object entries are kept for when it is turned back on.
export const MORE_OFF = '*';
async function validateMoreHidden(list: unknown): Promise<string[]> {
  if (!Array.isArray(list) || list.length > 500) throw badRequest('more_hidden must be an array of object api_names (or "*" to turn More off)');
  const out = new Set<string>();
  for (const o of list) out.add(o === MORE_OFF ? MORE_OFF : (await getObject(String(o))).api_name);
  return [...out];
}

// bottom is the whole hotbar, Menu or Home first.
async function validateMenuBody(body: MenuBody | undefined) {
  const items = await validateNav(body?.items);
  const bottom = body?.bottom === undefined ? null : await validateBottom(body.bottom);
  const moreHidden = body?.more_hidden === undefined ? null : await validateMoreHidden(body.more_hidden);
  const landing = body?.landing === undefined ? null : await validateLanding(body.landing);
  return { items, bottom, moreHidden, landing };
}

async function everyoneCanCustomize(): Promise<boolean> {
  const { rows } = await pool.query("select value from ui.settings where key = 'nav_access'");
  return rows[0]?.value?.everyone_can_customize === true;
}

// Super Admins may always change their own menu, even in a group that does not
// allow it; others when their group allows it, or with no group, when the
// everyone setting does. Keys without a user have no own menu.
export async function navAccess(p: Principal): Promise<{ canEdit: boolean; group: { id: string; name: string; members_can_customize: boolean } | null }> {
  if (!p.userId) return { canEdit: false, group: null };
  const { rows } = await pool.query(
    `select g.id, g.name, g.members_can_customize from ui.nav_group_members m join ui.nav_groups g on g.id = m.group_id where m.user_id = $1`,
    [p.userId]
  );
  const group = rows[0] ?? null;
  const canEdit = isAdmin(p) || (group ? group.members_can_customize : await everyoneCanCustomize());
  return { canEdit, group };
}

// what a user sees: their own menu (only when they may change it), else their group's, else the default
async function effectiveMenu(userId: string | null, ownAllowed: boolean) {
  const { rows } = await pool.query(
    `select scope, items, bottom_items, more_hidden, landing from ui.nav_menus
     where (scope = 'user' and user_id = $1 and $2)
        or (scope = 'group' and group_id = (select group_id from ui.nav_group_members where user_id = $1))
        or scope = 'default'
     order by case scope when 'user' then 0 when 'group' then 1 else 2 end limit 1`,
    [userId, ownAllowed]
  );
  const m = rows[0];
  return {
    source: (m?.scope ?? 'default') as 'default' | 'group' | 'user', items: m?.items ?? [],
    bottom: m ? storedHotbar(m.bottom_items) : [{ type: 'menu' }], more_hidden: (m?.more_hidden ?? []) as string[],
    landing: (m?.landing ?? HOME) as NavItem
  };
}

// a new own menu without a bottom bar (or More list) copies the one the user sees now (their group's or the default)
async function saveUserMenu(userId: string, body: MenuBody | undefined, actor: string) {
  const { items, bottom, moreHidden, landing } = await validateMenuBody(body);
  const fallback = `(select bottom_items, more_hidden, landing from ui.nav_menus
     where (scope = 'group' and group_id = (select group_id from ui.nav_group_members where user_id = $1)) or scope = 'default'
     order by (scope = 'group') desc limit 1)`;
  const { rows } = await pool.query(
    `insert into ui.nav_menus (scope, user_id, items, bottom_items, more_hidden, landing, updated_by)
     select 'user', $1, $2, coalesce($3, f.bottom_items, '[{"type":"menu"}]'), coalesce($5, f.more_hidden, '[]'),
       coalesce($6, f.landing, '{"type":"home"}'), $4
     from (select 1) one left join ${fallback} f on true
     on conflict (user_id) where scope = 'user' do update
       set items = excluded.items, bottom_items = coalesce($3, ui.nav_menus.bottom_items),
         more_hidden = coalesce($5, ui.nav_menus.more_hidden), landing = coalesce($6, ui.nav_menus.landing),
         updated_at = now(), updated_by = excluded.updated_by
     returning bottom_items, more_hidden, landing`,
    [userId, JSON.stringify(items), bottom && JSON.stringify(bottom), actor, moreHidden && JSON.stringify(moreHidden), landing && JSON.stringify(landing)]
  );
  return { source: 'user' as const, items, bottom: storedHotbar(rows[0].bottom_items), more_hidden: rows[0].more_hidden, landing: rows[0].landing };
}

// Every menu (default, groups, users' own), the groups with their members, and the everyone setting.
export async function listMenus(p: Principal) {
  requireAdmin(p);
  const [menus, groups, everyone] = await Promise.all([
    pool.query(
      `select m.scope, m.user_id, u.name as user_name, m.group_id, m.items, m.bottom_items as bottom, m.more_hidden, m.landing, m.updated_at, m.updated_by
       from ui.nav_menus m left join crm.pc_0000 u on u.pc_0000_id = m.user_id order by m.scope, u.name`
    ),
    pool.query(
      `select g.id, g.name, g.members_can_customize,
         coalesce(array_agg(m.user_id order by m.added_at) filter (where m.user_id is not null), '{}') as members
       from ui.nav_groups g left join ui.nav_group_members m on m.group_id = g.id
       group by g.id order by lower(g.name)`
    ),
    everyoneCanCustomize()
  ]);
  const results = menus.rows.map(({ bottom, ...m }) => ({ ...m, bottom: storedHotbar(bottom) }));
  return { results, groups: groups.rows, everyone_can_customize: everyone };
}

// bottom (the whole hotbar) is optional; left out, the hotbar stays as it is
export async function saveDefaultMenu(p: Principal, body: MenuBody | undefined) {
  requireAdmin(p);
  requireScope(p, 'schema');
  const { items, bottom, moreHidden, landing } = await validateMenuBody(body);
  const { rows } = await pool.query(
    `update ui.nav_menus set items = $1, bottom_items = coalesce($2, bottom_items),
       more_hidden = coalesce($4, more_hidden), landing = coalesce($5, landing), updated_at = now(), updated_by = $3
     where scope = 'default' returning bottom_items, more_hidden, landing`,
    [JSON.stringify(items), bottom && JSON.stringify(bottom), p.actor, moreHidden && JSON.stringify(moreHidden), landing && JSON.stringify(landing)]
  );
  return {
    source: 'default' as const, items, bottom: storedHotbar(rows[0]?.bottom_items), more_hidden: rows[0]?.more_hidden ?? [],
    landing: rows[0]?.landing ?? HOME
  };
}

export async function saveGroupMenu(p: Principal, rawId: string, body: MenuBody | undefined) {
  requireAdmin(p);
  requireScope(p, 'schema');
  const id = groupId(rawId);
  const { items, bottom, moreHidden, landing } = await validateMenuBody(body);
  const { rows } = await pool.query(
    `update ui.nav_menus set items = $2, bottom_items = coalesce($3, bottom_items),
       more_hidden = coalesce($5, more_hidden), landing = coalesce($6, landing), updated_at = now(), updated_by = $4
     where scope = 'group' and group_id = $1 returning bottom_items, more_hidden, landing`,
    [id, JSON.stringify(items), bottom && JSON.stringify(bottom), p.actor, moreHidden && JSON.stringify(moreHidden), landing && JSON.stringify(landing)]
  );
  if (rows.length === 0) throw notFound('group not found');
  return { source: 'group' as const, items, bottom: storedHotbar(rows[0].bottom_items), more_hidden: rows[0].more_hidden, landing: rows[0].landing };
}

// bottom (the whole hotbar) is optional; left out, a new menu copies the hotbar the user sees now and an existing one keeps its own
export async function saveUserMenuAsAdmin(p: Principal, userId: string, body: MenuBody | undefined) {
  requireAdmin(p);
  requireScope(p, 'schema');
  const { rows: users } = await pool.query("select 1 from crm.pc_0000 where pc_0000_id = $1 and record_status = 'active'", [userId]);
  if (users.length === 0) throw notFound('user not found');
  return saveUserMenu(userId, body, p.actor);
}

// back to the group's or the default menu
export async function deleteUserMenu(p: Principal, userId: string): Promise<boolean> {
  requireAdmin(p);
  requireScope(p, 'schema');
  const { rowCount } = await pool.query("delete from ui.nav_menus where scope = 'user' and user_id = $1", [userId]);
  return (rowCount ?? 0) > 0;
}

function validateGroupName(name: unknown): string {
  const n = typeof name === 'string' ? name.trim() : '';
  if (n.length < 1 || n.length > 63) throw badRequest('group name must be 1 to 63 characters');
  return n;
}

function groupId(id: string): string {
  if (!/^[0-9]{1,18}$/.test(id)) throw notFound('group not found');
  return id;
}

function groupNameTaken(err: { code?: string }): never {
  if (err.code === '23505') throw badRequest('a group with that name already exists');
  throw err;
}

// copy_from for a new group: 'default', 'group:<id>' or 'user:<id>' (a user's own menu, else what they see)
async function menuSource(from: unknown): Promise<{ items: unknown; bottom: NavItem[]; more_hidden: unknown; landing: NavItem }> {
  const s = String(from);
  let row;
  if (s === 'default') {
    ({ rows: [row] } = await pool.query("select items, bottom_items, more_hidden, landing from ui.nav_menus where scope = 'default'"));
  } else if (/^group:[0-9]{1,18}$/.test(s)) {
    ({ rows: [row] } = await pool.query("select items, bottom_items, more_hidden, landing from ui.nav_menus where scope = 'group' and group_id = $1", [s.slice(6)]));
  } else if (/^user:[0-9a-f]{10}$/.test(s)) {
    const m = await effectiveMenu(s.slice(5), true);
    row = { items: m.items, bottom_items: m.bottom, more_hidden: m.more_hidden, landing: m.landing };
  }
  if (!row) throw badRequest('copy_from must be "default", "group:<id>" or "user:<id>" of an existing menu');
  return { items: row.items, bottom: storedHotbar(row.bottom_items), more_hidden: row.more_hidden ?? [], landing: row.landing ?? HOME };
}

// ---- views -------------------------------------------------------------------

// width: optional column width in pixels, set by resizing the column in the UI
// address: an address group's parts shown as one column, named by the group's
// street property (api/src/address.ts, web/src/components/AddressField.tsx)
type Column = ({ type: 'property'; property: string } | { type: 'association'; object: string; label_id: string | null } | { type: 'address'; street: string }) & { width?: number };

async function validateColumns(obj: ObjectDef, columns: unknown): Promise<Column[]> {
  if (!Array.isArray(columns) || columns.length > 50) throw badRequest('columns must be an array of at most 50 columns');
  const out: Column[] = [];
  for (const raw of columns) {
    const c = raw as Record<string, unknown>;
    if (c.width !== undefined && c.width !== null && !(Number.isInteger(c.width) && (c.width as number) >= 40 && (c.width as number) <= 1000)) {
      throw badRequest('column width must be a whole number of pixels between 40 and 1000');
    }
    const width = typeof c.width === 'number' ? { width: c.width } : {};
    if (c.type === 'property') {
      const prop = getProperty(obj, String(c.property));
      if (!prop) throw badRequest(`unknown property "${String(c.property)}" on ${obj.api_name}`);
      out.push({ type: 'property', property: prop.api_name, ...width });
    } else if (c.type === 'association') {
      const other = await getObject(String(c.object));
      const labelId = c.label_id === undefined || c.label_id === null ? null : String(c.label_id);
      if (labelId) {
        const { rows } = await pool.query(
          `select 1 from meta.pc_0004 where pc_0004_id = $1
           and ((from_object_type = $2 and to_object_type = $3) or (from_object_type = $3 and to_object_type = $2))`,
          [labelId, obj.object_type_id, other.object_type_id]
        );
        if (rows.length === 0) throw badRequest(`label ${labelId} does not connect ${obj.api_name} and ${other.api_name}`);
      }
      out.push({ type: 'association', object: other.api_name, label_id: labelId, ...width });
    } else if (c.type === 'address') {
      const street = getProperty(obj, String(c.street));
      if (!street) throw badRequest(`unknown property "${String(c.street)}" on ${obj.api_name}`);
      out.push({ type: 'address', street: street.api_name, ...width });
    } else {
      throw badRequest('column type must be property, association or address');
    }
  }
  return out;
}

// A view's filters, in the search API's filter_groups format (stored
// in ui.views.filters). Checked by compiling them, so only conditions the
// search accepts are saved.
async function validateFilterGroups(obj: ObjectDef, groups: unknown, p: Principal): Promise<FilterGroup[]> {
  if (!Array.isArray(groups)) throw badRequest('filter_groups must be an array');
  compileFilterGroups(obj, groups as FilterGroup[], [], noneHidden, 't', await filterAssociationContext(obj, groups as FilterGroup[], p));
  return (groups as FilterGroup[]).map((g) => ({
    filters: g.filters.map((f) => ({
      property: f.property,
      operator: f.operator,
      ...(f.value !== undefined ? { value: f.value } : {}),
      ...(f.values !== undefined ? { values: f.values } : {}),
      ...(typeof f.case_sensitive === 'boolean' ? { case_sensitive: f.case_sensitive } : {}),
      ...(f.association ? { association: { object: f.association.object, ...(f.association.label_id ? { label_id: f.association.label_id } : {}) } } : {})
    }))
  }));
}

function validateSorts(obj: ObjectDef, sorts: unknown): { property: string; direction: 'asc' | 'desc' }[] {
  if (!Array.isArray(sorts) || sorts.length > 3) throw badRequest('sorts must be an array of at most 3');
  return sorts.map((s) => {
    const prop = getProperty(obj, String(s?.property));
    if (!prop) throw badRequest(`unknown sort property "${String(s?.property)}"`);
    return { property: prop.api_name, direction: s.direction === 'asc' ? 'asc' : 'desc' };
  });
}

// Long values that make poor table columns: a custom view's code and queries
// and a landing page's HTML (their record pages show them), a list's member
// columns and filter definition, and an email campaign's old audience filter
// (raw JSON kept only as a record; campaigns now go to associated lists).
const NOT_DEFAULT_COLUMNS: Record<string, string[]> = {
  pc_0052: ['html'],
  pc_0055: ['draft_source', 'draft_queries', 'source', 'queries'],
  pc_0058: ['audience'],
  pc_0059: ['draft_html', 'html'],
  pc_0064: ['member_columns', 'definition']
};
// Internal keys and tokens mean nothing in a table on any object (forms,
// quotes and booking pages have a public key, files a storage key).
const NEVER_DEFAULT_COLUMNS = ['public_key', 'public_token', 'storage_key', 'checksum'];

// Default view: name plus the first few native properties, newest first.
// objects whose default view names its columns instead of taking the first few
const DEFAULT_COLUMNS: Record<string, string[]> = {
  // files: name, type, size, uploaded by and date
  pc_0050: ['name', 'mime_type', 'size_bytes', 'created_by', 'created_at'],
  // forms: name, type (standard, CSAT or NPS), public name, status, address and date
  pc_0052: ['name', 'form_type', 'public_name', 'status', 'slug', 'created_at'],
  pc_0065: ['name', 'folder', 'status', 'state', 'run_count', 'last_run_at', 'first_run_at']
};

function defaultColumns(obj: ObjectDef): Column[] {
  const named = DEFAULT_COLUMNS[obj.object_type_id];
  if (named) return named.filter((n) => obj.byName.has(n)).map((property) => ({ type: 'property', property }));
  const skip = NOT_DEFAULT_COLUMNS[obj.object_type_id] ?? [];
  const native = obj.properties
    .filter((p) => !p.is_base && p.record_status === 'active' && p.type !== 'file' && !/body|description|definition|values/.test(p.api_name) && !skip.includes(p.api_name) && !NEVER_DEFAULT_COLUMNS.includes(p.api_name))
    .slice(0, 5);
  return [
    { type: 'property', property: 'name' },
    ...native.map((p) => ({ type: 'property' as const, property: p.api_name })),
    { type: 'property', property: 'created_at' }
  ];
}

async function loadView(id: string) {
  const { rows } = await pool.query('select * from ui.views where id = $1', [id]);
  if (rows.length === 0) throw notFound('view not found');
  return rows[0];
}

function canEditView(p: Principal, view: { owner: string | null }): boolean {
  return view.owner === null ? isAdmin(p) : view.owner === p.actor || isAdmin(p);
}

const viewOut = ({ filters, ...v }: Record<string, unknown>, p: Principal) => ({
  ...v, filter_groups: filters ?? [], shared: v.owner === null, editable: canEditView(p, v as { owner: string | null })
});

// An object's table views: shared ones plus the caller's own, in tab order (the
// first is the one the table opens on). A default shared view is created on
// first use. Also read by the MCP's get_object_list_config.
export async function tableViews(p: Principal, obj: ObjectDef) {
  const list = () =>
    pool.query('select * from ui.views where object_type_id = $1 and (owner is null or owner = $2) order by position, id', [obj.object_type_id, p.actor]);
  let { rows } = await list();
  if (!rows.some((v) => v.owner === null)) {
    await pool.query(
      `insert into ui.views (object_type_id, name, owner, columns, sorts, created_by)
       select $1, $2, null, $3, $4, 'system' where not exists (select 1 from ui.views where object_type_id = $1 and owner is null)`,
      [obj.object_type_id, `All ${obj.label_plural.toLowerCase()}`, JSON.stringify(defaultColumns(obj)), JSON.stringify([{ property: 'created_at', direction: 'desc' }])]
    );
    ({ rows } = await list());
  }
  return rows.map((v) => viewOut(v, p));
}

export async function uiRoutes(app: FastifyInstance) {
  async function meSecurity(p: Principal) {
    const [summary, idle, images, settings] = await Promise.all([strictModeSummary(), idleMinutesOverride(), strictImageSources(), securitySettings()]);
    return {
      strict_mode: summary.on,
      // whether AI apps may connect through the MCP server (Settings >
      // Security), so the "Connect Claude" guide can say when it is off
      mcp_enabled: settings.mcpEnabled,
      // Strict mode: CSP sources the app may load images from besides itself
      // (the CRM's own addresses and the allowed domains, https only;
      // web/src/lib/strict-csp.ts); empty when Strict mode is off
      image_sources: images ?? [],
      // only browser sessions sign out when idle
      idle_minutes: p.session ? idle : null,
      locked: isAdmin(p) ? summary.locked : []
    };
  }

  // What the caller has already set up, so Home's "Get started" card leaves it
  // out. Only reads the database: no call to Google or Microsoft.
  app.get('/v1/me/get-started', async (req) => {
    const p = req.principal!;
    if (!p.userId) return { connected_apps: [], calendar: false, email_signature: false };
    const { rows } = await pool.query(
      `select array(select distinct c.name from auth.oauth_grants g join auth.oauth_clients c on c.id = g.client_id
                    where g.user_id = $1 and g.revoked_at is null and c.blocked_at is null) as connected_apps,
              exists (select 1 from auth.calendar_connections where user_id = $1 and status = 'active') as calendar,
              exists (select 1 from crm.pc_0000 where pc_0000_id = $1 and coalesce(email_signature, '') <> '') as email_signature`,
      [p.userId]
    );
    return rows[0];
  });

  // time_zone: the browser's, for the nights weekly maintenance may use (maintenance.ts)
  app.get<{ Querystring: { time_zone?: string } }>('/v1/me', async (req) => {
    await noteTimeZone(req.principal!, req.query.time_zone).catch((err) => req.log.error(err, 'could not note the time zone'));
    const p = req.principal!;
    const reg = await getRegistry();
    let user = null;
    if (p.userId) {
      const { rows } = await pool.query(
        "select pc_0000_id as id, name, first_name, last_name, email -> 0 ->> 'value' as email, email_signature from crm.pc_0000 where pc_0000_id = $1",
        [p.userId]
      );
      user = rows[0] ? { ...rows[0], ...(await photoInfo(p.userId)) } : null;
    }
    // the Super Admin behind a "Sign in as" session (the UI shows a banner)
    let signedInAsBy = null;
    if (p.session?.impersonatedBy) {
      const { rows } = await pool.query("select pc_0000_id as id, name, email -> 0 ->> 'value' as email from crm.pc_0000 where pc_0000_id = $1", [p.session.impersonatedBy]);
      signedInAsBy = rows[0] ?? { id: p.session.impersonatedBy, name: null, email: null };
    }
    return {
      actor: p.actor,
      key_name: p.name,
      scopes: [...p.scopes],
      is_admin: isAdmin(p),
      // role permissions (auth.ts ROLE_PERMISSIONS): Super Admins have them all
      permissions: grantedPermissions(p),
      // the knowledge base (knowledge.ts): none, read or edit
      knowledge_access: p.permissions === null ? 'edit' : p.permissions.knowledgeAccess,
      user,
      signed_in_as_by: signedInAsBy,
      // Strict mode and the idle sign-out (strict-mode.ts); admins also see
      // which outside services Strict mode stopped sending to
      security: await meSecurity(p),
      // what contacts can be messaged on (sms/channels.ts): the SMS tab is called Messages with more than SMS
      message_channels: await readyChannels(),
      readable_objects: reg.objects.filter((o) => o.record_status === 'active' && canRead(p, o)).map((o) => o.api_name)
    };
  });

  // the consent boxes forms with a phone number get, optional and required, for the form builder's preview
  app.get('/v1/ui/sms-consent', async (req) => {
    requireScope(req.principal!, 'read');
    const s = await loadSmsConsentSettings();
    return { sms: smsConsentField(s), sms_required: smsConsentField(s, true), terms: termsConsentField(s) };
  });

  // theme and other portal settings
  app.get('/v1/ui/settings', async (req) => {
    requireScope(req.principal!, 'read');
    const { rows } = await pool.query('select key, value from ui.settings');
    return Object.fromEntries(rows.map((r) => [r.key, r.value]));
  });

  app.put<{ Params: { key: string }; Body: unknown }>('/v1/ui/settings/:key', async (req) => {
    const p = req.principal!;
    // embed domains (key "forms") are an integration; every other setting is Super Admins'
    if (req.params.key === 'forms') {
      requirePermission(p, 'integrations');
      return saveEmbedDomains(p, req.body, req);
    }
    if (req.params.key === 'sms_consent') return saveSmsConsent(p, req.body, req);
    // tracking consent sits with the embed domains and the tracking code
    if (req.params.key === 'tracking') {
      requirePermission(p, 'integrations');
      let value: TrackingSettings;
      try {
        value = readTrackingSettings(req.body);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      await pool.query(
        `insert into ui.settings (key, value, updated_by) values ('tracking', $1, $2)
         on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
        [JSON.stringify(value), p.actor]
      );
      await logEvent(req, 'settings.updated', { target: { type: 'setting', id: 'tracking' }, details: { value } });
      return value;
    }
    requireAdmin(p);
    // as the MCP's update_theme: a read-only key or app of a Super Admin changes nothing
    requireScope(p, 'schema');
    return saveSetting(p, req.params.key, req.body, req);
  });

  // the caller's sidebar: see effectiveMenu (own menu, group menu or the default)
  app.get('/v1/ui/nav', async (req) => {
    const p = req.principal!;
    const access = await navAccess(p);
    const m = await effectiveMenu(p.userId, access.canEdit);
    return {
      source: m.source, items: m.items, bottom: m.bottom, more_hidden: m.more_hidden, landing: m.landing,
      can_edit: access.canEdit, group: access.group && { id: access.group.id, name: access.group.name }
    };
  });

  // the caller's own menu (Super Admins, and users whose group or the everyone setting allows it)
  app.put<{ Body: MenuBody }>('/v1/ui/nav/me', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const access = await navAccess(p);
    if (!p.userId || !access.canEdit) throw forbidden('you cannot change your own menu');
    return { ...(await saveUserMenu(p.userId, req.body, p.actor)), can_edit: true };
  });

  // back to the group's or the default menu
  app.delete('/v1/ui/nav/me', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    if (!p.userId) throw forbidden('only users have their own menu');
    await pool.query("delete from ui.nav_menus where scope = 'user' and user_id = $1", [p.userId]);
    reply.code(204);
  });

  // every menu, the groups with their members, and the everyone setting
  app.get('/v1/ui/nav/menus', async (req) => listMenus(req.principal!));

  app.put<{ Body: { everyone_can_customize?: unknown } }>('/v1/ui/nav/access', async (req) => {
    const p = req.principal!;
    requireAdmin(p);
    requireScope(p, 'schema');
    if (typeof req.body?.everyone_can_customize !== 'boolean') throw badRequest('everyone_can_customize must be true or false');
    await pool.query(
      `insert into ui.settings (key, value, updated_by) values ('nav_access', $1, $2)
       on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
      [JSON.stringify({ everyone_can_customize: req.body.everyone_can_customize }), p.actor]
    );
    return { everyone_can_customize: req.body.everyone_can_customize };
  });

  app.put<{ Body: MenuBody }>('/v1/ui/nav/default', async (req) => saveDefaultMenu(req.principal!, req.body));

  app.put<{ Params: { userId: string }; Body: MenuBody }>('/v1/ui/nav/users/:userId', async (req) => saveUserMenuAsAdmin(req.principal!, req.params.userId, req.body));

  app.delete<{ Params: { userId: string } }>('/v1/ui/nav/users/:userId', async (req, reply) => {
    await deleteUserMenu(req.principal!, req.params.userId);
    reply.code(204);
  });

  // a new group starts with a copy of the default menu (or of copy_from: 'default', 'group:<id>' or 'user:<id>')
  app.post<{ Body: { name?: unknown; members_can_customize?: unknown; copy_from?: unknown } }>('/v1/ui/nav/groups', async (req, reply) => {
    const p = req.principal!;
    requireAdmin(p);
    requireScope(p, 'schema');
    const name = validateGroupName(req.body?.name);
    const canCustomize = req.body?.members_can_customize === true;
    const source = await menuSource(req.body?.copy_from ?? 'default');
    const client = await pool.connect();
    try {
      await client.query('begin');
      const { rows } = await client.query(
        `insert into ui.nav_groups (name, members_can_customize, created_by, updated_by) values ($1, $2, $3, $3) returning id, name, members_can_customize`,
        [name, canCustomize, p.actor]
      ).catch(groupNameTaken);
      await client.query(
        `insert into ui.nav_menus (scope, group_id, items, bottom_items, more_hidden, landing, updated_by) values ('group', $1, $2, $3, $5, $6, $4)`,
        [rows[0].id, JSON.stringify(source.items), JSON.stringify(source.bottom), p.actor, JSON.stringify(source.more_hidden), JSON.stringify(source.landing)]
      );
      await client.query('commit');
      reply.code(201);
      return { ...rows[0], members: [] };
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }
  });

  app.patch<{ Params: { id: string }; Body: { name?: unknown; members_can_customize?: unknown } }>('/v1/ui/nav/groups/:id', async (req) => {
    const p = req.principal!;
    requireAdmin(p);
    requireScope(p, 'schema');
    const name = req.body?.name === undefined ? null : validateGroupName(req.body.name);
    const can = req.body?.members_can_customize;
    if (can !== undefined && typeof can !== 'boolean') throw badRequest('members_can_customize must be true or false');
    const { rows } = await pool.query(
      `update ui.nav_groups set name = coalesce($2, name), members_can_customize = coalesce($3, members_can_customize), updated_at = now(), updated_by = $4
       where id = $1 returning id, name, members_can_customize`,
      [groupId(req.params.id), name, can ?? null, p.actor]
    ).catch(groupNameTaken);
    if (rows.length === 0) throw notFound('group not found');
    return rows[0];
  });

  // members go back to the default menu (or their own, if everyone may have one)
  app.delete<{ Params: { id: string } }>('/v1/ui/nav/groups/:id', async (req, reply) => {
    requireAdmin(req.principal!);
    requireScope(req.principal!, 'schema');
    const { rowCount } = await pool.query('delete from ui.nav_groups where id = $1', [groupId(req.params.id)]);
    if (!rowCount) throw notFound('group not found');
    reply.code(204);
  });

  // replaces the members; a user in another group moves to this one
  app.put<{ Params: { id: string }; Body: { user_ids?: unknown } }>('/v1/ui/nav/groups/:id/members', async (req) => {
    const p = req.principal!;
    requireAdmin(p);
    requireScope(p, 'schema');
    const id = groupId(req.params.id);
    const ids = req.body?.user_ids;
    if (!Array.isArray(ids) || ids.length > 1000 || !ids.every((u) => typeof u === 'string' && /^[0-9a-f]{10}$/.test(u))) {
      throw badRequest('user_ids must be an array of user ids');
    }
    const userIds = [...new Set(ids as string[])];
    const client = await pool.connect();
    try {
      await client.query('begin');
      const { rows: g } = await client.query('select 1 from ui.nav_groups where id = $1 for update', [id]);
      if (g.length === 0) throw notFound('group not found');
      const { rows: found } = await client.query('select pc_0000_id from crm.pc_0000 where pc_0000_id = any($1)', [userIds]);
      const missing = userIds.filter((u) => !found.some((f) => f.pc_0000_id === u));
      if (missing.length) throw badRequest(`unknown user ${missing[0]}`);
      await client.query('delete from ui.nav_group_members where group_id = $1 and not (user_id = any($2))', [id, userIds]);
      await client.query(
        `insert into ui.nav_group_members (user_id, group_id, added_by) select u, $1, $3 from unnest($2::text[]) u
         on conflict (user_id) do update set group_id = excluded.group_id, added_at = now(), added_by = excluded.added_by
         where ui.nav_group_members.group_id <> excluded.group_id`,
        [id, userIds, p.actor]
      );
      await client.query('commit');
    } catch (err) {
      await client.query('rollback');
      throw err;
    } finally {
      client.release();
    }
    return { members: userIds };
  });

  app.put<{ Params: { id: string }; Body: MenuBody }>('/v1/ui/nav/groups/:id/menu', async (req) => saveGroupMenu(req.principal!, req.params.id, req.body));

  // views: shared ones plus the caller's own; a default shared view is created on first use
  app.get<{ Querystring: { object?: string } }>('/v1/ui/views', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    if (!req.query.object) throw badRequest('object is required');
    return { results: await tableViews(p, await getObject(req.query.object)) };
  });

  app.post<{ Body: { object: string; name: string; columns?: unknown; sorts?: unknown; filter_groups?: unknown; shared?: boolean } }>('/v1/ui/views', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const b = req.body ?? ({} as never);
    const obj = await getObject(b.object);
    if (b.shared) requireAdmin(p);
    if (!b.name || b.name.length > 63) throw badRequest('name must be 1 to 63 characters');
    const columns = b.columns === undefined ? defaultColumns(obj) : await validateColumns(obj, b.columns);
    const sorts = b.sorts === undefined ? [{ property: 'created_at', direction: 'desc' }] : validateSorts(obj, b.sorts);
    const filters = b.filter_groups === undefined ? [] : await validateFilterGroups(obj, b.filter_groups, p);
    const { rows } = await pool.query(
      `insert into ui.views (object_type_id, name, owner, columns, sorts, filters, position, created_by)
       values ($1, $2, $3, $4, $5, $7, (select coalesce(max(position), 0) + 1 from ui.views where object_type_id = $1), $6) returning *`,
      [obj.object_type_id, b.name, b.shared ? null : p.actor, JSON.stringify(columns), JSON.stringify(sorts), p.actor, JSON.stringify(filters)]
    );
    reply.code(201);
    return viewOut(rows[0], p);
  });

  app.patch<{ Params: { id: string }; Body: { name?: string; columns?: unknown; sorts?: unknown; filter_groups?: unknown; position?: number } }>('/v1/ui/views/:id', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const view = await loadView(req.params.id);
    if (!canEditView(p, view)) throw forbidden('you cannot change this view');
    const obj = await getObject(view.object_type_id);
    const b = req.body ?? {};
    if (b.name !== undefined && (!b.name || b.name.length > 63)) throw badRequest('name must be 1 to 63 characters');
    const columns = b.columns === undefined ? null : JSON.stringify(await validateColumns(obj, b.columns));
    const sorts = b.sorts === undefined ? null : JSON.stringify(validateSorts(obj, b.sorts));
    const filters = b.filter_groups === undefined ? null : JSON.stringify(await validateFilterGroups(obj, b.filter_groups, p));
    const { rows } = await pool.query(
      `update ui.views set name = coalesce($2, name), columns = coalesce($3, columns), sorts = coalesce($4, sorts),
         filters = coalesce($6, filters), position = coalesce($5, position), updated_at = now() where id = $1 returning *`,
      [req.params.id, b.name ?? null, columns, sorts, b.position ?? null, filters]
    );
    return viewOut(rows[0], p);
  });

  app.delete<{ Params: { id: string } }>('/v1/ui/views/:id', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const view = await loadView(req.params.id);
    if (!canEditView(p, view)) throw forbidden('you cannot delete this view');
    await pool.query('delete from ui.views where id = $1', [req.params.id]);
    reply.code(204);
  });
}
