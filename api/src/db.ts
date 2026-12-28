import { AsyncLocalStorage } from 'node:async_hooks';
import { readFileSync } from 'node:fs';
import { totalmem } from 'node:os';
import pg from 'pg';
import { canAssignRoles, hasRecentSignIn, isSuperAdmin } from './access-rules.js';
import type { Principal } from './auth.js';

// numeric -> string (converted at the edge), date -> 'YYYY-MM-DD' string
pg.types.setTypeParser(1700, (v) => v);
pg.types.setTypeParser(1082, (v) => v);

// Connects as pc_api_login (db/bootstrap/001_api_login.sql: a login whose
// only role is pc_api; installs set PGUSER and PGPASSWORD) and drops into
// pc_api, so every query runs with the API's limited privileges. Local
// development may set PGUSER=pc_migrator (password from ~/.pgpass); the API
// then warns at startup, and refuses to start in Strict mode
// (checkDbLogin, strict-mode.ts).
const config: pg.ClientConfig = {
  host: process.env.PGHOST ?? 'localhost',
  port: Number(process.env.PGPORT ?? 5432),
  user: process.env.PGUSER ?? 'pc_api_login',
  database: process.env.PGDATABASE ?? 'profitpad_crm_db',
  options: "-c role=pc_api -c statement_timeout=30000 -c timezone=UTC",
  ssl: dbSsl()
};

// Encryption to a database on another host (inside one install the API and
// Postgres share a private Docker network and do not need it):
//   PCRM_DB_SSL=require      encrypted, server certificate not checked
//   PCRM_DB_SSL=verify-full  encrypted, certificate checked against the
//                            system CAs, or PCRM_DB_SSL_CA (a PEM file path)
//   unset or off             plain, as before
export function dbSsl(env: NodeJS.ProcessEnv = process.env): pg.ClientConfig['ssl'] {
  const mode = (env.PCRM_DB_SSL ?? '').trim().toLowerCase();
  if (!mode || mode === 'off' || mode === 'disable') return undefined;
  if (mode === 'require') return { rejectUnauthorized: false };
  if (mode === 'verify-full') {
    const caPath = env.PCRM_DB_SSL_CA?.trim();
    return caPath ? { rejectUnauthorized: true, ca: readFileSync(caPath, 'utf8') } : { rejectUnauthorized: true };
  }
  throw new Error(`PCRM_DB_SSL must be off, require or verify-full, not "${mode}"`);
}
// How long a connection nobody uses stays open. A new one is slow at first (it
// plans everything again: a contact saved in 65 ms instead of 30), but one that
// has been used keeps about 28 MB, so 20 of them are too much to hold for long
// on a server with less than 4 GB. PGPOOL_IDLE_MS sets another time. An hour
// after it was opened a connection is replaced, so what it keeps cannot pile up.
export const poolIdleMs = (memoryBytes: number, setting?: string): number =>
  Number(setting) > 0 ? Number(setting) : memoryBytes < 3.5 * 1024 ** 3 ? 30_000 : 120_000;
// The few queries that run on (nearly) every request, whose text never changes:
// each connection plans them once instead of every time (prepareOnce). Only
// for lookups by a key that name every column they return: after a change to a
// table Postgres plans them again by itself, and refuses only when a returned
// column's type changed.
const prepared = new Map<string, string>();
export function prepareOnce(name: string, sql: string): void {
  prepared.set(sql, `pcrm_${name}`);
}
// Socket errors of the connections to the database. A crashed Postgres gives a
// bare "read ECONNRESET", the same as Google or an email provider would, so the
// connection it came from says whose it is.
const fromDatabase = new WeakSet<object>();
class Client extends pg.Client {
  constructor(options?: string | pg.ClientConfig) {
    super(options);
    // Postgres says goodbye (it shuts down, or an admin ended the connection)
    // a moment before the connection closes. From then on this one is no use:
    // without this the pool could still hand it to the next request.
    const self = this as unknown as { connection: { on(e: 'errorMessage', f: (m: { severity?: string }) => void): void; on(e: 'error', f: (err: Error & { code?: string }) => void): void }; _queryable: boolean };
    self.connection.on('errorMessage', (m) => { if (m.severity === 'FATAL' || m.severity === 'PANIC') self._queryable = false; });
    self.connection.on('error', (err) => { if (err.code && SOCKET_CODES.has(err.code)) fromDatabase.add(err); });
  }
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  query(...args: any[]): any {
    const name = typeof args[0] === 'string' ? prepared.get(args[0]) : undefined;
    if (name) args[0] = { name, text: args[0] };
    return (super.query as (...a: unknown[]) => unknown)(...args);
  }
}

// ---- lost connections ---------------------------------------------------------
// When Postgres restarts (an update of the server, say) every connection ends.
// Whoever uses one gets an error for that request alone; Node ends the whole API
// for an 'error' event nobody listens to, so every client has a listener, idle
// or in use. The pool drops the lost ones and opens new ones.
function surviveLostConnections(p: pg.Pool): void {
  p.on('error', (err) => noteLost(err));
  p.on('connect', (client) => { client.on('error', (err) => noteLost(err)); });
}

const LOST_CODES = new Set(['57P01', '57P02', '57P03', '57P05', '08000', '08001', '08003', '08004', '08006', '08P01']);
const LOST_MESSAGE = /^(Connection terminated|Client has encountered a connection error|Client was closed and is not queryable)/;
const SOCKET_CODES = new Set(['ECONNREFUSED', 'ECONNRESET', 'EPIPE', 'ETIMEDOUT', 'EHOSTUNREACH', 'ENETUNREACH', 'ENOTFOUND', 'EAI_AGAIN']);
// Whether this error is a lost (or refused) database connection, and not
// something wrong with the query, or with another server the CRM talks to.
export function databaseLost(err: unknown): boolean {
  const e = err as { code?: string; message?: string; port?: number; hostname?: string; syscall?: string; errors?: unknown[] } | null | undefined;
  if (!e || typeof e !== 'object') return false;
  if (fromDatabase.has(e)) return true;
  if (e.code && LOST_CODES.has(e.code)) return true;
  if (typeof e.message === 'string' && LOST_MESSAGE.test(e.message)) return true;
  if (Array.isArray(e.errors) && e.errors.length) return e.errors.every(databaseLost);
  if (!e.code || !SOCKET_CODES.has(e.code)) return false;
  return e.port === config.port || e.hostname === config.host;
}

// One line when it starts and one every half minute while it lasts, however
// many requests and background jobs run into it.
type Log = { error: (o: unknown, m: string) => void };
const QUIET_MS = 30_000;
let lostLog: Log = { error: (o, m) => console.error(`${m}: ${(o as { err?: string }).err}`) };
let lostTimer: NodeJS.Timeout | null = null;
let lostMore = 0;
export function noteLost(err: unknown): void {
  if (lostTimer) return void lostMore++;
  lostLog.error({ err: (err as Error)?.message || (err as { code?: string })?.code }, 'lost the connection to the database; the CRM goes on when it answers again');
  const again = () => {
    lostTimer = lostMore ? setTimeout(again, QUIET_MS) : null;
    lostTimer?.unref();
    if (lostMore) lostLog.error({ err: `${lostMore} more in ${QUIET_MS / 1000} seconds` }, 'the connection to the database was lost');
    lostMore = 0;
  };
  lostTimer = setTimeout(again, QUIET_MS);
  lostTimer.unref();
}
// The log for the background jobs: they try again every few seconds, so while
// the database is away their errors go into noteLost's lines.
export function calmLog<T extends Log>(log: T): T {
  lostLog = log;
  const error = (o: unknown, m: string) => (databaseLost(o) || databaseLost((o as { err?: unknown })?.err) ? noteLost(o) : log.error(o, m));
  return Object.assign(Object.create(log) as T, { error });
}

const poolConfig: pg.PoolConfig = {
  ...config,
  Client,
  idleTimeoutMillis: poolIdleMs(totalmem(), process.env.PGPOOL_IDLE_MS),
  maxLifetimeSeconds: 3600,
  // Nobody waits longer than this for a free connection: requests that hold
  // one and wait for each other then fail (503, errors.ts) and the CRM goes on
  // by itself. Far above what slow but healthy work needs: a statement ends
  // after 30 seconds, and reports wait in a queue of their own (views.ts).
  connectionTimeoutMillis: Number(process.env.PGPOOL_WAIT_MS) || 120_000
};
export const pool = new pg.Pool({ ...poolConfig, max: Number(process.env.PGPOOL_MAX) || 20 });

// What a transaction (withTx) asks the pool on the side, such as the schema
// version in getRegistry, goes to a few connections of its own. From the same
// pool, as many transactions at once as it has connections would each hold one
// and wait for another, for ever, and every other request with them. A side
// query holds its connection for that one query only, so its turn always comes.
const SIDE_CONNECTIONS = 4;
const side = new pg.Pool({ ...poolConfig, max: SIDE_CONNECTIONS });
for (const p of [pool, side]) surviveLostConnections(p);
const holding = new AsyncLocalStorage<{ connection: boolean }>();
const poolQuery = pool.query.bind(pool) as (...args: unknown[]) => unknown;
const sideQuery = side.query.bind(side) as (...args: unknown[]) => unknown;
pool.query = ((...args: unknown[]) => (holding.getStore()?.connection ? sideQuery : poolQuery)(...args)) as typeof pool.query;
const poolEnd = pool.end.bind(pool) as () => Promise<void>;
pool.end = (async () => { await Promise.all([poolEnd(), side.end()]); }) as typeof pool.end;

// A connection of its own, outside the pool, for LISTEN (the webhook worker).
export const newClient = () => {
  const client = new Client(config);
  // also before and after the caller listens for errors itself
  client.on('error', () => undefined);
  return client;
};

export type Db = pg.PoolClient | pg.Pool;

// Either a fixed actor (jobs, public pages) or the caller's principal, whose
// actor, channel and API key then go into the history too.
export type TxContext = ({ actor: string; principal?: undefined } | { principal: Principal; actor?: undefined }) & { source?: string };

// How a principal's changes came in: the CRM itself (browser session), the
// MCP server, or the API (an API key, or an OAuth app calling /v1). Fixed
// principals (public pages, booking, payments) have none.
export function channelOf(p: Principal): 'crm_ui' | 'api' | 'mcp' | null {
  if (p.channel) return p.channel;
  if (p.session) return 'crm_ui';
  if (p.keyId !== null || p.oauth) return 'api';
  return null;
}

// Runs fn in a transaction with crm.actor / crm.source (and crm.channel /
// crm.api_key_id for a principal) set, so triggers record who made each
// change in meta.record_history.
export async function withTx<T>(ctx: TxContext, fn: (client: pg.PoolClient) => Promise<T>): Promise<T> {
  const client = await pool.connect();
  const held = { connection: true };
  let broken: Error | undefined;
  try {
    await client.query('begin');
    const p = ctx.principal;
    // crm.super_admin: the caller is a Super Admin (a user whose roles include
    // an admin role) or an admin-scope key, as isAdmin in routes/ui.ts; some
    // rules in the database only give way to them (migration 0084)
    const teamGrant = p && canAssignRoles(p) ? (hasRecentSignIn(p) ? 'on' : 'reauth') : '';
    // crm.team_membership_grant: the caller may put people in teams, which gives
    // them the team's roles ('reauth': only after signing in again); the
    // database checks it, merges included (migration 0227)
    // crm.automation_id / crm.automation_run_id: a running automation made the
    // change; meta.record_history keeps them (migration 0179)
    await client.query(
      `select set_config('crm.actor', $1, true), set_config('crm.source', $2, true), set_config('crm.channel', $3, true), set_config('crm.api_key_id', $4, true), set_config('crm.super_admin', $5, true),
              set_config('crm.automation_id', $6, true), set_config('crm.automation_run_id', $7, true), set_config('crm.team_membership_grant', $8, true)`,
      [p ? p.actor : ctx.actor, p?.automation ? 'automation' : ctx.source ?? 'api', (p && channelOf(p)) ?? '', p?.keyId != null ? String(p.keyId) : '',
        p && isSuperAdmin(p) ? 'on' : '',
        p?.automation?.id ?? '', p?.automation?.runId ?? '', teamGrant]
    );
    const result = await holding.run(held, () => fn(client));
    await client.query('commit');
    return result;
  } catch (err) {
    if (databaseLost(err)) broken = err as Error;
    // one that cannot roll back must not go to the next request
    await client.query('rollback').catch((e: Error) => { broken = e; });
    throw err;
  } finally {
    // what fn left running uses the pool again
    held.connection = false;
    client.release(broken);
  }
}

export function quoteIdent(name: string): string {
  return '"' + name.replace(/"/g, '""') + '"';
}

// What the API's own database login can do beyond pc_api. Installs connect as
// pc_api_login, which can do nothing more; pc_migrator (or a superuser) could
// leave pc_api with RESET ROLE and change the schema, so a bug that let a
// caller run SQL would reach everything.
export interface DbLoginState { login: string; problems: string[] }
let dbLogin: DbLoginState | null = null;
export async function checkDbLogin(db: Db = pool): Promise<DbLoginState> {
  const { rows } = await db.query(
    `select session_user::text as login, r.rolsuper as superuser,
            pg_has_role(session_user, 'pc_migrator', 'MEMBER') as migrator,
            pg_has_role(session_user, 'pc_owner', 'MEMBER') as owner
     from pg_roles r where r.rolname = session_user`
  );
  const r = rows[0] ?? {};
  const problems: string[] = [];
  if (r.superuser) problems.push('is a database superuser');
  else if (r.migrator) problems.push('can act as pc_migrator, which owns the CRM tables and changes the schema');
  else if (r.owner) problems.push('can act as pc_owner, which owns the database');
  dbLogin = { login: r.login ?? 'unknown', problems };
  return dbLogin;
}
export const dbLoginState = () => dbLogin;
