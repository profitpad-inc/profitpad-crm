import { setTimeout as sleep } from 'node:timers/promises';
import type { FastifyInstance } from 'fastify';
import { requireScope, USER_CAN_SIGN_IN } from '../auth.js';
import { databaseLost, pool } from '../db.js';
import { whenDatabaseIsBack } from '../db-patience.js';
import { ApiError, badRequest, forbidden } from '../errors.js';
import { getRegistry, type ObjectDef } from '../registry.js';
import { analyzeQuery, runQuery, type Queries } from '../views.js';
import { requireNotSandbox } from '../sandbox-mode.js';
import { fetchPublic, publicHttpsUrl } from '../safe-fetch.js';
import { sendText } from '../sms/send.js';
import { readText, textOnce, TEXT_SCOPES } from './text.js';
import { compileAutomation } from './compile.js';
import { automationIdentity, personById, personIdentity, type PersonRunScope, type RunIdentity } from './access.js';
import { loadAutomation, loadVersion, type AutomationRow, type VersionParts } from './store.js';
import { parseScope, scopeText, type Scope } from './model.js';
import { runInSandbox } from './sandbox.js';
import { AUTOMATION_HEADER, issueRunToken, revokeRunToken } from './tokens.js';
import { hostAllowed, scrubWebhookUrl, useConnection, webhookTarget, withCredentials } from './connections.js';
import { runAi } from './ai.js';
import { requireAllowedHost } from '../strict-mode.js';
import { once } from '../request-ids.js';
import { emailOnce, loadPastSends, notifyOnce, outbound, people, type OnceKey, type PastSends } from './send-once.js';
import { keepsOldWriteIds, oldWriteId, writeId } from './write-ids.js';

// Running one automation run (docs/automations.md): loads the version it
// runs, works out who it acts as, runs the code in the sandbox and answers
// each call the code makes. Every step and call is written to
// auth.automation_steps: a summary kept long-term, the full detail (bodies,
// rows, prompts) and what keep() picked, each cleared later by retention.ts.

let app: FastifyInstance | null = null;
export const setAutomationApp = (a: FastifyInstance) => {
  app = a;
};

export interface RunRow {
  id: string;
  automation_id: string;
  version_id: string | null;
  draft: boolean;
  dry_run: boolean;
  trigger: string;
  trigger_detail: Record<string, unknown>;
  object_type_id: string | null;
  record_id: string | null;
  acts_as: string;
  person_scopes: PersonRunScope[] | null;
  started_by: string | null;
  status: string;
  attempt: number;
  chain_depth: number;
  parent_run_id: string | null;
  child_history_scopes: string[] | null;
  enrollment_id: string | null;
  input: unknown;
  state: RunState;
  created_at: Date;
  // tells this turn of the run from a later one (locked_until)
  lease: string | null;
  database_lost: number;
}

interface RunState {
  steps?: Record<string, unknown>;
  delays?: Record<string, string>;
  branches?: Record<string, boolean>;
}

export type RunOutcome =
  | { status: 'succeeded'; output: unknown }
  | { status: 'waiting'; until: Date }
  // lost: only because the database went away, with nothing done that going on
  // from the last finished step would do twice
  | { status: 'failed'; error: string; retryable: boolean; lost?: boolean }
  | { status: 'canceled'; reason: string };

const MAX_DETAIL = 256_000;
const MAX_OUTPUT = 1_000_000;
const MAX_LOGS = 300;
const MAX_CALLS = 2000;
const MAX_STATE = 20_000_000;

// Not for automations: their own management, sign-in, public pages.
const BLOCKED_PATHS = [/^\/v1\/automations\b/, /^\/v1\/automation-/, /^\/v1\/auth\//, /^\/v1\/public\//, /^\/v1\/api-keys\b/, /^\/v1\/roles\b/, /^\/v1\/connections\b/, /^\/v1\/inbound-webhooks\b/];

function capped(v: unknown): unknown {
  if (v === undefined) return null;
  let s: string;
  try {
    s = JSON.stringify(v);
  } catch {
    return { not_serializable: true };
  }
  if (s === undefined) return null;
  return s.length > MAX_DETAIL ? { truncated: true, size: s.length, start: s.slice(0, 2000) } : v;
}

export async function loadRun(id: string): Promise<RunRow> {
  const { rows } = await pool.query(
    `select id::text as id, automation_id, version_id::text as version_id, draft, dry_run, trigger, trigger_detail, object_type_id, record_id,
       acts_as, person_scopes, child_history_scopes, started_by, status, attempt, chain_depth, parent_run_id::text as parent_run_id, enrollment_id::text as enrollment_id, input, state, created_at,
       extract(epoch from locked_until)::text as lease, database_lost
     from auth.automation_runs where id = $1`,
    [id]
  );
  if (!rows[0]) throw new ApiError(404, `no run ${id}`, 'not_found');
  return rows[0];
}

// ---- a database that goes away during a run ----------------------------------------------
// What a run saves about itself waits for it to come back, so a step that is
// done stays done. A read or a write that failed ends the run, which then goes
// on later from its last finished step (engine.ts), unless a step that is not
// finished did something that has no retry id.

// less than a finished run waits for its last calls (SETTLE_MS in sandbox.ts)
const SAVE_WAIT_MS = 20_000;
const isLost = (err: unknown) => databaseLost(err) || (err as ApiError)?.code === 'database_unavailable';

// ---- one run ----------------------------------------------------------------------------

class Exec {
  seq = 0;
  open: number[] = [];
  suspendedUntil: Date | null = null;
  logs: { at: string; level: string; text: string }[] = [];
  touched = new Map<string, { object: string; id: string; action: string }>();
  scopesUsed = new Set<string>();
  calls = 0;
  // size of the saved state as JSON (null until measured), and the last save:
  // one at a time, so steps side by side keep each other's results
  stateSize: number | null = null;
  saving: Promise<unknown> = Promise.resolve();
  aiTokens = 0;
  aiCost = 0;
  // a call failed in a way worth retrying later (a 5xx, 429 or timeout)
  transient = false;
  // a run started before write-ids.ts that still needs its old retry ids:
  // writes so far per method and path. Null for every other run
  oldWriteCounts: Map<string, number> | null = null;
  // emails and notifications so far per step attempt and people, for their retry ids
  sendCounts = new Map<string, number>();
  // whether an earlier attempt of this run left history, and what it sent
  resumed = false;
  pastSends: Promise<PastSends> | null = null;
  stepStarts = new Map<string, { seq: number; t0: number }>();
  // the errors of calls that failed because the database went away
  lost = new Set<string>();
  // a save had to wait for the database
  waited = false;
  // what steps did, or may have done, that doing the step again does twice:
  // the steps going on at the time, less those saved since
  acts: { what: string; steps: Set<number> }[] = [];
  token: string;
  constructor(
    public run: RunRow,
    public automation: AutomationRow,
    public version: VersionParts,
    public id: RunIdentity,
    public state: RunState,
    public historyParents: readonly string[]
  ) {
    // a call can need more objects than its path names: associated records it
    // reads along, or records it associates. Each check says which. A copy, so
    // runs side by side never report to each other
    this.id = { ...id, principal: { ...id.principal, onPermission: (obj, action) => this.usedObject(obj, action) } };
    this.token = issueRunToken(this.id.principal);
  }
  get current(): number | null {
    return this.open.length ? this.open[this.open.length - 1] : null;
  }
  has(s: Scope): boolean {
    const t = scopeText(s);
    return this.id.scopes.some((x) => scopeText(x) === t);
  }
  need(s: Scope, why: string) {
    if (!this.has(s)) throw forbidden(`${why} needs the scope "${scopeText(s)}" in the automation's settings`);
    this.scopesUsed.add(scopeText(s));
  }
  // only scopes the automation has: some reads need none (records it made)
  usedObject(obj: ObjectDef, action: string) {
    const verb = action === 'edit' ? 'update' : action;
    const scope = this.id.scopes.find((s) => s.kind === 'object' && s.action === verb && (s.object === obj.api_name || s.object === obj.object_type_id));
    if (scope) this.scopesUsed.add(scopeText(scope));
  }
  acted(what: string) {
    this.acts.push({ what, steps: new Set(this.open) });
  }
  // outside: a call to another service (fetch), which a read-only run may make
  inStep(what: string, outside = false) {
    if (!outside && this.run.trigger_detail?.read_only === true) {
      throw forbidden(`${what} changes something in the CRM, and this automation is read-only (callable.read_only), so it was called without asking`);
    }
    if (!outside) requireScope(this.id.principal, 'write');
    if (this.suspendedUntil) throw badRequest('the run is waiting (after a delay); nothing more runs until it wakes');
    if (this.current === null) throw badRequest(`${what} changes something, so it must be inside a step: await step('Name', async () => ...). Steps are not repeated after a delay or retry.`);
  }
}

// What makes one sendEmail() or notify() the same send on every attempt: its
// step, who gets it (so the order of sends side by side does not matter) and
// the how manieth to them it is. from: added by the sandbox (sandbox-child.ts)
function sendKey(e: Exec, kind: 'email' | 'notify', from: { step: string; attempt: string } | null, target: string, to: unknown): OnceKey {
  if (!from) throw badRequest(`${kind === 'email' ? 'sendEmail' : 'notify'}() must be called inside a step`);
  const counter = JSON.stringify([from.attempt, kind, target]);
  const nth = (e.sendCounts.get(counter) ?? 0) + 1;
  e.sendCounts.set(counter, nth);
  return {
    runId: e.run.id, principal: e.id.principal, step: from.step, target, nth,
    past: async () => (e.resumed ? (await (e.pastSends ??= loadPastSends(e.run.id))).take(from.step, kind, to) : null)
  };
}

// Saves one finished step, delay or branch. Only that entry goes to the
// database, so a save never puts back an older state. store: false keeps it
// for this attempt only.
async function saveState(e: Exec, part: keyof RunState, key: string, value: unknown, signal: AbortSignal, store = true) {
  if (signal.aborted) throw badRequest('the run is over');
  const json = JSON.stringify(value);
  const size = (e.stateSize ??= JSON.stringify(e.state).length) + json.length + key.length + 20;
  if (size > MAX_STATE) throw badRequest(`the results of this run's steps are over ${MAX_STATE / 1e6} MB together: return only what later steps need`);
  if (store) {
    await whenDatabaseIsBack(() => pool.query(
      `update auth.automation_runs set state = jsonb_set(state, array[$2::text], coalesce(state -> $2::text, '{}') || jsonb_build_object($3::text, $4::jsonb)) where id = $1`,
      [e.run.id, part, key, json]
    ), SAVE_WAIT_MS, signal, () => { e.waited = true; });
  }
  ((e.state[part] ??= {}) as Record<string, unknown>)[key] = value;
  e.stateSize = size;
}

async function writeStep(e: Exec, row: { seq?: number; name: string; kind: string; status: string; ms?: number | null; summary?: Record<string, unknown>; detail?: unknown; kept?: unknown; error?: string | null }) {
  const seq = row.seq ?? ++e.seq;
  await whenDatabaseIsBack(() => pool.query(
    `insert into auth.automation_steps (run_id, seq, name, kind, status, ms, summary, detail, kept, error)
     values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)
     on conflict (run_id, seq) do update set status = excluded.status, ms = excluded.ms, summary = excluded.summary, detail = excluded.detail, kept = excluded.kept, error = excluded.error`,
    [e.run.id, seq, row.name.slice(0, 300), row.kind, row.status, row.ms ?? null, JSON.stringify(row.summary ?? {}),
      row.detail === undefined ? null : JSON.stringify(capped(row.detail)), row.kept === undefined || row.kept === null ? null : JSON.stringify(capped(row.kept)), row.error?.slice(0, 4000) ?? null]
  ), SAVE_WAIT_MS, undefined, () => { e.waited = true; });
  return seq;
}

async function call(e: Exec, kind: string, name: string, fn: () => Promise<{ value: unknown; summary?: Record<string, unknown>; detail?: unknown; status?: string }>) {
  if (++e.calls > MAX_CALLS) throw badRequest(`a run can make at most ${MAX_CALLS} calls`);
  const t0 = Date.now();
  const parent = e.current;
  try {
    const r = await fn();
    await writeStep(e, { name, kind, status: r.status ?? 'ok', ms: Date.now() - t0, summary: { ...(r.summary ?? {}), ...(parent ? { step: parent } : {}) }, detail: r.detail });
    return r.value;
  } catch (err) {
    const ex = err as ApiError & { code?: string };
    if (isLost(err)) e.lost.add(ex.message);
    if ((ex.status ?? 0) >= 500 || ex.status === 429 || ex.code === 'ETIMEDOUT' || ex.code === 'ECONNRESET') e.transient = true;
    await writeStep(e, { name, kind, status: 'failed', ms: Date.now() - t0, summary: { ...(parent ? { step: parent } : {}), status: ex.status ?? null }, error: ex.message });
    throw err;
  }
}

// "3 days", "2 hours", 90000 (ms), {days: 1, hours: 2}, an ISO date or {until: ISO}
export function wakeTime(wait: unknown, now = Date.now()): Date {
  const units: Record<string, number> = { second: 1e3, minute: 6e4, hour: 3.6e6, day: 8.64e7, week: 6.048e8 };
  if (typeof wait === 'number' && Number.isFinite(wait) && wait >= 0) return new Date(now + wait);
  if (typeof wait === 'string') {
    const m = /^\s*(\d+(?:\.\d+)?)\s*(second|minute|hour|day|week)s?\s*$/i.exec(wait);
    if (m) return new Date(now + Number(m[1]) * units[m[2].toLowerCase()]);
    const d = new Date(wait);
    if (!Number.isNaN(d.getTime()) && /\d{4}-\d{2}-\d{2}/.test(wait)) return d;
  }
  if (wait && typeof wait === 'object') {
    const o = wait as Record<string, unknown>;
    if (typeof o.until === 'string') return wakeTime(o.until, now);
    let ms = 0;
    for (const [k, v] of Object.entries(o)) {
      const u = units[k.replace(/s$/, '')];
      if (!u || typeof v !== 'number') throw badRequest(`delay: unknown unit "${k}"`);
      ms += v * u;
    }
    return new Date(now + ms);
  }
  throw badRequest('delay takes "3 days", "2 hours", a number of milliseconds, {days: 1, hours: 2} or a date ("2026-12-01T09:00:00Z")');
}

const OBJECT_PATH = /^\/v1\/objects\/([a-z0-9_]+)(?:\/([0-9a-f]{10}))?(\/[a-z/-]+)?$/;

function apiScope(method: string, path: string): { object: string; action: string; id?: string } | null {
  const m = OBJECT_PATH.exec(path.split('?')[0]);
  if (!m) return null;
  const [, object, id, rest] = m;
  if (method === 'GET' || (method === 'POST' && (rest === '/search' || rest === '/batch-read' || rest === '/batch/read'))) return { object, action: 'read', id };
  if (method === 'POST' && !id && !rest) return { object, action: 'create' };
  if (method === 'PATCH') return { object, action: 'update', id };
  if (method === 'DELETE' && !rest) return { object, action: 'delete', id };
  return { object, action: method === 'POST' ? 'update' : 'read', id };
}

// Steps ending, delays and branches wait for each other: each saves state.
function dispatch(e: Exec, op: string, args: unknown, signal: AbortSignal): Promise<unknown> {
  const run = () => handle(e, op, (args ?? {}) as Record<string, any>, signal);
  if (op !== 'step_end' && op !== 'delay' && op !== 'branch') return run();
  const work = e.saving.then(run);
  e.saving = work.catch(() => undefined);
  return work;
}

async function handle(e: Exec, op: string, a: Record<string, any>, signal: AbortSignal): Promise<unknown> {
  try {
    return await answer(e, op, a, signal);
  } catch (err) {
    if (isLost(err)) e.lost.add((err as Error).message);
    throw err;
  }
}

async function answer(e: Exec, op: string, a: Record<string, any>, signal: AbortSignal): Promise<unknown> {
  // a step that was already going when another part of the run reached a delay still ends
  if (e.suspendedUntil && op !== 'log' && op !== 'step_end') throw badRequest('the run is waiting (after a delay); nothing more runs until it wakes');
  switch (op) {
    case 'step_begin': {
      const steps = e.state.steps ?? {};
      if (a.key in steps) return { replay: true, result: steps[a.key] };
      const seq = ++e.seq;
      e.stepStarts.set(a.key, { seq, t0: Date.now() });
      e.open.push(seq);
      return { replay: false };
    }
    case 'step_end': {
      const s = e.stepStarts.get(a.key);
      if (!s) return null;
      // first the save: when it fails, the step ends again as failed
      if (a.ok) {
        await saveState(e, 'steps', a.key, a.value ?? null, signal);
        for (const act of e.acts) act.steps.delete(s.seq);
      }
      e.stepStarts.delete(a.key);
      e.open = e.open.filter((x) => x !== s.seq);
      await writeStep(e, {
        seq: s.seq, name: String(a.name), kind: 'step', status: a.ok ? (e.run.dry_run ? 'dry_run' : 'ok') : 'failed', ms: Date.now() - s.t0,
        summary: { attempt: a.attempt ?? 1, ...(a.ok ? {} : { status: a.status ?? null, code: a.code ?? null }) },
        detail: a.ok ? { result: a.value ?? null } : undefined, kept: a.ok ? a.kept : undefined, error: a.ok ? null : String(a.error)
      });
      return null;
    }
    case 'delay': {
      const due = e.state.delays?.[a.key];
      if (due && new Date(due).getTime() <= Date.now()) return { done: true };
      const until = due ? new Date(due) : wakeTime(a.wait);
      if (e.run.dry_run || e.run.trigger === 'test') {
        // tests do not wait: the delay is noted and the run goes on
        await saveState(e, 'delays', a.key, new Date().toISOString(), signal, false);
        await writeStep(e, { name: String(a.name), kind: 'delay', status: 'dry_run', summary: { would_wait_until: until.toISOString() } });
        return { done: true };
      }
      await saveState(e, 'delays', a.key, until.toISOString(), signal);
      await writeStep(e, { name: String(a.name), kind: 'delay', status: 'waiting', summary: { until: until.toISOString() } });
      e.suspendedUntil = until;
      return { suspend: true };
    }
    case 'branch': {
      const branches = e.state.branches ?? {};
      if (a.key in branches) return branches[a.key];
      await saveState(e, 'branches', a.key, !!a.value, signal);
      await writeStep(e, { name: String(a.name), kind: 'branch', status: 'ok', summary: { taken: a.value ? 'yes' : 'no' } });
      return !!a.value;
    }
    case 'query': {
      requireScope(e.id.principal, 'read');
      const name = String(a.name);
      const spec = (e.version.queries as Queries)[name];
      if (!spec) throw badRequest(`no query "${name}"; this automation's queries: ${Object.keys(e.version.queries).join(', ') || 'none'}`);
      return call(e, 'query', name, async () => {
        const info = await analyzeQuery(name, spec);
        const reg = await getRegistry();
        for (const code of info.objects) {
          const obj = reg.byKey.get(code);
          if (obj) e.scopesUsed.add(`${obj.api_name}:read`);
        }
        const res = await runQuery(e.id.principal, name, spec, a.params ?? {}, undefined, undefined, Infinity);
        return { value: res.rows, summary: { rows: res.rows.length, truncated: res.truncated }, detail: { params: a.params ?? {}, rows: res.rows } };
      });
    }
    case 'api': {
      const method = String(a.method ?? 'GET').toUpperCase();
      if (!['GET', 'POST', 'PATCH', 'PUT', 'DELETE'].includes(method)) throw badRequest(`api: method ${method} is not supported`);
      const path = String(a.path ?? '');
      if (!path.startsWith('/v1/') || path.includes('..')) throw badRequest('api paths start with /v1/, e.g. /v1/objects/deals/<id>');
      if (BLOCKED_PATHS.some((re) => re.test(path))) throw forbidden(`automations cannot call ${path}`);
      const qs = a.query && typeof a.query === 'object' ? `${path.includes('?') ? '&' : '?'}${new URLSearchParams(a.query as Record<string, string>).toString()}` : '';
      const target = apiScope(method, path);
      if (target) e.scopesUsed.add(`${target.object}:${target.action}`);
      const writes = method !== 'GET' && target?.action !== 'read';
      if (writes) e.inStep(`api.${method.toLowerCase()}('${path}')`);
      const name = `${method} ${path}`;
      if (writes && e.run.dry_run) {
        return call(e, 'api', name, async () => ({ value: { dry_run: true, method, path, body: a.body ?? null }, status: 'dry_run', summary: { method, path, dry_run: true }, detail: { body: a.body ?? null } }));
      }
      // a write gets a retry id that is the same each time this run gets here,
      // so a retried run gets the first answer back instead of a duplicate
      let retryId = '';
      if (writes && e.oldWriteCounts) {
        const nth = (e.oldWriteCounts.get(name) ?? 0) + 1;
        e.oldWriteCounts.set(name, nth);
        retryId = oldWriteId(e.run.id, name, nth);
      } else if (writes) retryId = writeId(e.run.id, String(a.step), name, Number(a.nth));
      return call(e, 'api', name, async () => {
        if (!app) throw new ApiError(503, 'the automation runtime is not ready', 'not_ready');
        const inject = () => app!.inject({
          method: method as 'GET',
          url: path + qs,
          headers: { [AUTOMATION_HEADER]: e.token, 'content-type': 'application/json' },
          ...(method === 'GET' || method === 'DELETE' ? {} : { payload: JSON.stringify(a.body ?? {}) })
        });
        const send = async () => {
          const res = await inject();
          let parsed: unknown = res.body;
          try {
            parsed = res.body ? JSON.parse(res.body) : null;
          } catch {
            // not JSON
          }
          // the save may have gone through just before the connection ended
          if (writes && (parsed as { error?: string })?.error === 'database_unavailable') e.acted(name);
          if (res.statusCode >= 400) {
            let msg = (parsed as { message?: string })?.message ?? `HTTP ${res.statusCode}`;
            if (res.statusCode === 403 && target && !e.has({ kind: 'object', object: target.object, action: target.action as 'read' })) {
              msg += ` (add the scope "${target.object}:${target.action}" to the automation's settings)`;
            }
            throw new ApiError(res.statusCode, `${name}: ${msg}`, (parsed as { error?: string })?.error ?? 'api_error', (parsed as { details?: unknown })?.details);
          }
          return { status: res.statusCode, body: parsed };
        };
        const res = writes ? await once(e.id.principal, 'automation_api', retryId, send) as { status: number; body: unknown } : await send();
        const body = res.body;
        if (target && writes) {
          const id = target.id ?? (body as { id?: string })?.id;
          if (id) e.touched.set(`${target.object}:${id}`, { object: target.object, id, action: target.action });
        }
        return { value: body, summary: { method, path, status: res.status }, detail: { body: a.body ?? null, response: body } };
      });
    }
    case 'fetch': {
      const method = String(a.method ?? 'GET').toUpperCase();
      const headers: Record<string, string> = {};
      let sentHost: unknown;
      if (a.headers && typeof a.headers === 'object') {
        for (const [k, v] of Object.entries(a.headers)) {
          const name = k.toLowerCase();
          if (name === 'host') sentHost = v;
          else if (typeof v === 'string') headers[name] = v;
        }
      }
      let conn: Awaited<ReturnType<typeof useConnection>> | null = null;
      if (a.connection) {
        e.need({ kind: 'connection', name: String(a.connection) }, `connection('${a.connection}')`);
        conn = await useConnection(String(a.connection));
        if (conn.type === 'header' && conn.settings.header_name?.toLowerCase() === 'host') {
          throw badRequest('a connection cannot use Host as its secret header; Host comes from the URL');
        }
      }
      // a webhook_url connection: the stored secret is the address, so the
      // code gives none (connection(name).post) and never learns it
      const hook = conn?.type === 'webhook_url' ? conn : null;
      if (a.webhook && !hook) throw badRequest(`connection "${a.connection}" is not a webhook URL connection: use connection('${a.connection}').fetch(url, {...})`);
      if (hook && !a.webhook) throw badRequest(`connection "${hook.name}" is a webhook URL: post to it with connection('${hook.name}').post({...}), without an address`);
      const url = hook ? webhookTarget(hook) : publicHttpsUrl(String(a.url ?? ''));
      if (!url) throw badRequest('fetch needs a public https URL');
      const host = url.hostname.toLowerCase();
      // Node takes the TLS server name from a Host header too, so another one
      // would send the request, and a connection's key, to another site
      if (sentHost !== undefined && String(sentHost).toLowerCase() !== url.host.toLowerCase()) throw badRequest('fetch cannot set another Host header: it comes from the address');
      let body: string | undefined;
      if (a.json !== undefined) {
        body = JSON.stringify(a.json);
        headers['content-type'] ??= 'application/json';
      } else if (typeof a.body === 'string') body = a.body;
      if (conn) {
        if (!hostAllowed(host, conn.allowed_hosts)) throw forbidden(`connection "${conn.name}" may only be sent to ${conn.allowed_hosts.join(', ')}, not ${host}`);
      } else {
        e.need({ kind: 'fetch', host }, `fetch('${url.origin}')`);
      }
      // Strict mode: only allowed domains (Settings > Security), checked before
      // dry runs too, and again for each redirect below. Only the origin is
      // passed: the message names the host, and a webhook URL's path is secret
      await requireAllowedHost(hook ? url.origin : url.href, 'fetch');
      const writes = method !== 'GET' && method !== 'HEAD';
      if (writes) e.inStep(`fetch ${method} ${url.origin}`, true);
      // what history, errors and the code see of the address: for a webhook
      // URL the host only, since everything after it is the secret
      const shownUrl = hook ? `${url.origin}/…` : `${url.origin}${url.pathname}`;
      const name = `${method} ${shownUrl}`;
      if (writes && e.run.dry_run) {
        return call(e, 'fetch', name, async () => ({ value: { dry_run: true, method, url: shownUrl }, status: 'dry_run', summary: { method, host, dry_run: true }, detail: { body: a.json ?? a.body ?? null } }));
      }
      const scrub = (text: string) => (hook ? scrubWebhookUrl(text, url) : text);
      return call(e, 'fetch', name, async () => {
        const sendUrl = new URL(url.toString());
        if (conn) withCredentials(conn, sendUrl, headers);
        let res: Awaited<ReturnType<typeof fetchPublic>>;
        if (writes) e.acted(name);
        try {
          res = await fetchPublic(sendUrl.toString(), { method, headers, body: body ?? null, maxBytes: 5 * 1024 * 1024, timeoutMs: 30_000, maxRedirects: conn ? 0 : 3,
            // a redirect needs the scope for its host too, like the first address
            checkRedirect: async (next) => {
              e.need({ kind: 'fetch', host: next.hostname.toLowerCase() }, `fetch('${url.origin}') was redirected to ${next.origin}, which`);
              await requireAllowedHost(next.href, 'redirect');
            }
          });
        } catch (err) {
          // an error from the network must not carry a webhook URL into the
          // run history or back to the code
          if (hook && err instanceof Error) err.message = scrub(err.message);
          throw err;
        }
        const type = res.headers['content-type'] ?? '';
        let out: unknown = scrub(res.body.toString('utf8'));
        if (/json/i.test(type)) {
          try {
            out = JSON.parse(out as string);
          } catch {
            // left as text
          }
        }
        const resHeaders = hook ? Object.fromEntries(Object.entries(res.headers).map(([k, v]) => [k, scrub(v)])) : res.headers;
        const value = { status: res.status, ok: res.status < 400, headers: resHeaders, body: out };
        return { value, summary: { method, host, status: res.status, bytes: res.body.length }, detail: { request: { method, url: shownUrl, body: a.json ?? a.body ?? null }, response: { status: res.status, body: out } } };
      });
    }
    case 'ai': {
      e.need({ kind: 'ai' }, 'ai()');
      return call(e, 'ai', `AI (${a.model ?? 'default'})`, async () => {
        try {
          const r = await runAi(a);
          e.aiTokens += r.usage.input_tokens + r.usage.output_tokens;
          e.aiCost += r.cost_usd ?? 0;
          return { value: r, summary: { model: r.model, ...r.usage, cost_usd: r.cost_usd }, detail: { prompt: a.prompt, system: a.system ?? null, answer: r.data ?? r.text, sources: r.sources } };
        } catch (err) {
          const spent = err as { usage?: { input_tokens: number; output_tokens: number }; cost_usd?: number };
          if (spent.usage) {
            e.aiTokens += spent.usage.input_tokens + spent.usage.output_tokens;
            e.aiCost += spent.cost_usd ?? 0;
          }
          throw err;
        }
      });
    }
    case 'notify': {
      e.need({ kind: 'notify_users' }, 'notify()');
      e.inStep('notify()');
      const to = a.to;
      if (e.run.dry_run) return call(e, 'notify', `Notify ${JSON.stringify(to)}`, async () => ({ value: { dry_run: true }, status: 'dry_run', summary: { dry_run: true }, detail: { ...a, __from: undefined } }));
      const key = sendKey(e, 'notify', a.__from, people(to), to);
      return call(e, 'notify', 'Notification email', async () => {
        const r = await notifyOnce(key, (opts) => outbound.queueApiEmail(e.id.principal, { to, subject: a.subject, text: a.text, html: a.html, link: a.link, link_label: a.link_label }, opts));
        return { value: r, summary: { recipients: r.ids.length, once: true }, detail: { to, subject: a.subject } };
      });
    }
    case 'send_email': {
      requireNotSandbox('automation_emails');
      e.inStep('sendEmail()');
      const rec = a.record ?? {};
      if (typeof rec.object !== 'string' || typeof rec.id !== 'string') throw badRequest('sendEmail needs record: {object, id}, the record the email is logged on');
      // who it is sent as
      const as = a.as ?? 'self';
      let userId: string;
      if (as === 'self') {
        if (e.id.actsAs === 'automation') throw badRequest('sendEmail as "self" only works when a person runs the automation; use "record_owner" or a user id');
        e.need({ kind: 'mailbox_send', who: 'self' }, 'sendEmail as yourself');
        userId = e.id.actsAs;
      } else {
        // A Super Admin approved the published version (requireCoverage); nobody
        // has approved a draft.
        if (e.run.draft && !e.run.dry_run && !e.id.canSendAsOtherUsers) throw forbidden('testing a draft that sends as other people needs a Super Admin');
        let target: string | null = null;
        if (as === 'record_owner') {
          if (!e.has({ kind: 'mailbox_send', who: 'record_owner' }) && !e.has({ kind: 'mailbox_send', who: 'any_user' })) e.need({ kind: 'mailbox_send', who: 'record_owner' }, 'sendEmail as the record owner');
          const reg = await getRegistry();
          const obj = reg.byKey.get(rec.object);
          if (!obj?.byName.get('owner')) throw badRequest(`${rec.object} records have no owner`);
          const { rows } = await pool.query(`select owner[1] as owner from crm.${obj.object_type_id} where ${obj.id_column} = $1`, [rec.id]);
          target = rows[0]?.owner ?? null;
          if (!target) throw badRequest('that record has no owner to send as');
          e.scopesUsed.add('mailbox:send:record_owner');
        } else if (typeof as === 'string' && /^[0-9a-f]{10}$/.test(as)) {
          if (!e.has({ kind: 'mailbox_send', who: as }) && !e.has({ kind: 'mailbox_send', who: 'any_user' })) e.need({ kind: 'mailbox_send', who: as }, `sendEmail as user ${as}`);
          target = as;
          e.scopesUsed.add(`mailbox:send:${as}`);
        } else throw badRequest('as is "self", "record_owner" or a user id');
        userId = target;
      }
      const name = `Email as user ${userId}`;
      if (e.run.dry_run) return call(e, 'email', name, async () => ({ value: { dry_run: true }, status: 'dry_run', summary: { dry_run: true }, detail: { to: a.to, subject: a.subject } }));
      const key = sendKey(e, 'email', a.__from, JSON.stringify([rec.object, rec.id, people(a.to), people(a.cc), people(a.bcc)]), a.to);
      return call(e, 'email', name, async () => {
        const senders = await outbound.listSenders(userId, false);
        const mailbox = (typeof a.from === 'string' ? senders.find((s) => s.mailbox === a.from.toLowerCase()) : null) ?? senders.find((s) => s.kind === 'own') ?? senders[0];
        if (!mailbox) throw badRequest(`user ${userId} has no Gmail or Outlook mailbox the CRM can send from (Settings > Mailboxes)`);
        const sender = { ...(await outbound.personById(userId)), automation: e.id.principal.automation };
        const r = await emailOnce(key, mailbox.mailbox, (opts) => outbound.createSend(sender, {
          record: rec, sender: mailbox.key, from_address: mailbox.mailbox, to: a.to, cc: a.cc, bcc: a.bcc, reply_to: a.reply_to,
          subject: a.subject, body_html: a.html ?? a.body_html, add_signature: a.add_signature, track: a.track
        }, opts));
        return { value: r, summary: { status: r.status, mailbox: mailbox.mailbox, once: true }, detail: { to: a.to, subject: a.subject } };
      });
    }
    case 'send_text': {
      requireNotSandbox('automation_texts');
      for (const s of TEXT_SCOPES) e.need(s, 'sendText()');
      e.inStep('sendText()');
      const t = readText(a);
      const name = `Text to contact ${t.contactId}`;
      if (e.run.dry_run) return call(e, 'text', name, async () => ({ value: { dry_run: true }, status: 'dry_run', summary: { dry_run: true }, detail: { contact: t.contactId, to: t.to ?? null, body: t.body, ...(t.channel ? { channel: t.channel, template: t.template ?? null } : {}) } }));
      return call(e, 'text', name, async () => {
        const r = await textOnce({
          id: e.run.id, principal: e.id.principal, ownerId: e.id.actsAs === 'automation' ? null : e.id.actsAs, source: `automation:${e.automation.key}`
        }, t, sendText);
        return { value: r, summary: { status: r.status, message_id: r.id }, detail: { contact: t.contactId, to: r.to_number } };
      });
    }
    case 'run_automation': {
      const key = String(a.key ?? '');
      e.need({ kind: 'automation', key }, `runAutomation('${key}')`);
      e.inStep(`runAutomation('${key}')`);
      const { startChildRun } = await import('./engine.js');
      return call(e, 'run_automation', `Run ${key}`, async () => {
        e.acted(`runAutomation('${key}')`);
        const r = await startChildRun(e.run, e.id, key, a.input ?? null, a.wait !== false, e.historyParents);
        return { value: r, summary: { run_id: r.run_id, status: r.status } };
      });
    }
    case 'schedule_run': {
      e.inStep('scheduleRun()');
      const at = wakeTime(a.at);
      if (e.run.dry_run) return call(e, 'schedule_run', 'Schedule a run', async () => ({ value: { dry_run: true, at }, status: 'dry_run', summary: { at } }));
      const { enqueueRun } = await import('./engine.js');
      return call(e, 'schedule_run', 'Schedule a run', async () => {
        e.acted('scheduleRun()');
        const id = await enqueueRun({
          automationId: e.run.automation_id, trigger: 'scheduled_run', actsAs: e.run.acts_as, personScopes: e.run.person_scopes, startedBy: e.run.started_by, runAt: at,
          input: a.payload ?? null, parentRunId: e.run.id, objectTypeId: e.run.object_type_id, recordId: e.run.record_id
        });
        return { value: { run_id: id, at }, summary: { run_id: id, at } };
      });
    }
    case 'wait': {
      const ms = Math.max(0, Math.min(30_000, Number(a.ms) || 0));
      await sleep(ms, undefined, { signal });
      return null;
    }
    case 'log': {
      if (e.logs.length < MAX_LOGS) e.logs.push({ at: new Date().toISOString(), level: String(a.level ?? 'log'), text: (a.args ?? []).join(' ').slice(0, 2000) });
      return null;
    }
    default:
      throw badRequest(`unknown call ${op}`);
  }
}

// What the code gets as ctx.
async function contextFor(e: Exec): Promise<Record<string, unknown>> {
  let record: unknown = null;
  if (e.run.object_type_id && e.run.record_id && app) {
    const obj = (await getRegistry()).byKey.get(e.run.object_type_id);
    if (obj) {
      const res = await app.inject({ method: 'GET', url: `/v1/objects/${obj.api_name}/${e.run.record_id}`, headers: { [AUTOMATION_HEADER]: e.token } });
      if (res.statusCode === 503) throw new ApiError(503, 'the record could not be read: the CRM lost its connection to the database for a moment', 'database_unavailable');
      record = res.statusCode === 200 ? JSON.parse(res.body) : { id: e.run.record_id, object: obj.api_name, unreadable: true };
    }
  }
  return {
    automation: { key: e.automation.key, name: e.automation.name },
    run: { id: e.run.id, attempt: e.run.attempt, dry_run: e.run.dry_run, draft: e.run.draft, started_at: new Date().toISOString() },
    trigger: { type: e.run.trigger, ...e.run.trigger_detail },
    record,
    input: e.run.input ?? null,
    acts_as: e.id.actsAs === 'automation' ? 'automation' : { user_id: e.id.actsAs }
  };
}

async function identityFor(run: RunRow, a: AutomationRow, scopes: string[]): Promise<RunIdentity> {
  let id: RunIdentity;
  if (run.acts_as === 'automation') id = await automationIdentity(a.name ?? a.key, scopes);
  else {
    const { rows } = await pool.query(
      `select 1 from crm.pc_0000 u where u.pc_0000_id = $1 and ${USER_CAN_SIGN_IN('u')}`, [run.acts_as]
    );
    if (!rows.length) throw forbidden('the person who started this run can no longer sign in');
    const person = await personById(run.acts_as);
    id = await personIdentity({ ...person, scopes: new Set(run.person_scopes) }, scopes, run.draft);
  }
  id.principal.automation = { id: a.id, runId: run.id, name: a.name ?? a.key };
  return id;
}

function lostOutcome(e: Exec, error: string): RunOutcome {
  const act = e.acts.find((x) => x.steps.size);
  if (!act) return { status: 'failed', error, retryable: true, lost: true };
  return {
    status: 'failed', retryable: false,
    error: `the CRM lost its connection to the database in the middle of a step that had already called ${act.what}. That may have been done, so the step is not repeated by itself: check it, then run the automation again. (${error})`
  };
}

// Runs (or resumes) a run already marked running. The caller (engine.ts)
// writes the outcome.
export async function executeRun(run: RunRow, historyParents: readonly string[] = []): Promise<{ outcome: RunOutcome; exec: Exec | null }> {
  if (run.acts_as !== 'automation' && !run.person_scopes) {
    return { outcome: { status: 'canceled', reason: 'this run has no saved credential scopes; start a new run' }, exec: null };
  }
  const a = await loadAutomation(run.automation_id);
  if (!run.version_id) return { outcome: { status: 'failed', error: 'the run has no version', retryable: false }, exec: null };
  const version = await loadVersion(run.version_id);
  if (historyParents.length) {
    // The runs waiting on this one get its data, so whoever reads their
    // details needs this version's scopes too. Added before it can answer;
    // runs from before migration 0232 (null) stay unknown.
    const scopes = version.config.scopes.map(parseScope).filter((s) => s.kind !== 'automation').map(scopeText);
    if (scopes.length) {
      await pool.query(
        `update auth.automation_runs
         set child_history_scopes = array(select distinct unnest(child_history_scopes || $2::text[]))
         where id = any($1::bigint[]) and child_history_scopes is not null`,
        [historyParents, scopes]
      );
    }
  }
  let code: string;
  try {
    code = compileAutomation(version.source);
  } catch (err) {
    return { outcome: { status: 'failed', error: (err as Error).message, retryable: false }, exec: null };
  }
  let id: RunIdentity;
  try {
    id = await identityFor(run, a, version.config.scopes);
  } catch (err) {
    if (databaseLost(err)) throw err;
    return { outcome: { status: 'failed', error: (err as Error).message, retryable: false }, exec: null };
  }
  const { rows } = await pool.query<{ seq: number }>('select coalesce(max(seq), 0) as seq from auth.automation_steps where run_id = $1', [run.id]);
  const e = new Exec(run, a, version, id, run.state ?? {}, historyParents);
  e.seq = rows[0].seq;
  e.resumed = e.seq > 0;
  try {
    if ((e.seq > 0 || run.attempt > 1) && await keepsOldWriteIds(id.principal.actor, run.id)) e.oldWriteCounts = new Map();
    const ctx = await contextFor(e);
    const res = await runInSandbox({
      runId: run.id,
      code,
      ctx,
      timeoutMs: version.config.timeout_seconds * 1000,
      onCall: (op, args, signal) => dispatch(e, op, args, signal)
    }, historyParents.length > 0);
    if (res.ok) {
      let output = res.value;
      if (JSON.stringify(output ?? null).length > MAX_OUTPUT) output = { truncated: true, note: 'the return value was larger than 1 MB' };
      return { outcome: { status: 'succeeded', output }, exec: e };
    }
    if (res.suspended && e.suspendedUntil) return { outcome: { status: 'waiting', until: e.suspendedUntil }, exec: e };
    // the code may have put its own words around the error
    if ([...e.lost].some((m) => res.error.includes(m)) || (res.timedOut && e.waited)) return { outcome: lostOutcome(e, res.error), exec: e };
    return { outcome: { status: 'failed', error: res.error, retryable: !!(res.crashed || res.timedOut || e.transient) }, exec: e };
  } catch (err) {
    if (isLost(err)) return { outcome: lostOutcome(e, (err as Error).message), exec: e };
    return { outcome: { status: 'failed', error: (err as Error).message, retryable: true }, exec: e };
  } finally {
    revokeRunToken(e.token);
  }
}

export type { Exec };
