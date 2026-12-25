import { readFileSync } from 'node:fs';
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
export const pool = new pg.Pool({ ...config, max: Number(process.env.PGPOOL_MAX ?? 20) });

// A connection of its own, outside the pool, for LISTEN (the webhook worker).
export const newClient = () => new pg.Client(config);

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
    const result = await fn(client);
    await client.query('commit');
    return result;
  } catch (err) {
    await client.query('rollback').catch(() => undefined);
    throw err;
  } finally {
    client.release();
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
