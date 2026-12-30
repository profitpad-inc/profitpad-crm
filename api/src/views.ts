import { createHash } from 'node:crypto';
import { Script } from 'node:vm';
import { transform } from 'sucrase';
import type pg from 'pg';
import { databaseLost, pool, withTx, type Db } from './db.js';
import { ApiError, badRequest, forbidden, notFound } from './errors.js';
import { hasPermission, propertyAccess, requireObjectPermission, type Principal } from './auth.js';
import { getRegistry } from './registry.js';
import { createRecord, onWrite, SLUG_RE } from './records.js';
import { findIcons, ICON_NAMES } from './icons.js';
import { isUrlImport, MAX_URL_IMPORTS, urlImportProblem, viewScriptDomains } from './view-outside-code.js';
import { cspSources, ownOrigins } from './strict-mode.js';
import { createQueue, QueueTimeout } from './view-queue.js';
import { compareAsDatetimes } from './view-dates.js';
import { noteRun } from './view-speed.js';

// Custom views (migration 0031): React (TSX) source plus named read-only SQL
// queries over view_data, run as pc_view_reader so row-level security
// (0030) limits rows to what the viewer may see. The source runs in a
// sandboxed iframe in the browser (web/src/view-runtime), never here.

export const VIEW_MODULES = ['react', 'react/jsx-runtime', '@pcrm/view', 'recharts'] as const;
export const PARAM_TYPES = { text: 'text', number: 'numeric', date: 'date', datetime: 'timestamptz', boolean: 'boolean' } as const;
export type ParamType = keyof typeof PARAM_TYPES;
export const MAX_SOURCE = 200_000;
export const MAX_QUERIES = 30;
export const ROW_CAP = 5000;
const QUERY_TIMEOUT = '10s';
const QUERY_TIMEOUT_MS = 10_000;
// how long someone waits for a query to start when many run at once
const QUERY_WAIT_MS = 30_000;
// the most text one result may hold: rows are capped, but a single value is not
export const RESULT_MAX_BYTES = 20 * 1024 ** 2;
const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;

export interface QuerySpec {
  sql: string;
  params: Record<string, ParamType>;
  // how long a result may be reused, for slow totals (see runQuery)
  cache_minutes?: number;
}
export type Queries = Record<string, QuerySpec>;

export interface QueryAnalysis {
  objects: string[];
  columns: { object: string; column: string }[];
  output: { name: string; type: string }[];
}

export interface QueryResult {
  columns: { name: string; type: string }[];
  rows: Record<string, unknown>[];
  truncated: boolean;
  // how long the database took, without waiting for a turn (view-speed.ts)
  ms?: number;
  // an earlier result given again (cache_minutes); ms is that run's
  from_cache?: boolean;
}

// ---- params ----------------------------------------------------------------------

// :name placeholders outside quotes. "::" casts are left alone, so
// ":since::date" is the param since cast to date. :me is the viewer's user id.
function scanParams(sql: string): { name: string; start: number; end: number }[] {
  const out: { name: string; start: number; end: number }[] = [];
  let quote: string | null = null;
  for (let i = 0; i < sql.length; i++) {
    const ch = sql[i];
    if (quote) {
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"') {
      quote = ch;
      continue;
    }
    if (ch !== ':' || sql[i - 1] === ':' || sql[i + 1] === ':') continue;
    const m = /^[a-z_][a-z0-9_]*/i.exec(sql.slice(i + 1));
    if (!m) continue;
    out.push({ name: m[0].toLowerCase(), start: i, end: i + 1 + m[0].length });
    i += m[0].length;
  }
  return out;
}

function substitute(sql: string, replace: (name: string) => string): string {
  let out = '';
  let at = 0;
  for (const p of scanParams(sql)) {
    out += sql.slice(at, p.start) + replace(p.name);
    at = p.end;
  }
  return out + sql.slice(at);
}

// {"name": {"sql": "...", "params": {"since": "date"}}}; a plain string is a
// query without params. Every :param in the SQL must be declared.
export function parseQueries(raw: unknown): Queries {
  let value = raw;
  if (typeof value === 'string') {
    try {
      value = value.trim() === '' ? {} : JSON.parse(value);
    } catch {
      throw badRequest('queries must be JSON: {"name": {"sql": "select ...", "params": {"p": "text"}}}');
    }
  }
  if (value === null || value === undefined) return {};
  if (typeof value !== 'object' || Array.isArray(value)) throw badRequest('queries must be an object of named queries');
  const entries = Object.entries(value as Record<string, unknown>);
  if (entries.length > MAX_QUERIES) throw badRequest(`a view can have at most ${MAX_QUERIES} queries`);
  const out: Queries = {};
  for (const [name, spec] of entries) {
    if (!NAME_RE.test(name)) throw badRequest(`query name "${name}" must be lowercase letters, digits and underscores`);
    const s = typeof spec === 'string' ? { sql: spec } : spec;
    if (!s || typeof s !== 'object' || typeof (s as { sql?: unknown }).sql !== 'string') throw badRequest(`query "${name}" needs "sql"`);
    const sql = (s as { sql: string }).sql.trim();
    const params: Record<string, ParamType> = {};
    const declared = (s as { params?: unknown }).params ?? {};
    if (typeof declared !== 'object' || Array.isArray(declared) || declared === null) throw badRequest(`query "${name}": params must be {"name": "type"}`);
    for (const [p, t] of Object.entries(declared as Record<string, unknown>)) {
      if (!NAME_RE.test(p) || p === 'me') throw badRequest(`query "${name}": "${p}" is not a valid param name ("me" is built in)`);
      if (typeof t !== 'string' || !(t in PARAM_TYPES)) throw badRequest(`query "${name}": param "${p}" type must be one of ${Object.keys(PARAM_TYPES).join(', ')}`);
      params[p] = t as ParamType;
    }
    for (const used of scanParams(sql)) {
      if (used.name !== 'me' && !params[used.name]) throw badRequest(`query "${name}" uses :${used.name}, which is not in its params`);
    }
    const cache = (s as { cache_minutes?: unknown }).cache_minutes;
    if (cache !== undefined && (typeof cache !== 'number' || !Number.isInteger(cache) || cache < 1 || cache > 60)) throw badRequest(`query "${name}": cache_minutes must be a whole number from 1 to 60`);
    out[name] = cache === undefined ? { sql, params } : { sql, params, cache_minutes: cache as number };
  }
  return out;
}

function paramValue(query: string, name: string, type: ParamType, v: unknown): unknown {
  if (v === undefined || v === null || v === '') return null;
  const fail = () => badRequest(`query "${query}": param "${name}" must be a ${type}`);
  switch (type) {
    case 'text':
      if (typeof v !== 'string') throw fail();
      return v;
    case 'number':
      if (typeof v === 'number' && Number.isFinite(v)) return String(v);
      if (typeof v === 'string' && /^-?\d+(\.\d+)?$/.test(v.trim())) return v.trim();
      throw fail();
    case 'date':
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(v) || Number.isNaN(Date.parse(v))) throw fail();
      return v;
    case 'datetime':
      if (typeof v !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(v) || Number.isNaN(Date.parse(v))) throw fail();
      return new Date(v).toISOString();
    case 'boolean':
      if (typeof v !== 'boolean') throw fail();
      return v;
  }
}

// ---- compile and analyze ---------------------------------------------------------

const hash = (s: string) => createHash('sha256').update(s).digest('hex');

// sucrase only strips types and JSX, so code that is not valid JavaScript
// (an await inside a plain arrow, an unclosed template) compiles here and
// only fails in the viewer's frame. Parse it the way the frame runs it
// (new Function(require, exports, module, code)) without running anything.
// sucrase keeps line numbers, so the error points at the source line.
function checkParses(source: string, code: string) {
  try {
    new Script(`(function (require, exports, module) {\n${code}\n})`, { filename: 'view.js' });
  } catch (err) {
    const e = err as Error;
    const at = /view\.js:(\d+)/.exec(e.stack ?? '');
    const line = at ? Number(at[1]) - 1 : 0;
    const text = line > 0 ? source.split('\n')[line - 1]?.trim() : '';
    throw badRequest(`the code does not run: ${e.message}${line > 0 ? ` (line ${line}${text ? `: ${text.slice(0, 160)}` : ''})` : ''}`);
  }
}
const compiled = new Map<string, string>();

// Dates in views use the CRM's date picker (DateInput, or TextInput type="date",
// which draws it), never the browser's own calendar. Checked when a draft is
// saved or a package installs a view, not when a published view is served, so
// views saved before this rule keep working until they are next saved.
const NATIVE_DATE = /<input\b[^>]*?\btype\s*=\s*\{?\s*(['"`])(date|datetime-local|month|week)\1/i;
export function checkInputs(source: string): void {
  const m = NATIVE_DATE.exec(source);
  if (!m) return;
  const line = source.slice(0, m.index).split('\n').length;
  throw badRequest(`line ${line}: views must use the CRM's date picker, not <input type="${m[2]}">. Use <DateInput value onChange />${m[2] === 'datetime-local' ? ' with withTime' : ''} from @pcrm/view (or <TextInput type="date" />, which draws it); see view_guide topic ui_kit`);
}


// TSX -> a CommonJS module whose require() only knows VIEW_MODULES (and pinned
// https:// modules, loaded by the frame first) and whose default export is the
// page component. Cached by source hash.
export function compileSource(source: string): string {
  if (typeof source !== 'string' || source.trim() === '') throw badRequest('the view has no code');
  if (source.length > MAX_SOURCE) throw badRequest(`the code is longer than ${MAX_SOURCE} characters`);
  const key = hash(source);
  const hit = compiled.get(key);
  if (hit) return hit;
  let code: string;
  try {
    code = transform(source, {
      transforms: ['typescript', 'jsx', 'imports'],
      jsxRuntime: 'automatic',
      production: true,
      filePath: 'view.tsx'
    }).code;
  } catch (err) {
    throw badRequest(`the code does not compile: ${(err as Error).message}`);
  }
  checkParses(source, code);
  let urls = 0;
  for (const m of code.matchAll(/\brequire\(\s*(['"])([^'"]+)\1\s*\)/g)) {
    if ((VIEW_MODULES as readonly string[]).includes(m[2])) continue;
    // npm packages by pinned URL from an allowed view script domain (view-outside-code.ts)
    if (isUrlImport(m[2])) {
      const problem = urlImportProblem(m[2]);
      if (problem) throw badRequest(problem);
      if (++urls > MAX_URL_IMPORTS) throw badRequest(`a view can import at most ${MAX_URL_IMPORTS} modules from the web`);
      continue;
    }
    throw badRequest(`views can only import ${VIEW_MODULES.filter((x) => x !== 'react/jsx-runtime').join(', ')} or a pinned https:// module from an allowed view script domain (not "${m[2]}"); see view_guide topic outside_code`);
  }
  if (!/\bexports\.\s*default\s*=/.test(code)) throw badRequest('the code must have a default export: the page component (export default function MyView() {...})');
  if (compiled.size > 500) compiled.clear();
  compiled.set(key, code);
  return code;
}

const analyses = new Map<string, QueryAnalysis>();

// meta.analyze_view_query checks the SQL without running it. Cached per
// schema version (registry) and SQL.
export async function analyzeQuery(name: string, spec: QuerySpec): Promise<QueryAnalysis> {
  const version = (await getRegistry()).version;
  const key = `${version}:${hash(JSON.stringify(spec))}`;
  const hit = analyses.get(key);
  if (hit) return hit;
  const probe = substitute(spec.sql, (p) => `(null::${PARAM_TYPES[p === 'me' ? 'text' : spec.params[p]]})`);
  let info: QueryAnalysis;
  try {
    const { rows } = await pool.query('select meta.analyze_view_query($1) as info', [probe]);
    info = rows[0].info;
  } catch (err) {
    if (databaseLost(err)) throw err;
    throw badRequest(`query "${name}": ${(err as Error).message}`, { query: name });
  }
  if (analyses.size > 2000) analyses.clear();
  analyses.set(key, info);
  return info;
}

// The same checks as saving a draft, on a given connection, so a package
// install can check views against objects its own transaction just created.
// Not cached: the registry version does not know those objects yet.
export async function checkViewOn(c: pg.PoolClient, label: string, source: string, rawQueries: unknown): Promise<Queries> {
  try {
    compileSource(source);
    checkInputs(source);
  } catch (err) {
    throw badRequest(`${label}: ${(err as Error).message}`);
  }
  const queries = parseQueries(rawQueries);
  await checkQueriesOn(c, label, queries);
  return queries;
}

// Runs each query's plan check in this transaction (savepoints), so it sees
// objects and properties made earlier in it, such as a package install's.
export async function checkQueriesOn(c: pg.PoolClient, label: string, queries: Queries): Promise<void> {
  for (const [name, spec] of Object.entries(queries)) {
    const probe = substitute(spec.sql, (p) => `(null::${PARAM_TYPES[p === 'me' ? 'text' : spec.params[p]]})`);
    await c.query('savepoint view_check');
    try {
      await c.query('select meta.analyze_view_query($1)', [probe]);
      await c.query('release savepoint view_check');
    } catch (err) {
      if (databaseLost(err)) throw err;
      await c.query('rollback to savepoint view_check');
      throw badRequest(`${label}, query "${name}": ${(err as Error).message}`);
    }
  }
}

// What the caller's roles allow: Read on every object the query reads, and no
// hidden property among its columns. Rows are limited by row-level security.
export async function checkQueryAccess(p: Principal, name: string, info: QueryAnalysis): Promise<void> {
  if (!p.permissions) return;
  const reg = await getRegistry();
  for (const code of info.objects) {
    const obj = reg.byKey.get(code);
    if (!obj) throw forbidden(`query "${name}" reads an unrecognized object`);
    requireObjectPermission(p, obj, 'read');
  }
  for (const c of info.columns) {
    const obj = reg.byKey.get(c.object);
    if (!obj) throw forbidden(`query "${name}" reads an unrecognized object`);
    const direct = obj.byName.get(c.column.toLowerCase());
    // The analyzer already strips __label. Match the remaining generated
    // names as emitted by _refresh_views, including PostgreSQL's 63 byte
    // limit (property names are ASCII).
    const prop = direct?.api_name === c.column ? direct : obj.properties.find((candidate) => {
      if (candidate.is_base || candidate.record_status !== 'active') return false;
      const suffix = candidate.type === 'dropdown' ? '__label'
        : candidate.type === 'email' || candidate.type === 'phone' ? '__all' : null;
      return suffix !== null && (candidate.api_name + suffix).slice(0, 63) === c.column;
    });
    if (!prop) {
      // _refresh_views exposes record_status without a registry property.
      if (c.column === 'record_status') continue;
      throw forbidden(`query "${name}" reads an unrecognized column on ${obj.label_plural}`);
    }
    if (propertyAccess(p, prop) === 'hidden') {
      throw forbidden(`query "${name}" reads ${obj.label_plural} ${prop.label}, which your roles hide`);
    }
  }
}

// ---- run ------------------------------------------------------------------------

// [pcrm.access, owner ids, sharing rule ids, objects whose every record the
// caller reads (migration 0123)]
function rlsSettings(p: Principal): [string, string[], number[], string[]] {
  const perms = p.permissions;
  if (!perms || !p.userId) return ['all', [], [], []];
  const all = [...perms.objects].filter(([, o]) => o.readAll).map(([code]) => code);
  return ['restricted', perms.ownScope === 'own' ? [p.userId] : perms.teamUserIds, perms.sharingRules.map((r) => r.id), all];
}

// What view_data.property_history must leave out for the caller (migration
// 0089): "pc_0012:*" for an object their roles cannot read, "pc_0012:amount"
// for a property their roles hide.
async function hiddenForHistory(p: Principal): Promise<string[]> {
  const perms = p.permissions;
  if (!perms) return [];
  const out: string[] = [];
  for (const obj of (await getRegistry()).objects) {
    if (!perms.objects.get(obj.object_type_id)?.read) {
      out.push(`${obj.object_type_id}:*`);
      continue;
    }
    for (const prop of obj.properties) {
      if (propertyAccess(p, prop) === 'hidden') out.push(`${obj.object_type_id}:${prop.api_name}`);
    }
  }
  return out;
}

// Postgres array literal of plain strings (codes and api_names: no quotes or commas)
const textArray = (items: string[]) => `{${items.map((s) => `"${s}"`).join(',')}}`;

const INT8 = 20;
const NUMERIC = 1700;

// The query with its row cap and size cap. The database adds up the rows' text
// as it goes and stops with an error at the row that passes the limit, before
// that row is sent, so the API never holds more than the limit. (A cast that
// fails is the only way plain SQL can stop itself; TOO_LARGE marks it.)
const TOO_LARGE = 'pcrm_result_too_large';
export const cappedSql = (sql: string, limit: number, maxBytes = RESULT_MAX_BYTES): string =>
  `select * from (
     select pcrm_row.*, sum(octet_length((pcrm_row.*)::text)) over (rows unbounded preceding) as pcrm_bytes
     from (select * from (${sql}) q limit ${limit + 1}) pcrm_row
   ) pcrm_sized where case when pcrm_bytes <= ${maxBytes} then true else (pcrm_bytes || ' ${TOO_LARGE}')::boolean end`;

// Viewers who do not see every record have a second associations view,
// view_own (migration 0250): much faster over many associations, but it takes
// some milliseconds more to plan. Postgres' own estimate of the plain view's
// cost decides: a lookup of a record or two is under 100, a query over a
// table many thousands. Viewers with sharing rules always get it: the plain
// view works out what the rules share again for every record it checks.
// Both views show the same rows.
const OWN_VIEW_COST = 5000;
export const readsAssociations = (sql: string): boolean => /\bassociations\b/i.test(sql);

async function useOwnAssociations(client: pg.PoolClient, sql: string, values: unknown[], hasRules: boolean): Promise<void> {
  if (!hasRules) {
    const { rows } = await client.query({ text: `explain (format json) ${sql}`, values });
    if (rows[0]['QUERY PLAN'][0].Plan['Total Cost'] < OWN_VIEW_COST) return;
  }
  // what a sharing rule shares cannot be worked out in a parallel worker (migration 0261)
  await client.query(`select set_config('search_path', 'view_own, view_data, pg_catalog, public', true)${hasRules ? ", set_config('max_parallel_workers_per_gather', '0', true)" : ''}`);
}

// Results of queries with cache_minutes, so many people opening the same slow
// report run it once. A result is reused only for the same SQL, values and
// access settings; every caller still passes checkQueryAccess first. Callers
// with sharing rules are left out: what a rule shares can change under the
// same id. Errors are not kept, nor are results over CACHE_ROWS rows.
// A result whose time is up is still given once more while one run in the
// background replaces it, until it is twice as old as cache_minutes: then
// people wait for the new one. The key holds the registry version, so nothing
// from before a change to objects or properties is reused.
const CACHE_ROWS = 200;
const CACHE_ENTRIES = 500;
interface CachedResult { until: number; staleUntil: number; refreshing?: boolean; result: Promise<QueryResult> }
const cached = new Map<string, CachedResult>();

export function reuseResult(key: string, minutes: number, run: () => Promise<QueryResult>, now = Date.now()): Promise<QueryResult> {
  const hit = cached.get(key);
  if (hit && hit.staleUntil > now) {
    if (hit.until <= now && !hit.refreshing) {
      hit.refreshing = true;
      const fresh: CachedResult = { until: now + minutes * 60_000, staleUntil: now + 2 * minutes * 60_000, result: run() };
      fresh.result.then(
        (r) => {
          if (cached.get(key) !== hit) return;
          if (r.rows.length > CACHE_ROWS) cached.delete(key);
          else cached.set(key, fresh);
        },
        // the old result stays until its own time is up; the next request tries again
        () => { hit.refreshing = false; }
      );
    }
    return hit.result.then((r) => ({ ...structuredClone(r), from_cache: true }));
  }
  cached.delete(key);
  for (const [k, v] of cached) if (v.staleUntil <= now || cached.size >= CACHE_ENTRIES) cached.delete(k);
  const entry: CachedResult = { until: now + minutes * 60_000, staleUntil: now + 2 * minutes * 60_000, result: run() };
  cached.set(key, entry);
  const drop = () => { if (cached.get(key) === entry) cached.delete(key); };
  return entry.result.then(
    (r) => { if (r.rows.length > CACHE_ROWS) drop(); return structuredClone(r); },
    (err) => { drop(); throw err; }
  );
}

// How many view queries run at once in this process (view-queue.ts); the rest
// of the pool stays free for record pages. Fewer than 12 of the 20 did not make
// those any quicker, and more reports ran out of time waiting for their turn.
// PCRM_VIEW_QUERIES sets another number.
export const viewQueryLimit = (poolMax: number, setting?: string): number => {
  const n = Number(setting);
  return Math.max(1, Math.min(Number.isInteger(n) && n > 0 ? n : 12, poolMax - 1));
};
const queue = createQueue(viewQueryLimit(pool.options.max ?? 20, process.env.PCRM_VIEW_QUERIES));

const tookTooLong = (name: string) => new ApiError(504, `query "${name}" took longer than ${QUERY_TIMEOUT}`, 'timeout', { query: name });

// not the query's fault: it never started
const tooBusy = (name: string, waited: number) => new ApiError(503, `too many reports are running at once: query "${name}" waited ${Math.round(waited / 1000)} seconds for its turn and did not start. Try again in a moment`, 'busy', { query: name });

// A connection from the pool, or QueueTimeout when none came free in time.
async function connectBy(deadline: number): Promise<pg.PoolClient> {
  const asked = pool.connect();
  if (!Number.isFinite(deadline)) return asked;
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      // one that still comes goes straight back
      asked.then((c) => c.release(), () => undefined);
      reject(new QueueTimeout());
    }, Math.max(0, deadline - Date.now()));
  });
  return Promise.race([asked, late]).finally(() => clearTimeout(timer));
}

// Runs one query read-only as pc_view_reader with the viewer's row-level
// security settings, a 10s limit once it starts, a row cap and a size cap.
// signal: the caller is gone, so a query that still waits is dropped. waitMs:
// how long it may wait to start; Infinity for work nobody sits waiting for
// (automations, documents), which should finish late rather than fail.
export async function runQuery(
  p: Principal, name: string, spec: QuerySpec, input: Record<string, unknown> = {}, limit = ROW_CAP, signal?: AbortSignal, waitMs = QUERY_WAIT_MS
): Promise<QueryResult> {
  if (input === null || typeof input !== 'object' || Array.isArray(input)) throw badRequest('params must be an object');
  for (const k of Object.keys(input)) {
    if (!spec.params[k]) throw badRequest(`query "${name}" has no param "${k}"`);
  }
  const info = await analyzeQuery(name, spec);
  await checkQueryAccess(p, name, info);
  const values: unknown[] = [];
  const index = new Map<string, number>();
  const datetimes = await datetimeColumns();
  const sql = substitute(compareAsDatetimes(spec.sql, spec.params, datetimes), (param) => {
    if (!index.has(param)) {
      values.push(param === 'me' ? p.userId : paramValue(name, param, spec.params[param], input[param]));
      index.set(param, values.length);
    }
    return `$${index.get(param)}::${PARAM_TYPES[param === 'me' ? 'text' : spec.params[param]]}`;
  });
  const [access, owners, rules, allObjects] = rlsSettings(p);
  const hidden = textArray(await hiddenForHistory(p));
  const key = JSON.stringify([(await getRegistry()).version, sql, values, access, owners, rules, allObjects, hidden, limit]);
  const until = Date.now() + waitMs;
  const run = (gone?: AbortSignal) => queue.add({
    key, who: p.userId ?? p.actor, waitMs: until - Date.now(), signal: gone,
    run: (deadline) => execute(name, sql, values, info, { access, owners, rules, allObjects, hidden }, limit, deadline).then(
      (r) => { noteRun(spec.sql, r.ms ?? 0); return r; },
      (err) => { if (err instanceof ApiError && err.code === 'timeout') noteRun(spec.sql, QUERY_TIMEOUT_MS); throw err; }
    )
  });
  const busy = (err: unknown) => { throw err instanceof QueueTimeout ? tooBusy(name, waitMs) : err; };
  if (!spec.cache_minutes || rules.length) return run(signal).catch(busy);
  // kept for others too, so it goes on without this caller
  return reuseResult(key, spec.cache_minutes, () => run()).catch((err) => {
    // whoever asked first waited as long as they may; this caller still has time
    if (err instanceof QueueTimeout && until - Date.now() > 1000) return run(signal);
    throw err;
  }).catch(busy);
}

// The names of datetime columns, for compareAsDatetimes; once per change of the setup.
let datetimeNames: { version: unknown; names: ReadonlySet<string> } | null = null;
async function datetimeColumns(): Promise<ReadonlySet<string>> {
  const reg = await getRegistry();
  if (datetimeNames?.version !== reg.version) {
    const names = reg.objects.flatMap((o) => o.properties.filter((x) => (x.type === 'calculation' ? x.calc_output_type : x.type) === 'datetime').map((x) => x.api_name));
    datetimeNames = { version: reg.version, names: new Set(names) };
  }
  return datetimeNames.names;
}

async function execute(
  name: string, sql: string, values: unknown[], info: QueryAnalysis,
  { access, owners, rules, allObjects, hidden }: { access: string; owners: string[]; rules: number[]; allObjects: string[]; hidden: string }, limit: number, deadline: number
): Promise<QueryResult> {
  const client = await connectBy(deadline);
  try {
    await client.query('begin read only');
    await client.query('set local role pc_view_reader');
    await client.query(
      `select set_config('pcrm.access', $1, true), set_config('pcrm.owner_ids', $2, true), set_config('pcrm.rule_ids', $3, true),
              set_config('statement_timeout', $4, true), set_config('search_path', 'view_data, pg_catalog, public', true),
              set_config('pcrm.hidden_properties', $5, true), set_config('pcrm.all_objects', $6, true),
              -- compiling a plan (jit) cost these queries more time than it saved
              set_config('jit', 'off', true),
              -- the number of groups is often guessed far too high, and then a year
              -- of email was counted by one process, not three: 230 ms, not 137
              set_config('parallel_tuple_cost', '0.01', true),
              -- record ids are text: sorting them to merge two lists took seconds
              -- where a hash join takes a third of one
              set_config('enable_mergejoin', 'off', true),
              -- past 8 tables Postgres joins in the order written. A view's tables
              -- bring their dropdown labels along, so three or four make 8, and the
              -- last call of each of 100 deals was found by reading every call
              set_config('join_collapse_limit', '20', true), set_config('from_collapse_limit', '20', true)`,
      [access, `{${owners.join(',')}}`, `{${rules.join(',')}}`, `${QUERY_TIMEOUT_MS}ms`, hidden, textArray(allObjects)]
    );
    let res: pg.QueryResult;
    let ms: number;
    try {
      const text = cappedSql(sql, limit);
      if (access === 'restricted' && readsAssociations(sql)) await useOwnAssociations(client, text, values, rules.length > 0);
      const started = performance.now();
      res = await client.query({ text, values });
      ms = Math.round(performance.now() - started);
    } catch (err) {
      const e = err as { code?: string; message: string };
      if (e.code === '57014') throw tookTooLong(name);
      if (databaseLost(err)) throw err;
      if (e.message.includes(TOO_LARGE)) {
        throw new ApiError(413, `query "${name}" returned more than ${RESULT_MAX_BYTES / 1024 ** 2} MB: select fewer rows, or leave out long text columns`, 'too_large', { query: name });
      }
      throw badRequest(`query "${name}" failed: ${e.message}`, { query: name });
    }
    const numeric = new Set(res.fields.filter((f) => f.dataTypeID === INT8 || f.dataTypeID === NUMERIC).map((f) => f.name));
    const rows = res.rows.slice(0, limit).map((r) => {
      delete r.pcrm_bytes;
      for (const k of numeric) {
        if (typeof r[k] === 'string' && Number.isFinite(Number(r[k]))) r[k] = Number(r[k]);
      }
      return r;
    });
    return { columns: info.output, rows, truncated: res.rows.length > limit, ms };
  } finally {
    await client.query('rollback').catch(() => undefined);
    client.release();
  }
}

// ---- records ----------------------------------------------------------------------

export interface ViewRow {
  id: string;
  name: string | null;
  slug: string;
  icon: string | null;
  description: string | null;
  status: 'draft' | 'published';
  audience: 'admins' | 'everyone';
  // whether the view's text boxes offer snippets (null: yes)
  allow_snippets: 'true' | 'false' | null;
  draft_source: string | null;
  draft_queries: string | null;
  source: string | null;
  queries: string | null;
  published_at: Date | null;
  updated_at: Date;
}

const VIEW_COLUMNS = `pc_0055_id as id, name, slug, icon, description, status[1] as status, audience[1] as audience,
  allow_snippets[1] as allow_snippets, draft_source, draft_queries, source, queries, published_at, updated_at`;

export async function loadView(db: Db, slugOrId: string): Promise<ViewRow> {
  const { rows } = await db.query(
    `select ${VIEW_COLUMNS} from crm.pc_0055 where (lower(slug) = lower($1) or pc_0055_id = $1) and record_status = 'active'`,
    [slugOrId]
  );
  if (!rows[0]) throw notFound(`no view "${slugOrId}"`);
  return rows[0];
}

export async function listViews(p: Principal): Promise<ViewRow[]> {
  const { rows } = await pool.query(`select ${VIEW_COLUMNS} from crm.pc_0055 where record_status = 'active' order by lower(name), pc_0055_id`);
  return (rows as ViewRow[]).filter((v) => canOpen(p, v, false));
}

const isAdmin = (p: Principal) => p.permissions === null;
// Creating, changing, publishing and archiving views: the schema scope (Super
// Admins in the UI, admin keys and MCP connections), or a role with the Views
// permission (migration 0205), which connected apps get too.
export const canEditViews = (p: Principal) => p.scopes.has('admin') || p.scopes.has('schema') || hasPermission(p, 'views');
export function requireViewEdit(p: Principal): void {
  if (!canEditViews(p)) throw forbidden('this needs the Views permission');
}

// Drafts are for those who edit views; a published view is open to them and
// Super Admins, or to everyone when its audience says so.
export function canOpen(p: Principal, v: ViewRow, draft: boolean): boolean {
  if (draft) return canEditViews(p);
  if (v.status !== 'published' || !v.source) return canEditViews(p) && !!v.draft_source;
  if (!(p.scopes.has('admin') || p.scopes.has('read'))) return false;
  return v.audience === 'everyone' || isAdmin(p) || canEditViews(p);
}

export function viewParts(v: ViewRow, draft: boolean): { source: string | null; queries: Queries } {
  const useDraft = draft || v.status !== 'published' || !v.source;
  return { source: useDraft ? v.draft_source : v.source, queries: parseQueries(useDraft ? v.draft_queries : v.queries) };
}

export function openView(p: Principal, v: ViewRow, draft: boolean) {
  if (!canOpen(p, v, draft)) throw (v.status === 'published' || draft ? forbidden('you cannot open this view') : notFound(`no view "${v.slug}"`));
  const { source, queries } = viewParts(v, draft);
  if (!source) throw notFound('this view has no code yet');
  return {
    id: v.id,
    name: v.name,
    slug: v.slug,
    icon: v.icon,
    description: v.description,
    status: v.status,
    audience: v.audience,
    allow_snippets: v.allow_snippets !== 'false',
    draft: draft || v.status !== 'published',
    module: compileSource(source),
    queries: Object.fromEntries(Object.entries(queries).map(([k, q]) => [k, { params: q.params }])),
    can_edit: canEditViews(p),
    // for admins: whether the draft differs from what people see
    unpublished_changes: canEditViews(p) ? hasUnpublishedChanges(v) : undefined
  };
}

// Where the HTML a view previews (<HtmlPreview html>) may load images, styles
// and fonts from: the CRM's public files and the allowed view script domains,
// as for the view itself. The CRM page puts them in the preview's own policy
// (web/src/view-runtime/preview-policy.ts).
export async function previewSources(): Promise<string[]> {
  return [...ownOrigins().map((o) => `${o}/files/`), ...cspSources(await viewScriptDomains())];
}

// Record changes from a view are asked about once per view, for everyone
// (0062): whether someone has allowed them, and recording that they did.
export async function writesAllowed(viewId: string): Promise<boolean> {
  const { rows } = await pool.query('select 1 from ui.view_write_approvals where view_id = $1', [viewId]);
  return rows.length > 0;
}

export async function allowWrites(p: Principal, slug: string, draft: boolean): Promise<{ writes_allowed: true }> {
  const v = await loadView(pool, slug);
  if (!canOpen(p, v, draft)) throw forbidden('you cannot open this view');
  await pool.query('insert into ui.view_write_approvals (view_id, approved_by) values ($1, $2) on conflict (view_id) do nothing', [v.id, p.actor]);
  return { writes_allowed: true };
}

// ---- per-user settings (0090) ----------------------------------------------------

export const SETTING_KEY_RE = /^[A-Za-z0-9_.:-]{1,100}$/;
const SETTING_MAX_BYTES = 32768;
const SETTINGS_PER_VIEW = 200;

async function settingsView(p: Principal, slug: string, draft: boolean): Promise<{ viewId: string; userId: string }> {
  if (!p.userId) throw badRequest('view settings are kept per user: sign in as a user (API keys have none)');
  const v = await loadView(pool, slug);
  if (!canOpen(p, v, draft)) throw forbidden('you cannot open this view');
  return { viewId: v.id, userId: p.userId };
}

// Everything the signed-in user saved in this view, as { key: value }.
export async function getViewSettings(p: Principal, slug: string, draft: boolean): Promise<Record<string, unknown>> {
  const { viewId, userId } = await settingsView(p, slug, draft);
  const { rows } = await pool.query('select key, value from ui.view_user_settings where view_id = $1 and user_id = $2 order by key', [viewId, userId]);
  return Object.fromEntries(rows.map((r) => [r.key, r.value]));
}

// Saves one setting for the signed-in user; null or undefined removes it.
export async function setViewSetting(p: Principal, slug: string, key: string, value: unknown, draft: boolean): Promise<{ key: string; saved: boolean }> {
  if (!SETTING_KEY_RE.test(key)) throw badRequest('a setting key is 1 to 100 letters, digits, _ . : or -');
  const { viewId, userId } = await settingsView(p, slug, draft);
  if (value === null || value === undefined) {
    await pool.query('delete from ui.view_user_settings where view_id = $1 and user_id = $2 and key = $3', [viewId, userId, key]);
    return { key, saved: false };
  }
  const json = JSON.stringify(value);
  if (json === undefined) throw badRequest('a setting must be JSON (text, number, true/false, a list or an object)');
  if (Buffer.byteLength(json) > SETTING_MAX_BYTES) throw badRequest(`a setting is at most ${SETTING_MAX_BYTES / 1024} KB`);
  const { rows } = await pool.query(
    `insert into ui.view_user_settings (view_id, user_id, key, value)
     select $1, $2, $3, $4::jsonb
     where (select count(*) from ui.view_user_settings where view_id = $1 and user_id = $2 and key <> $3) < $5
     on conflict (view_id, user_id, key) do update set value = excluded.value, updated_at = now()
     returning key`,
    [viewId, userId, key, json, SETTINGS_PER_VIEW]
  );
  if (!rows[0]) throw badRequest(`a view keeps at most ${SETTINGS_PER_VIEW} settings per user: remove some (set them to null) first`);
  return { key, saved: true };
}

// fresh: without a kept result (cache_minutes), to see how long it really takes.
export async function runViewQuery(p: Principal, slug: string, name: string, params: Record<string, unknown>, draft: boolean, signal?: AbortSignal, fresh = false): Promise<QueryResult> {
  const v = await loadView(pool, slug);
  if (!canOpen(p, v, draft)) throw forbidden('you cannot open this view');
  const spec = viewParts(v, draft).queries[name];
  if (!spec) throw notFound(`view "${v.slug}" has no query "${name}"`);
  return runQuery(p, name, fresh ? { ...spec, cache_minutes: undefined } : spec, params ?? {}, ROW_CAP, signal);
}

// SQL that is not saved anywhere, for building views. Run with the row cap of a
// saved query: a lower one can make a query look faster than it is on the page.
export async function tryQuery(p: Principal, input: { sql: string; params?: unknown; values?: Record<string, unknown> }): Promise<QueryResult> {
  requireViewEdit(p);
  const spec = parseQueries({ try: { sql: input.sql, params: input.params ?? {} } }).try;
  return runQuery(p, 'try', spec, input.values ?? {});
}

// Checks a draft: the code compiles and every query passes the analysis.
export async function checkDraft(source: string | null, queries: Queries): Promise<void> {
  if (source !== null) {
    compileSource(source);
    checkInputs(source);
  }
  for (const [name, spec] of Object.entries(queries)) await analyzeQuery(name, spec);
}

const asText = (q: Queries) => JSON.stringify(q, null, 2);

// One find-and-replace in the draft source: old_str must appear exactly once.
export interface SourceEdit {
  old_str: string;
  new_str: string;
}

export function applyEdits(source: string, edits: SourceEdit[]): string {
  if (!Array.isArray(edits) || edits.length === 0) throw badRequest('edits must be a list of {"old_str", "new_str"}');
  let out = source;
  edits.forEach((e, i) => {
    const which = edits.length > 1 ? `edit ${i + 1}` : 'the edit';
    if (!e || typeof e.old_str !== 'string' || typeof e.new_str !== 'string') throw badRequest(`${which} needs old_str and new_str (strings)`);
    if (e.old_str === '') throw badRequest(`${which}: old_str is empty`);
    const at = out.indexOf(e.old_str);
    if (at < 0) throw badRequest(`${which}: old_str was not found in the draft source (earlier edits in this call are applied first). Copy it exactly from get_view, including spaces.`, { edit: i });
    if (out.indexOf(e.old_str, at + 1) >= 0) throw badRequest(`${which}: old_str appears more than once in the draft source; include more of the surrounding code so it matches one place.`, { edit: i });
    out = out.slice(0, at) + e.new_str + out.slice(at + e.old_str.length);
  });
  return out;
}

export interface DraftInput {
  // the whole source, or edits to the current draft source (not both)
  source?: string;
  edits?: SourceEdit[];
  // every query (replaces them all), or set_queries (adds or replaces the
  // named ones) and remove_queries (names), keeping the rest
  queries?: unknown;
  set_queries?: unknown;
  remove_queries?: string[];
}

export async function saveDraft(p: Principal, idOrSlug: string, input: DraftInput): Promise<ViewRow> {
  requireViewEdit(p);
  const v = await loadView(pool, idOrSlug);
  if (input.source !== undefined && input.edits !== undefined) throw badRequest('send either source or edits, not both');
  if (input.queries !== undefined && (input.set_queries !== undefined || input.remove_queries !== undefined)) {
    throw badRequest('send either queries (all of them) or set_queries / remove_queries, not both');
  }
  let source = v.draft_source;
  if (input.source !== undefined) source = input.source;
  else if (input.edits !== undefined) {
    if (!v.draft_source) throw badRequest('the draft has no code yet; send the whole source');
    source = applyEdits(v.draft_source, input.edits);
  }
  let queries: Queries;
  if (input.queries !== undefined) queries = parseQueries(input.queries);
  else {
    queries = parseQueries(v.draft_queries);
    for (const name of input.remove_queries ?? []) {
      if (!queries[name]) throw badRequest(`the draft has no query "${name}" to remove`);
      delete queries[name];
    }
    if (input.set_queries !== undefined) queries = parseQueries({ ...queries, ...parseQueries(input.set_queries) });
  }
  await checkDraft(source, queries);
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) =>
    c.query('update crm.pc_0055 set draft_source = $2, draft_queries = $3 where pc_0055_id = $1', [v.id, source, asText(queries)])
  );
  return loadView(pool, v.id);
}

export async function publishView(p: Principal, idOrSlug: string): Promise<ViewRow> {
  requireViewEdit(p);
  const v = await loadView(pool, idOrSlug);
  if (!v.draft_source) throw badRequest('the draft has no code to publish');
  const queries = parseQueries(v.draft_queries);
  await checkDraft(v.draft_source, queries);
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) =>
    c.query(
      `update crm.pc_0055 set source = draft_source, queries = draft_queries, status = '{published}', published_at = now()
       where pc_0055_id = $1`,
      [v.id]
    )
  );
  return loadView(pool, v.id);
}

// Throws the draft away: the draft becomes the published code and queries again.
export async function revertDraft(p: Principal, idOrSlug: string): Promise<ViewRow> {
  requireViewEdit(p);
  const v = await loadView(pool, idOrSlug);
  if (v.status !== 'published' || !v.source) throw badRequest('this view has never been published, so there is nothing to go back to');
  await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, (c) =>
    c.query('update crm.pc_0055 set draft_source = source, draft_queries = queries where pc_0055_id = $1', [v.id])
  );
  return loadView(pool, v.id);
}

export async function createView(
  p: Principal,
  input: { name?: string; slug?: string; icon?: string; description?: string; audience?: string; source?: string; queries?: unknown }
): Promise<ViewRow> {
  requireViewEdit(p);
  if (typeof input.name !== 'string' || input.name.trim() === '') throw badRequest('a view needs a name');
  const queries = parseQueries(input.queries ?? {});
  await checkDraft(input.source ?? null, queries);
  const obj = (await getRegistry()).byKey.get('views')!;
  const id = await withTx({ principal: p, source: p.oauth ? 'mcp' : 'api' }, async (c) => {
    const props: Record<string, unknown> = { name: input.name!.trim(), description: input.description ?? null };
    if (input.slug) props.slug = input.slug;
    if (input.icon) props.icon = input.icon;
    if (input.audience) props.audience = input.audience;
    const newId = await createRecord(c, obj, p, props);
    await c.query('update crm.pc_0055 set draft_source = $2, draft_queries = $3 where pc_0055_id = $1', [newId, input.source ?? null, asText(queries)]);
    return newId;
  });
  return loadView(pool, id);
}

const hasUnpublishedChanges = (v: ViewRow) => v.status !== 'published' || v.draft_source !== v.source || v.draft_queries !== v.queries;

// Links to a view in the CRM (UI_URL, the address people sign in at); just
// the path when UI_URL is not set.
const uiBase = (process.env.UI_URL ?? '').replace(/\/$/, '');
export const viewUrl = (slug: string, draft = false) => `${uiBase}/view/${draft ? '?draft=1' : ''}#${slug}`;

// What a view record looks like to the MCP and the views API.
export function viewOut(v: ViewRow, withCode = true) {
  return {
    id: v.id,
    name: v.name,
    slug: v.slug,
    icon: v.icon,
    url_path: `/view/#${v.slug}`,
    url: viewUrl(v.slug),
    draft_url: viewUrl(v.slug, true),
    description: v.description,
    status: v.status,
    audience: v.audience,
    allow_snippets: v.allow_snippets !== 'false',
    unpublished_changes: hasUnpublishedChanges(v),
    published_at: v.published_at,
    updated_at: v.updated_at,
    ...(withCode ? { draft_source: v.draft_source, draft_queries: parseQueries(v.draft_queries), source: v.source, queries: parseQueries(v.queries) } : {})
  };
}

// A short answer after a save (the MCP sends the code only when asked).
export function viewSummary(v: ViewRow) {
  const queries = parseQueries(v.draft_queries);
  return {
    id: v.id,
    name: v.name,
    slug: v.slug,
    status: v.status,
    url: viewUrl(v.slug),
    draft_url: viewUrl(v.slug, true),
    unpublished_changes: hasUnpublishedChanges(v),
    saved_at: v.updated_at,
    draft_source_length: v.draft_source?.length ?? 0,
    draft_queries: Object.fromEntries(Object.entries(queries).map(([k, q]) => [k, { params: q.params }]))
  };
}

// Where the draft stands against the published version, in words, with the
// number of draft saves since publishing (from the record's history), so a
// publish made elsewhere (the draft bar, the Code card) is noticed.
export async function publishState(v: ViewRow): Promise<{ published_at: Date | null; saves_since_publish: number | null; publish_state: string }> {
  if (v.status !== 'published' || !v.published_at) {
    return { published_at: null, saves_since_publish: null, publish_state: 'Never published: only admins can open the draft.' };
  }
  const { rows } = await pool.query(
    `select count(distinct changed_at)::int as n from meta.record_history
     where object_type_id = 'pc_0055' and record_id = $1 and property in ('draft_source', 'draft_queries') and changed_at > $2`,
    [v.id, v.published_at]
  );
  const n = rows[0].n as number;
  const at = v.published_at.toISOString().replace(/\.\d+Z$/, 'Z');
  const state = !hasUnpublishedChanges(v)
    ? `Published ${at}; the draft is the same as the published version.`
    : `Published ${at}; the published version is ${n || 'some'} draft save${n === 1 ? '' : 's'} behind (publish_view only when the user asks).`;
  return { published_at: v.published_at, saves_since_publish: n, publish_state: state };
}

// Part of a source with line numbers: lines start to end (1-based), or the
// lines matching search (any case) with context lines around each.
export function sourceExcerpt(source: string, opts: { lines?: [number, number]; search?: string; context?: number }) {
  const all = source.split('\n');
  const width = String(all.length).length;
  const fmt = (i: number) => `${String(i + 1).padStart(width)}| ${all[i]}`;
  if (opts.search !== undefined) {
    const needle = opts.search.toLowerCase();
    if (!needle) throw badRequest('search is empty');
    const context = Math.min(Math.max(opts.context ?? 3, 0), 20);
    const hits = all.flatMap((l, i) => (l.toLowerCase().includes(needle) ? [i] : []));
    const shown = hits.slice(0, 30);
    const ranges: [number, number][] = [];
    for (const h of shown) {
      const lo = Math.max(0, h - context);
      const hi = Math.min(all.length - 1, h + context);
      const last = ranges[ranges.length - 1];
      if (last && lo <= last[1] + 1) last[1] = Math.max(last[1], hi);
      else ranges.push([lo, hi]);
    }
    return {
      total_lines: all.length,
      matches: hits.length,
      ...(hits.length > shown.length ? { note: `showing the first ${shown.length} matches` } : {}),
      excerpt: ranges.map(([lo, hi]) => Array.from({ length: hi - lo + 1 }, (_, k) => fmt(lo + k)).join('\n')).join('\n--\n')
    };
  }
  const [start, end] = opts.lines ?? [1, all.length];
  if (!Number.isInteger(start) || !Number.isInteger(end) || start < 1 || end < start) throw badRequest('lines must be [start, end] with 1 <= start <= end');
  const hi = Math.min(end, all.length);
  return {
    total_lines: all.length,
    lines: [start, hi],
    excerpt: start > all.length ? '' : Array.from({ length: hi - start + 1 }, (_, k) => fmt(start - 1 + k)).join('\n')
  };
}

// ---- runtime errors (migration 0035) ----------------------------------------------

export const ERROR_KINDS = ['crash', 'error', 'console', 'query', 'start', 'integration'] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];
const MAX_ERRORS_PER_POST = 20;
const KEEP_ERRORS = 200;

// What the page hosting a view reports when it runs: crashes, uncaught
// errors, console.error, failed queries. The same message again from the same
// person within a day counts up instead of adding a row (never into someone
// else's report: listViewErrors shows people their own); each view keeps its
// newest 200.
export async function logViewErrors(
  p: Principal, slug: string, draft: boolean, input: unknown
): Promise<{ logged: number }> {
  const v = await loadView(pool, slug);
  if (!canOpen(p, v, draft)) throw forbidden('you cannot open this view');
  if (!Array.isArray(input)) throw badRequest('errors must be a list');
  const items = input.slice(0, MAX_ERRORS_PER_POST).flatMap((e) => {
    if (!e || typeof e !== 'object') return [];
    const { kind, message, detail, width } = e as Record<string, unknown>;
    if (typeof kind !== 'string' || !(ERROR_KINDS as readonly string[]).includes(kind) || typeof message !== 'string' || !message.trim()) return [];
    return [{
      kind,
      message: message.trim().slice(0, 2000),
      detail: typeof detail === 'string' && detail.trim() ? detail.slice(0, 4000) : null,
      width: typeof width === 'number' && Number.isFinite(width) ? Math.round(Math.min(Math.max(width, 0), 100_000)) : null
    }];
  });
  const isDraft = draft || v.status !== 'published';
  for (const e of items) {
    const { rowCount } = await pool.query(
      `update ui.view_errors set count = count + 1, last_seen_at = now(), detail = coalesce($5, detail), width = coalesce($6, width), user_id = $7
       where id = (select id from ui.view_errors where view_id = $1 and draft = $2 and kind = $3 and message = $4
                   and user_id is not distinct from $7
                   and last_seen_at > now() - interval '1 day' order by last_seen_at desc limit 1)`,
      [v.id, isDraft, e.kind, e.message, e.detail, e.width, p.userId]
    );
    if (!rowCount) {
      await pool.query(
        'insert into ui.view_errors (view_id, draft, kind, message, detail, width, user_id) values ($1, $2, $3, $4, $5, $6, $7)',
        [v.id, isDraft, e.kind, e.message, e.detail, e.width, p.userId]
      );
    }
  }
  if (items.length) {
    await pool.query(
      `delete from ui.view_errors where view_id = $1 and id not in (select id from ui.view_errors where view_id = $1 order by last_seen_at desc limit ${KEEP_ERRORS})`,
      [v.id]
    );
  }
  return { logged: items.length };
}

// Errors for one view, newest first. By default only those seen since the
// draft was last saved (draft) or since it was published (published).
// The text of a report is written by the view's code, which can put the
// viewer's records in it, so only the person it came from and callers who read
// every record (Super Admins) get it. Others who edit views learn that it
// happened, to whom, how often and at what width.
export async function listViewErrors(
  p: Principal, slug: string, opts: { published?: boolean; since?: string; all?: boolean; limit?: number } = {}
) {
  requireViewEdit(p);
  const v = await loadView(pool, slug);
  const draft = !opts.published;
  let since: Date | null = null;
  if (opts.since) {
    since = new Date(opts.since);
    if (Number.isNaN(since.getTime())) throw badRequest('since must be a date and time, like 2026-11-02T10:00:00Z');
  } else if (!opts.all) {
    since = draft ? v.updated_at : v.published_at;
  }
  const limit = Math.min(Math.max(opts.limit ?? 20, 1), 100);
  const { rows } = await pool.query(
    `select e.kind, e.message, e.detail, e.width, e.count, e.first_seen_at, e.last_seen_at, u.name as seen_by, e.user_id
     from ui.view_errors e left join crm.pc_0000 u on u.pc_0000_id = e.user_id
     where e.view_id = $1 and e.draft = $2 and ($3::timestamptz is null or e.last_seen_at >= $3)
     order by e.last_seen_at desc limit $4`,
    [v.id, draft, since, limit]
  );
  const errors = rows.map(({ user_id, ...e }) =>
    isAdmin(p) || (p.userId !== null && user_id === p.userId) ? e : { ...e, message: null, detail: null, text_hidden: true });
  const hidden = errors.some((e) => 'text_hidden' in e);
  return {
    view: v.slug,
    version: draft ? 'draft' : 'published',
    since,
    errors,
    note: rows.length
      ? hidden
        ? `text_hidden: reported while someone else had the view open, so its text may hold records only they can see. Open ${viewUrl(v.slug, draft)} yourself and repeat what they did to get your own report, or ask a Super Admin to read theirs.`
        : undefined
      : `No errors reported${since ? ' since then' : ''}. Errors are reported only when someone opens the view in a browser: ask the user to open ${viewUrl(v.slug, draft)} (and to try what you changed), then check again.`
  };
}

// ---- write hook --------------------------------------------------------------------

function slugify(name: string): string {
  const s = name.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60).replace(/-+$/, '');
  return s.length >= 3 ? s : `view-${s || 'page'}`.slice(0, 60);
}

// Views always have a page address: picked, or made from the name. The icon
// must be a Lucide icon name (lucide.dev/icons), or empty for the default.
onWrite('views', async (client, properties, existing) => {
  const out = { ...properties };
  // the code and status are saved only through the views API, which checks
  // them first; say so instead of a bare "read-only"
  const code = ['draft_source', 'draft_queries', 'source', 'queries', 'status', 'published_at'].filter((k) => k in out);
  if (code.length) {
    throw badRequest(
      `${code.join(', ')} cannot be changed through records. Save code and queries with save_view_draft (MCP) or PUT /v1/views/{slug}/draft, then publish with publish_view or POST /v1/views/{slug}/publish.`,
      { property: code[0] }
    );
  }
  if (typeof out.icon === 'string') {
    const icon = out.icon.trim().toLowerCase();
    if (icon && !ICON_NAMES.has(icon)) {
      const close = findIcons(icon.replace(/-?\d+$/, ''), 8);
      throw badRequest(`"${icon}" is not a Lucide icon name${close.length ? ` (close: ${close.join(', ')})` : ''}`, { property: 'icon' });
    }
    out.icon = icon || null;
  }
  if (out.slug !== undefined || !existing) {
    let slug = typeof out.slug === 'string' ? out.slug.trim().toLowerCase() : '';
    if (!slug && existing) throw badRequest('A view needs a page address.', { property: 'slug' });
    if (!slug) {
      const base = slugify(typeof out.name === 'string' ? out.name : 'view');
      slug = base;
      for (let n = 2; ; n++) {
        const { rows } = await client.query('select 1 from crm.pc_0055 where lower(slug) = $1', [slug]);
        if (!rows.length) break;
        slug = `${base.slice(0, 56)}-${n}`;
      }
    }
    if (!SLUG_RE.test(slug)) {
      throw badRequest('The page address can have lowercase letters, digits and dashes (3 to 60, not starting or ending with a dash).', { property: 'slug' });
    }
    out.slug = slug;
  }
  return out;
});
