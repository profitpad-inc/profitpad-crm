import { badRequest } from '../errors.js';
import type { FilterGroup } from '../search.js';
import type { Registry } from '../registry.js';

// The settings an automation runs with (docs/automations.md): its triggers,
// enrollment rules, scopes, history tiers and limits. Stored as JSON in the
// automation's draft_config / config and in each version. Plain data, checked
// here when a draft is saved.

export const RECORD_EVENTS = ['created', 'updated', 'archived', 'restored', 'association_added', 'association_removed', 'property_changed'] as const;
export type RecordEvent = (typeof RECORD_EVENTS)[number];
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;

export type Trigger =
  | { type: 'record'; object: string; events: RecordEvent[]; properties?: string[]; filter_groups?: FilterGroup[]; include_own_changes?: boolean }
  | { type: 'criteria'; object: string; filter_groups: FilterGroup[]; check_every_minutes: number }
  | { type: 'schedule'; every_minutes?: number; at?: string; days?: (typeof WEEKDAYS)[number][]; timezone?: string }
  | { type: 'webhook'; source: string }
  | { type: 'email'; mailbox: string };

export interface Enrollment {
  // never: a record runs through once, ever; rematch: again each time it starts
  // matching after it stopped; changed: again only when it matches again and
  // one of properties changed since it last enrolled
  reenroll: 'never' | 'rematch' | 'changed';
  reenroll_properties: string[];
  unenroll_filter_groups: FilterGroup[];
  unenroll_when_not_matching: boolean;
}

export interface Callable {
  // runAutomation from custom views; audience: who may call it there
  from_views: boolean;
  audience: 'admins' | 'everyone';
  // changes nothing in the CRM (no record writes, emails, notifications or
  // other runs; outside calls and ai() are fine): views call it without
  // asking the viewer, and document templates may use it as a data source
  read_only: boolean;
  // called while the viewer types (autocomplete, lookups): 120 view calls a
  // minute per viewer instead of 30; needs read_only
  interactive: boolean;
}

export interface AutomationConfig {
  triggers: Trigger[];
  enrollment: Enrollment | null;
  callable: Callable;
  scopes: string[];
  // history kept for this automation: only shorter than the global settings
  history: { full_days?: number; partial_days?: number; summary_days?: number };
  // runs at once of this automation; a run stops after timeout_seconds
  concurrency: number;
  timeout_seconds: number;
  // run-level retries after a failure (steps already done are not repeated)
  retries: number;
}

export const DEFAULT_CONFIG: AutomationConfig = {
  triggers: [],
  enrollment: null,
  callable: { from_views: false, audience: 'admins', read_only: false, interactive: false },
  scopes: [],
  history: {},
  concurrency: 5,
  timeout_seconds: 300,
  retries: 2
};

export const MAX_TRIGGERS = 10;
export const MAX_SCOPES = 60;
export const MAX_TIMEOUT = 900;

// ---- scopes ---------------------------------------------------------------------------

export const OBJECT_ACTIONS = ['read', 'create', 'update', 'delete'] as const;
export type ObjectAction = (typeof OBJECT_ACTIONS)[number];

export type Scope =
  | { kind: 'object'; object: string; action: ObjectAction }
  | { kind: 'connection'; name: string }
  | { kind: 'fetch'; host: string }
  | { kind: 'mailbox_send'; who: string }
  | { kind: 'notify_users' }
  | { kind: 'ai' }
  | { kind: 'webhook_source'; key: string }
  | { kind: 'mailbox_read'; address: string }
  | { kind: 'automation'; key: string };

const NAME_RE = /^[a-z0-9][a-z0-9_-]{0,62}$/;
const HOST_RE = /^(?=.{1,253}$)([a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const EMAIL_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

// "deals:read", "connection:openai", "fetch:api.example.com",
// "mailbox:send:self|record_owner|any_user|<user id>", "notify_users", "ai",
// "webhook_source:<key>", "mailbox:read:<address>", "automation:<key>"
export function parseScope(raw: string): Scope {
  const s = raw.trim();
  if (s === 'notify_users') return { kind: 'notify_users' };
  if (s === 'ai') return { kind: 'ai' };
  const [head, ...rest] = s.split(':');
  const tail = rest.join(':');
  switch (head) {
    case 'connection':
      if (NAME_RE.test(tail)) return { kind: 'connection', name: tail };
      break;
    case 'fetch':
      if (HOST_RE.test(tail.toLowerCase())) return { kind: 'fetch', host: tail.toLowerCase() };
      break;
    case 'webhook_source':
      if (NAME_RE.test(tail)) return { kind: 'webhook_source', key: tail };
      break;
    case 'automation':
      if (NAME_RE.test(tail)) return { kind: 'automation', key: tail };
      break;
    case 'mailbox': {
      const [mode, ...who] = rest;
      const target = who.join(':');
      if (mode === 'send' && (['self', 'record_owner', 'any_user'].includes(target) || /^[0-9a-f]{10}$/.test(target))) return { kind: 'mailbox_send', who: target };
      if (mode === 'read' && EMAIL_RE.test(target)) return { kind: 'mailbox_read', address: target.toLowerCase() };
      break;
    }
    default:
      if (rest.length === 1 && (OBJECT_ACTIONS as readonly string[]).includes(tail) && /^[a-z][a-z0-9_]{0,62}$/.test(head)) {
        return { kind: 'object', object: head, action: tail as ObjectAction };
      }
  }
  throw badRequest(`"${raw}" is not a scope. Scopes: <object>:read|create|update|delete (e.g. deals:update), connection:<name>, fetch:<host>, mailbox:send:self|record_owner|any_user|<user id>, notify_users, ai, webhook_source:<key>, mailbox:read:<address>, automation:<key>`, { property: 'scopes' });
}

export const scopeText = (s: Scope): string => {
  switch (s.kind) {
    case 'object': return `${s.object}:${s.action}`;
    case 'connection': return `connection:${s.name}`;
    case 'fetch': return `fetch:${s.host}`;
    case 'mailbox_send': return `mailbox:send:${s.who}`;
    case 'mailbox_read': return `mailbox:read:${s.address}`;
    case 'notify_users': return 'notify_users';
    case 'ai': return 'ai';
    case 'webhook_source': return `webhook_source:${s.key}`;
    case 'automation': return `automation:${s.key}`;
  }
};

// Sending as people other than whoever runs it: only Super Admins may publish
// or turn on such an automation (docs/automations.md, Email).
export const sendsAsOthers = (scopes: Scope[]) => scopes.some((s) => s.kind === 'mailbox_send' && s.who !== 'self');

// ---- reading the settings ---------------------------------------------------------------

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

function readFilters(v: unknown, field: string): FilterGroup[] {
  if (v === undefined || v === null) return [];
  if (!Array.isArray(v)) throw badRequest(`${field} must be a list of filter groups ({"filters": [...]})`);
  if (v.length > 5) throw badRequest(`${field}: at most 5 filter groups`);
  return v as FilterGroup[];
}

function objectKey(reg: Registry, v: unknown, field: string): string {
  if (typeof v !== 'string') throw badRequest(`${field} needs an object (api_name from list_objects)`);
  const obj = reg.byKey.get(v);
  if (!obj) throw badRequest(`${field}: no object "${v}"`);
  return obj.api_name;
}

function readTrigger(reg: Registry, t: unknown, i: number): Trigger {
  const at = `triggers[${i}]`;
  if (!isObj(t)) throw badRequest(`${at} must be an object with a type`);
  switch (t.type) {
    case 'record': {
      const object = objectKey(reg, t.object, at);
      const events = Array.isArray(t.events) ? t.events : ['created'];
      for (const e of events) if (!(RECORD_EVENTS as readonly string[]).includes(e as string)) throw badRequest(`${at}: event "${e}" is not one of ${RECORD_EVENTS.join(', ')}`);
      if (!events.length) throw badRequest(`${at}: list at least one event`);
      const properties = t.properties === undefined ? [] : t.properties;
      if (!Array.isArray(properties) || !properties.every((p) => typeof p === 'string')) throw badRequest(`${at}: properties must be a list of property api_names`);
      const obj = reg.byKey.get(object)!;
      for (const p of properties as string[]) if (!obj.byName.has(p)) throw badRequest(`${at}: ${object} has no property "${p}"`);
      if (events.includes('property_changed') && !properties.length) throw badRequest(`${at}: property_changed needs properties`);
      return {
        type: 'record', object, events: events as RecordEvent[], properties: properties as string[],
        filter_groups: readFilters(t.filter_groups, `${at}.filter_groups`), include_own_changes: t.include_own_changes === true
      };
    }
    case 'criteria': {
      const object = objectKey(reg, t.object, at);
      const filter_groups = readFilters(t.filter_groups, `${at}.filter_groups`);
      if (!filter_groups.length) throw badRequest(`${at}: criteria triggers need filter_groups`);
      const every = t.check_every_minutes === undefined ? 15 : Number(t.check_every_minutes);
      if (!Number.isInteger(every) || every < 1 || every > 1440) throw badRequest(`${at}: check_every_minutes is 1 to 1440`);
      return { type: 'criteria', object, filter_groups, check_every_minutes: every };
    }
    case 'schedule': {
      const out: Trigger & { type: 'schedule' } = { type: 'schedule' };
      if (t.every_minutes !== undefined) {
        const n = Number(t.every_minutes);
        if (!Number.isInteger(n) || n < 1 || n > 10080) throw badRequest(`${at}: every_minutes is 1 to 10080`);
        out.every_minutes = n;
      }
      if (t.at !== undefined) {
        if (typeof t.at !== 'string' || !/^([01]\d|2[0-3]):[0-5]\d$/.test(t.at)) throw badRequest(`${at}: at is a time HH:MM (24 hour)`);
        out.at = t.at;
      }
      if ((out.every_minutes === undefined) === (out.at === undefined)) throw badRequest(`${at}: give either every_minutes or at (with optional days)`);
      if (t.days !== undefined) {
        if (!Array.isArray(t.days) || !t.days.length || !t.days.every((d) => (WEEKDAYS as readonly string[]).includes(d as string))) throw badRequest(`${at}: days lists ${WEEKDAYS.join(', ')}`);
        out.days = t.days as (typeof WEEKDAYS)[number][];
      }
      if (t.timezone !== undefined) {
        if (typeof t.timezone !== 'string' || !validZone(t.timezone)) throw badRequest(`${at}: timezone must be an IANA name such as America/Toronto`);
        out.timezone = t.timezone;
      }
      return out;
    }
    case 'webhook':
      if (typeof t.source !== 'string' || !NAME_RE.test(t.source)) throw badRequest(`${at}: source is the key of an inbound webhook source (Settings > Inbound webhooks)`);
      return { type: 'webhook', source: t.source };
    case 'email':
      // planned (docs/automations.md build order step 7): the mailbox sync
      // does not read shared mailboxes yet, so this trigger would never fire
      throw badRequest(`${at}: email triggers are not available yet (shared mailboxes are not read). For now, a schedule trigger can poll a mailbox through a connection, or an inbound webhook can receive forwarded email.`);
    default:
      throw badRequest(`${at}: type must be record, criteria, schedule, webhook or email (runs from views, other automations and the MCP need no trigger)`);
  }
}

export function validZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function days(v: unknown, field: string): number | undefined {
  if (v === undefined || v === null) return undefined;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0 || n > 36500) throw badRequest(`history.${field} must be a whole number of days`);
  return n;
}

// Reads and checks settings sent by the API or MCP. Unknown keys are refused,
// so a typo does not silently do nothing.
export function parseConfig(reg: Registry, raw: unknown): AutomationConfig {
  let v = raw;
  if (typeof v === 'string') {
    try {
      v = v.trim() ? JSON.parse(v) : {};
    } catch {
      throw badRequest('config must be JSON');
    }
  }
  if (v === undefined || v === null) v = {};
  if (!isObj(v)) throw badRequest('config must be an object');
  const known = ['triggers', 'enrollment', 'callable', 'scopes', 'history', 'concurrency', 'timeout_seconds', 'retries'];
  const extra = Object.keys(v).filter((k) => !known.includes(k));
  if (extra.length) throw badRequest(`config has unknown keys: ${extra.join(', ')} (known: ${known.join(', ')})`);

  const rawTriggers = v.triggers ?? [];
  if (!Array.isArray(rawTriggers)) throw badRequest('triggers must be a list');
  if (rawTriggers.length > MAX_TRIGGERS) throw badRequest(`at most ${MAX_TRIGGERS} triggers`);
  const triggers = rawTriggers.map((t, i) => readTrigger(reg, t, i));

  let enrollment: Enrollment | null = null;
  if (v.enrollment !== undefined && v.enrollment !== null) {
    const e = v.enrollment;
    if (!isObj(e)) throw badRequest('enrollment must be an object');
    const reenroll = e.reenroll ?? 'rematch';
    if (!['never', 'rematch', 'changed'].includes(reenroll as string)) throw badRequest('enrollment.reenroll is never, rematch or changed');
    const props = e.reenroll_properties ?? [];
    if (!Array.isArray(props) || !props.every((p) => typeof p === 'string')) throw badRequest('enrollment.reenroll_properties must be a list of property api_names');
    if (reenroll === 'changed' && !props.length) throw badRequest('enrollment.reenroll "changed" needs reenroll_properties');
    if (!triggers.some((t) => t.type === 'record' || t.type === 'criteria')) throw badRequest('enrollment applies to record and criteria triggers; add one');
    enrollment = {
      reenroll: reenroll as Enrollment['reenroll'],
      reenroll_properties: props as string[],
      unenroll_filter_groups: readFilters(e.unenroll_filter_groups, 'enrollment.unenroll_filter_groups'),
      unenroll_when_not_matching: e.unenroll_when_not_matching === true
    };
  }

  const c = v.callable ?? {};
  if (!isObj(c)) throw badRequest('callable must be {"from_views": true|false, "audience": "admins"|"everyone", "read_only": true|false, "interactive": true|false}');
  const callableKeys = ['from_views', 'audience', 'read_only', 'interactive'];
  const extraCallable = Object.keys(c).filter((k) => !callableKeys.includes(k));
  if (extraCallable.length) throw badRequest(`callable has unknown keys: ${extraCallable.join(', ')} (known: ${callableKeys.join(', ')})`);
  const callable: Callable = {
    from_views: c.from_views === true,
    audience: c.audience === 'everyone' ? 'everyone' : 'admins',
    read_only: c.read_only === true,
    interactive: c.interactive === true
  };
  if (callable.interactive && !callable.read_only) throw badRequest('callable.interactive needs callable.read_only: calls made while the viewer types cannot ask them first');

  const rawScopes = v.scopes ?? [];
  if (!Array.isArray(rawScopes) || !rawScopes.every((s) => typeof s === 'string')) throw badRequest('scopes must be a list of strings such as "deals:read"');
  if (rawScopes.length > MAX_SCOPES) throw badRequest(`at most ${MAX_SCOPES} scopes`);
  const scopes = [...new Set((rawScopes as string[]).map((s) => scopeText(parseScope(s))))];
  if (callable.read_only) {
    const writing = scopes.map(parseScope).filter((s) => (s.kind === 'object' && s.action !== 'read') || s.kind === 'mailbox_send' || s.kind === 'notify_users' || s.kind === 'automation');
    if (writing.length) throw badRequest(`callable.read_only cannot go with scopes that change things: ${writing.map(scopeText).join(', ')}`);
  }
  for (const s of scopes.map(parseScope)) {
    if (s.kind === 'object' && !reg.byKey.get(s.object)) throw badRequest(`scope ${scopeText(s)}: no object "${s.object}"`);
    if (s.kind === 'object' && reg.byKey.get(s.object)?.api_name === 'automations') throw badRequest('automations cannot read or change automations; use automation:<key> to run another one');
  }

  const h = v.history ?? {};
  if (!isObj(h)) throw badRequest('history must be {"full_days", "partial_days", "summary_days"}');
  const history: AutomationConfig['history'] = {};
  for (const k of ['full_days', 'partial_days', 'summary_days'] as const) {
    const n = days(h[k], k);
    if (n !== undefined) history[k] = n;
  }

  const int = (x: unknown, def: number, min: number, max: number, name: string) => {
    if (x === undefined || x === null) return def;
    const n = Number(x);
    if (!Number.isInteger(n) || n < min || n > max) throw badRequest(`${name} is a whole number from ${min} to ${max}`);
    return n;
  };
  return {
    triggers,
    enrollment,
    callable,
    scopes,
    history,
    concurrency: int(v.concurrency, DEFAULT_CONFIG.concurrency, 1, 20, 'concurrency'),
    timeout_seconds: int(v.timeout_seconds, DEFAULT_CONFIG.timeout_seconds, 5, MAX_TIMEOUT, 'timeout_seconds'),
    retries: int(v.retries, DEFAULT_CONFIG.retries, 0, 5, 'retries')
  };
}

// Settings read back from storage (already checked when saved).
export function storedConfig(v: unknown): AutomationConfig {
  const c = (isObj(v) ? v : {}) as Partial<AutomationConfig>;
  return { ...DEFAULT_CONFIG, ...c, callable: { ...DEFAULT_CONFIG.callable, ...(c.callable ?? {}) }, history: c.history ?? {} };
}

// "When a deal is updated (stage) where ...": one sentence per trigger, for
// lists and the MCP's duplicate check.
export function describeTrigger(t: Trigger): string {
  switch (t.type) {
    case 'record': {
      const what = t.events.map((e) => (e === 'property_changed' || (e === 'updated' && t.properties?.length) ? `${e.replace('_', ' ')} (${t.properties!.join(', ')})` : e.replace('_', ' ')));
      return `When a record in ${t.object} is ${what.join(' or ')}${t.filter_groups?.length ? ' and matches filters' : ''}`;
    }
    case 'criteria':
      return `When a record in ${t.object} starts matching filters (checked every ${t.check_every_minutes} min and on changes)`;
    case 'schedule':
      return t.every_minutes ? `Every ${t.every_minutes} minutes` : `At ${t.at}${t.days ? ` on ${t.days.join(', ')}` : ' every day'}${t.timezone ? ` (${t.timezone})` : ' (UTC)'}`;
    case 'webhook':
      return `When inbound webhook source "${t.source}" receives a call`;
    case 'email':
      return `When an email arrives in ${t.mailbox}`;
  }
}
