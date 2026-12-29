import { createHash, randomBytes } from 'node:crypto';
import type { FastifyRequest } from 'fastify';
import { pool, prepareOnce, quoteIdent, type Db } from './db.js';
import { ApiError, forbidden } from './errors.js';
import { cachedObject, getRegistry, type ObjectDef, type PropertyDef } from './registry.js';
import { compileFilterGroups, type FilterGroup } from './search.js';
import { securitySettings, sessionLimits, type SessionLimits } from './strict-mode.js';
import { shouldLogFailure } from './rate-limit.js';
import { logEvent } from './audit.js';
import { AUTOMATION_HEADER, principalForToken } from './automations/tokens.js';
import { canAssignRoles, hasPermission, hasRecentSignIn, isSuperAdmin, REAUTH_HOURS } from './access-rules.js';

export { canAssignRoles, hasPermission, hasRecentSignIn, isSuperAdmin, REAUTH_HOURS };

export type Scope = 'read' | 'write' | 'schema' | 'admin';

// read, edit and delete reach the records the user owns (or their team's,
// see Permissions.ownScope); the *All flags reach every record (migration 0123)
export interface ObjectPermission {
  read: boolean;
  create: boolean;
  edit: boolean;
  delete: boolean;
  readAll: boolean;
  editAll: boolean;
  deleteAll: boolean;
}

// What a role may do besides objects (auth.roles.permissions). Super Admins
// can do all of it.
export const ROLE_PERMISSIONS = ['api_keys', 'integrations', 'users', 'roles', 'import', 'export', 'properties', 'security_log', 'owner_rotations', 'views', 'dropdown_dates'] as const;
export type RolePermission = (typeof ROLE_PERMISSIONS)[number];

// A role's sharing rule (migration 0012): records of `anchor` matching
// filterGroups, plus records of other objects associated with them.
export interface SharingRule {
  id: number;
  name: string;
  anchor: ObjectDef;
  filterGroups: FilterGroup[];
  access: 'read' | 'edit';
  associations: { object_type_id: string; label_id: string | null; access: 'read' | 'edit' }[];
}

export interface Permissions {
  objects: Map<string, ObjectPermission>;
  propertyAccess: Map<string, 'hidden' | 'read_only'>;
  // what "records they own" means: owned by them, or by them or a teammate
  ownScope: 'own' | 'team';
  teamUserIds: string[];
  granted: Set<RolePermission>;
  sharingRules: SharingRule[];
  // the knowledge base (knowledge.ts): the most any of their roles gives
  knowledgeAccess: KnowledgeAccess;
  // the automation user (automations/access.ts): its "own" records also
  // include those it created, whoever owns them (a task it made for a rep)
  ownCreated?: boolean;
}

export type KnowledgeAccess = 'none' | 'read' | 'edit';
const KNOWLEDGE_RANK: Record<KnowledgeAccess, number> = { none: 0, read: 1, edit: 2 };
export const strongestKnowledgeAccess = (levels: string[]): KnowledgeAccess =>
  levels.filter((l): l is KnowledgeAccess => l in KNOWLEDGE_RANK)
    .reduce<KnowledgeAccess>((best, l) => (KNOWLEDGE_RANK[l] > KNOWLEDGE_RANK[best] ? l : best), 'none');

export interface Principal {
  // null for a browser session (signed in with Google)
  keyId: number | null;
  name: string;
  scopes: Set<Scope>;
  userId: string | null;
  actor: string;
  // null means unrestricted (service key, or a user with an admin role)
  permissions: Permissions | null;
  // set for a browser session: when its user signed in, and the Super Admin
  // behind it while they are signed in as this user ("Sign in as")
  session?: { id: string; signedInAt: Date; impersonatedBy?: string };
  // set for an OAuth access token: the app and the user's grant to it
  oauth?: { clientId: string; clientName: string; grantId: number; expiresAt: Date };
  // set where the route knows better than the credential (the MCP server);
  // otherwise channelOf in db.ts works it out
  channel?: 'crm_ui' | 'api' | 'mcp';
  // set while an automation runs (automations/runtime.ts): its changes are
  // marked with the automation and run in meta.record_history (migration 0179)
  automation?: { id: string; runId: string; name: string };
  // told each object permission that was needed and there: how a run knows
  // which of its scopes it used, also for associated records
  onPermission?: (obj: ObjectDef, action: 'read' | 'create' | 'edit' | 'delete') => void;
}

declare module 'fastify' {
  interface FastifyRequest {
    principal?: Principal;
  }
}

export function hashKey(key: string): Buffer {
  return createHash('sha256').update(key).digest();
}

export function generateKey(): { key: string; prefix: string } {
  const prefix = randomBytes(4).toString('hex');
  return { key: `pcrm_${prefix}_${randomBytes(32).toString('base64url')}`, prefix };
}

// Browser origins allowed to call the API (the compose file sets it to
// PCRM_URL, the UI's own address), e.g.:
// CORS_ORIGINS=https://crm.profitpad.com,http://localhost:5173
export const browserOrigins = (process.env.CORS_ORIGINS ?? '').split(',').map((s) => s.trim()).filter(Boolean);

// Over https the session cookie carries the __Host- prefix, so browsers only
// accept it from the API host itself (Secure, Path=/, no Domain): a sibling
// *.profitpad.com site cannot set or overwrite it. Plain http (local dev)
// cannot use the prefix.
export const SESSION_COOKIE = 'pcrm_session';
const HOST_SESSION_COOKIE = `__Host-${SESSION_COOKIE}`;

export function setCookie(req: FastifyRequest, name: string, value: string, path: string, maxAge: number): string {
  const secure = req.protocol === 'https' ? '; Secure' : '';
  return `${name}=${encodeURIComponent(value)}; Path=${path}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure}`;
}

export function sessionCookie(req: FastifyRequest, token: string, maxAge: number): string {
  return setCookie(req, req.protocol === 'https' ? HOST_SESSION_COOKIE : SESSION_COOKIE, token, '/', maxAge);
}

export function readSessionToken(req: FastifyRequest): string | null {
  return readCookie(req, req.protocol === 'https' ? HOST_SESSION_COOKIE : SESSION_COOKIE);
}

// Sessions end after a stretch without requests (idle) or a fixed time after
// sign-in (max), whichever comes first; admins get shorter limits. Admin
// changes (roles, API keys, sharing rules, sessions of others) also need a
// sign-in within REAUTH_HOURS, see requireRecentSignIn.
export const SESSION_POLICY = {
  user: { idleHours: 7 * 24, maxHours: 30 * 24 },
  admin: { idleHours: 24, maxHours: 7 * 24 }
} as const;
const HOUR = 3600_000;

// When a session stops working, given when it signed in and was last used.
// limits: what Super Admins set in Settings > Security (migration 0178); a set
// value replaces the policy's for everyone, admins included.
export function sessionEndsAt(isAdmin: boolean, createdAt: Date, lastSeenAt: Date | null, expiresAt: Date,
  limits: SessionLimits = { idleMinutes: null, maxHours: null }): Date {
  const policy = isAdmin ? SESSION_POLICY.admin : SESSION_POLICY.user;
  const idleMs = limits.idleMinutes !== null ? limits.idleMinutes * 60_000 : policy.idleHours * HOUR;
  const maxMs = (limits.maxHours ?? policy.maxHours) * HOUR;
  return new Date(Math.min(
    expiresAt.getTime(),
    createdAt.getTime() + maxMs,
    (lastSeenAt ?? createdAt).getTime() + idleMs
  ));
}

// A user may sign in and act only while their record is active (not archived,
// merged or deleted) and their Status is not "deactivated". `u` is crm.pc_0000.
// meta.has_active_admin() (migration 0011) repeats this rule in SQL.
// (the automation user, migration 0179, never signs in, has no keys and is never mentioned)
export const USER_CAN_SIGN_IN = (u: string) => `${u}.record_status = 'active' and not coalesce(${u}.status, '{}') @> '{deactivated}' and not coalesce(${u}.user_type, '{}') @> '{automation}'`;

export function readCookie(req: FastifyRequest, name: string): string | null {
  for (const part of (req.headers.cookie ?? '').split(';')) {
    const i = part.indexOf('=');
    if (i > 0 && part.slice(0, i).trim() === name) return decodeURIComponent(part.slice(i + 1).trim());
  }
  return null;
}

// The API's own URL, the OAuth resource for tokens meant for /v1 (the MCP
// server at /mcp is a separate resource, see oauth.ts).
export const publicApiUrl = (process.env.PUBLIC_API_URL ?? '').replace(/\/$/, '');
export const apiBaseUrl = (req: FastifyRequest) => publicApiUrl || `${req.protocol}://${req.headers.host}`;

const OAUTH_ACCESS_TOKEN = /^Bearer\s+(pcrm_at_[A-Za-z0-9_-]{43})$/;

const API_KEY_SQL = `select k.id, k.name, k.key_prefix, k.scopes, k.user_id, k.last_used_at from auth.api_keys k
     where k.key_hash = $1 and k.revoked_at is null and (k.expires_at is null or k.expires_at > now())
       and (k.user_id is null or exists (select 1 from crm.pc_0000 u where u.pc_0000_id = k.user_id and ${USER_CAN_SIGN_IN('u')}))`;
const SESSION_SQL = `select s.id, s.user_id, s.acting_as_user_id, s.created_at, s.last_seen_at, s.expires_at from auth.sessions s join crm.pc_0000 u on u.pc_0000_id = s.user_id
     where s.token_hash = $1 and s.revoked_at is null and s.expires_at > now() and ${USER_CAN_SIGN_IN('u')}`;
prepareOnce('api_key', API_KEY_SQL);
prepareOnce('session', SESSION_SQL);

// Callers send an API key or an OAuth access token (Authorization: Bearer) or,
// from the UI, the HttpOnly session cookie set after Google sign-in.
export async function authenticate(req: FastifyRequest): Promise<Principal> {
  // a running automation calling the API in this process (automations/tokens.ts)
  const automationToken = req.headers[AUTOMATION_HEADER];
  if (typeof automationToken === 'string') {
    const p = principalForToken(automationToken);
    if (!p) throw new ApiError(401, 'this automation run has ended', 'unauthorized');
    return p;
  }
  const header = req.headers.authorization;
  if (!header) {
    const session = readSessionToken(req);
    if (session) return authenticateSession(req, session);
  }
  const oauth = OAUTH_ACCESS_TOKEN.exec(header ?? '');
  if (oauth) {
    const p = await authenticateOAuthToken(oauth[1], apiBaseUrl(req), req.ip);
    if (!p) throw new ApiError(401, 'invalid, revoked or expired access token, or one issued for another resource', 'unauthorized');
    return p;
  }
  const match = /^Bearer\s+(pcrm_[0-9a-f]{8}_[A-Za-z0-9_-]{43})$/.exec(header ?? '');
  if (!match) throw new ApiError(401, 'missing or malformed API key (Authorization: Bearer pcrm_...)', 'unauthorized');
  const { rows } = await pool.query(API_KEY_SQL, [hashKey(match[1])]);
  if (rows.length === 0) {
    // logged at most once a minute per address (rate-limit.ts)
    if (shouldLogFailure(req.ip)) await logEvent(req, 'api_key.failed', { actor: 'public', details: { key_prefix: match[1].slice(0, 13) } }).catch(() => undefined);
    throw new ApiError(401, 'invalid, revoked or expired API key, or its user is deactivated', 'unauthorized');
  }
  const row = rows[0];
  // at most one write a minute per key; the key itself is checked every time
  if (!row.last_used_at || Date.now() - row.last_used_at.getTime() > 60_000) {
    await pool.query('update auth.api_keys set last_used_at = now(), last_used_ip = $2 where id = $1', [row.id, req.ip || null]);
  }
  const scopes = new Set<Scope>(row.scopes);
  const permissions = row.user_id ? await loadPermissions(pool, row.user_id) : null;
  // a key never does more than its user: the admin scope of a user who no
  // longer has an admin role is dropped, and their roles apply
  if (permissions !== null) scopes.delete('admin');
  return {
    keyId: row.id,
    name: row.name,
    scopes,
    userId: row.user_id,
    actor: row.user_id ? `user:${row.user_id}` : `api:${row.key_prefix}`,
    permissions
  };
}

// QUERY is left out like GET: it only reads, and a browser on another site
// cannot send it without a CORS preflight, which only the CRM's origins pass.
const UNSAFE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

// Cookies ride along on requests from any profitpad.com subdomain, so writes
// signed in with one must come from the UI itself (CSRF).
// (the API's own pages, such as the OAuth consent form, post from publicApiUrl)
export function requireCrmOrigin(req: FastifyRequest): void {
  const origin = req.headers.origin;
  if (!origin || !(browserOrigins.includes(origin) || origin === `${req.protocol}://${req.headers.host}` || (publicApiUrl && origin === publicApiUrl))) {
    throw forbidden('requests signed in with a session cookie must come from the CRM web app');
  }
}

// A session acts as its user: users with an admin role get the admin scope,
// everyone else read and write, limited by their roles.
async function authenticateSession(req: FastifyRequest, token: string): Promise<Principal> {
  if (UNSAFE_METHODS.has(req.method)) requireCrmOrigin(req);
  const { rows } = await pool.query(SESSION_SQL, [hashKey(token)]);
  if (rows.length === 0) throw new ApiError(401, 'session expired, signed out, or user deactivated', 'unauthorized');
  const s = rows[0];
  const signedInUser: string = s.user_id;
  const ownPermissions = await loadPermissions(pool, signedInUser);
  // the session's limits are those of the person who signed in
  const limits = await sessionLimits();
  if (sessionEndsAt(ownPermissions === null, s.created_at, s.last_seen_at, s.expires_at, limits).getTime() <= Date.now()) {
    // idle too long or past its maximum: end it for good, so the history shows it
    await pool.query('update auth.sessions set expires_at = least(expires_at, now()) where id = $1', [s.id]);
    throw new ApiError(401, 'session expired, sign in again', 'unauthorized');
  }
  // at most one write a minute per session
  if (!s.last_seen_at || Date.now() - s.last_seen_at.getTime() > 60_000) {
    await pool.query('update auth.sessions set last_seen_at = now() where id = $1', [s.id]);
  }
  let userId = signedInUser;
  let permissions = ownPermissions;
  let impersonatedBy: string | undefined;
  if (s.acting_as_user_id) {
    // "Sign in as": holds only while the signer is a Super Admin and the user
    // can sign in and is not one; otherwise it ends and the request is refused
    // (rather than quietly going ahead as the Super Admin)
    const target: string = s.acting_as_user_id;
    const { rows: ok } = await pool.query(`select 1 from crm.pc_0000 u where u.pc_0000_id = $1 and ${USER_CAN_SIGN_IN('u')}`, [target]);
    const targetPermissions = ok.length ? await loadPermissions(pool, target) : null;
    if (ownPermissions !== null || targetPermissions === null) {
      await pool.query('update auth.sessions set acting_as_user_id = null, acting_since = null where id = $1', [s.id]);
      throw new ApiError(409, '"Sign in as" ended: you are no longer a Super Admin, or that user was deactivated or became a Super Admin. Reload the page.', 'sign_in_as_ended');
    }
    userId = target;
    permissions = targetPermissions;
    impersonatedBy = signedInUser;
  }
  return {
    keyId: null,
    name: 'session',
    scopes: new Set<Scope>(permissions === null ? ['admin'] : ['read', 'write']),
    userId,
    actor: `user:${userId}`,
    permissions,
    session: { id: String(s.id), signedInAt: s.created_at, ...(impersonatedBy ? { impersonatedBy } : {}) }
  };
}

// The signed-in user of a browser session, or null (for pages such as the
// OAuth consent screen that offer a sign-in instead of failing).
export async function sessionPrincipal(req: FastifyRequest): Promise<Principal | null> {
  const token = readSessionToken(req);
  if (!token) return null;
  try {
    return await authenticateSession(req, token);
  } catch (err) {
    if (err instanceof ApiError && err.status === 401) return null;
    throw err;
  }
}

// An OAuth access token (oauth.ts issues them) acts as its user, limited to
// the scopes the user granted and never beyond the user's roles. It is
// accepted only by the resource it was issued for (RFC 8707 audience).
export async function authenticateOAuthToken(token: string, resource: string, ip: string | undefined): Promise<Principal | null> {
  // connected AI apps turned off in Settings > Security: their tokens stop working
  if (!(await securitySettings()).mcpEnabled) return null;
  const { rows } = await pool.query(
    `select t.id, t.scopes, t.expires_at, t.last_used_at, g.id as grant_id, g.user_id, c.client_id, c.name as client_name
     from auth.oauth_tokens t
     join auth.oauth_grants g on g.id = t.grant_id
     join auth.oauth_clients c on c.id = g.client_id
     join crm.pc_0000 u on u.pc_0000_id = g.user_id
     where t.token_hash = $1 and t.kind = 'access' and t.resource = $2 and t.revoked_at is null and t.expires_at > now()
       and g.revoked_at is null and c.blocked_at is null and ${USER_CAN_SIGN_IN('u')}`,
    [hashKey(token), resource]
  );
  if (rows.length === 0) return null;
  const t = rows[0];
  // at most one write a minute per token
  if (!t.last_used_at || Date.now() - t.last_used_at.getTime() > 60_000) {
    await pool.query(
      `with t as (update auth.oauth_tokens set last_used_at = now(), last_used_ip = $2 where id = $1 returning grant_id)
       update auth.oauth_grants g set last_used_at = now() from t where g.id = t.grant_id`,
      [t.id, ip || null]
    );
  }
  const permissions = await loadPermissions(pool, t.user_id);
  return {
    keyId: null,
    name: `oauth:${t.client_name}`,
    // read and write, plus schema while the user is an admin: apps never get
    // the admin scope
    scopes: new Set<Scope>((t.scopes as string[]).filter((s): s is Scope => s === 'read' || s === 'write' || (s === 'schema' && permissions === null))),
    userId: t.user_id,
    actor: `user:${t.user_id}`,
    permissions,
    oauth: { clientId: t.client_id, clientName: t.client_name, grantId: Number(t.grant_id), expiresAt: t.expires_at }
  };
}

// Admin changes from a browser need a recent sign-in, so a stolen or
// forgotten session cannot hand out access. API keys are exempt (not
// interactive; creating and rotating them is itself such a change).
export function requireRecentSignIn(p: Principal): void {
  if (hasRecentSignIn(p)) return;
  throw new ApiError(403, `sign in again to do this: admin changes need a sign-in within the last ${REAUTH_HOURS} hours`, 'reauth_required');
}

// Whether a user (not a key) has an admin role, for session limits shown in
// sign-in history.
export async function userIsAdmin(userId: string, db: Db = pool): Promise<boolean> {
  return (await loadPermissions(db, userId)) === null;
}

// Changing how someone signs in, or whether they can: their sign-in email,
// status and user type, archiving, restoring and merging them. A first sign-in
// is matched on the email, so whoever changes it could become that user.
export async function requireUserSignInChange(db: Db, p: Principal, ...userIds: string[]): Promise<void> {
  requirePermission(p, 'users');
  requireRecentSignIn(p);
  if (!isSuperAdmin(p)) {
    for (const id of userIds) {
      if (await userIsAdmin(id, db)) throw forbidden('only Super Admins can change sign-in settings for a Super Admin');
    }
  }
}

// Taking people out of a team, or merging it away, takes its roles from them.
// (Adding them is checked in the database, migration 0227.)
export async function requireTeamChange(db: Db, p: Principal, ...teamIds: string[]): Promise<void> {
  if (!canAssignRoles(p)) throw forbidden('changing who is in a team needs the Roles or Users permission');
  requireRecentSignIn(p);
  if (isSuperAdmin(p)) return;
  const { rows } = await db.query(
    'select 1 from auth.role_assignments a join auth.roles r on r.id = a.role_id where a.team_id = any ($1) and r.is_admin limit 1', [teamIds]);
  if (rows.length) throw forbidden('only Super Admins can change who is in a Super Admin team');
}

// A user acting as themselves, for reads done on their behalf with no request
// (notification emails show only what the recipient may read).
export async function userPrincipal(userId: string): Promise<Principal> {
  return { keyId: null, name: `user ${userId}`, scopes: new Set(['read']), userId, actor: `user:${userId}`, permissions: await loadPermissions(pool, userId) };
}

// A user's roles come from direct assignment or from their teams. Across
// roles the most permissive setting wins.
const NO_OBJECT_ACCESS: ObjectPermission = { read: false, create: false, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false };
export const FULL_OBJECT_ACCESS: ObjectPermission = { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true };

// Everything a user's permissions are made of, in one query, so it is all read
// at the same moment. Nothing is kept between requests: a change to roles,
// teams or sharing rules counts from the next request on. rest is null for
// admins, whose roles are not looked at any further.
const PERMISSIONS_SQL = `with teams as materialized (
    select other_record_id as id from crm.associations_both
    where object_type_id = 'pc_0000' and record_id = $1 and other_object_type_id = 'pc_0006'
  ), mine as materialized (
    select r.id, r.is_admin, r.record_access, r.knowledge_access, r.permissions from auth.roles r
    where r.id in (select a.role_id from auth.role_assignments a where a.user_id = $1 or a.team_id in (select id from teams))
  )
  select
    (select coalesce(json_agg(json_build_object('id', m.id::text, 'is_admin', m.is_admin, 'record_access', m.record_access,
       'knowledge_access', m.knowledge_access, 'permissions', m.permissions)), '[]') from mine m) as roles,
    case when not exists (select 1 from mine where is_admin) then json_build_object(
      'objects', (select coalesce(json_agg(json_build_object('object_type_id', p.object_type_id, 'can_read', p.can_read, 'can_create', p.can_create,
         'can_edit', p.can_edit, 'can_delete', p.can_delete, 'can_read_all', p.can_read_all, 'can_edit_all', p.can_edit_all, 'can_delete_all', p.can_delete_all)), '[]')
         from auth.role_object_permissions p where p.role_id in (select id from mine)),
      'defaults', (select coalesce(json_agg(json_build_object('property_id', d.property_id, 'access', d.access)), '[]') from auth.property_access_defaults d),
      'properties', (select coalesce(json_agg(json_build_object('role_id', p.role_id::text, 'property_id', p.property_id, 'access', p.access)), '[]')
         from auth.role_property_permissions p where p.role_id in (select id from mine)),
      'team_users', case when exists (select 1 from mine where record_access = 'team') then (
         select coalesce(json_agg(distinct b.other_record_id), '[]') from crm.associations_both b
         where b.object_type_id = 'pc_0006' and b.record_id = any (array(select id from teams)) and b.other_object_type_id = 'pc_0000') end,
      'rules', (select coalesce(json_agg(json_build_object('id', r.id, 'name', r.name, 'object_type_id', r.object_type_id, 'filter_groups', r.filter_groups, 'access', r.access,
         'associations', (select coalesce(json_agg(json_build_object('object_type_id', x.object_type_id, 'label_id', x.label_id, 'access', x.access) order by x.id), '[]')
            from auth.role_sharing_rule_associations x where x.rule_id = r.id)) order by r.id), '[]')
         from auth.role_sharing_rules r where r.role_id in (select id from mine))
    ) end as rest`;
prepareOnce('user_permissions', PERMISSIONS_SQL);

interface PermissionRows {
  roles: { id: string; is_admin: boolean; record_access: string; knowledge_access: string; permissions: string[] | null }[];
  rest: {
    objects: { object_type_id: string; can_read: boolean; can_create: boolean; can_edit: boolean; can_delete: boolean; can_read_all: boolean; can_edit_all: boolean; can_delete_all: boolean }[];
    defaults: { property_id: string; access: PropertyAccessLevel }[];
    properties: { role_id: string; property_id: string; access: PropertyAccessLevel }[];
    team_users: string[] | null;
    rules: { id: number; name: string; object_type_id: string; filter_groups: FilterGroup[]; access: SharingRule['access']; associations: SharingRule['associations'] }[];
  } | null;
}

export async function loadPermissions(db: Db, userId: string): Promise<Permissions | null> {
  const { rows } = await db.query<PermissionRows>(PERMISSIONS_SQL, [userId]);
  const { roles, rest } = rows[0]!;
  if (roles.some((r) => r.is_admin)) return null;
  if (!rest) throw new Error('permissions are missing');
  const roleIds = roles.map((r) => r.id);
  const ownScope: Permissions['ownScope'] = roles.some((r) => r.record_access === 'team') ? 'team' : 'own';
  const granted = new Set<RolePermission>(roles.flatMap((r) => (r.permissions ?? []) as RolePermission[]).filter((x) => ROLE_PERMISSIONS.includes(x)));

  const objects = new Map<string, ObjectPermission>();
  for (const p of rest.objects) {
    const cur = objects.get(p.object_type_id) ?? NO_OBJECT_ACCESS;
    objects.set(p.object_type_id, {
      read: cur.read || p.can_read,
      create: cur.create || p.can_create,
      edit: cur.edit || p.can_edit,
      delete: cur.delete || p.can_delete,
      readAll: cur.readAll || p.can_read_all,
      editAll: cur.editAll || p.can_edit_all,
      deleteAll: cur.deleteAll || p.can_delete_all
    });
  }

  // View records (pc_0055: code, queries, audience) follow the Views
  // permission, not object access (migration 0205): with it, all of them;
  // without it, none. Opening views goes by their audience (api/src/views.ts).
  objects.set('pc_0055', granted.has('views')
    ? { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true }
    : NO_OBJECT_ACCESS);

  const defaults = new Map<string, PropertyAccessLevel>(rest.defaults.map((d) => [d.property_id, d.access]));
  const overrides = new Map<string, Map<string, PropertyAccessLevel>>();
  for (const p of rest.properties) {
    if (!overrides.has(p.property_id)) overrides.set(p.property_id, new Map());
    overrides.get(p.property_id)!.set(p.role_id, p.access);
  }
  const propertyAccess = combinePropertyAccess(roleIds, defaults, overrides);
  const teamUserIds = [userId, ...(rest.team_users ?? [])];
  const sharingRules = await sharingRulesOf(rest.rules);
  const knowledgeAccess = strongestKnowledgeAccess(roles.map((r) => r.knowledge_access));
  return { objects, propertyAccess, ownScope, teamUserIds, granted, sharingRules, knowledgeAccess };
}

// Property access (migration 0142): for each role, its own row on the
// property, else the property's default (auth.property_access_defaults),
// else full; across roles the most permissive wins. Only restricted
// properties go in the map. A user with no role gets the defaults.
export type PropertyAccessLevel = 'full' | 'read_only' | 'hidden';
const ACCESS_RANK: Record<PropertyAccessLevel, number> = { hidden: 0, read_only: 1, full: 2 };

export function combinePropertyAccess(
  roleIds: string[], defaults: Map<string, PropertyAccessLevel>, overrides: Map<string, Map<string, PropertyAccessLevel>>
): Map<string, 'hidden' | 'read_only'> {
  const out = new Map<string, 'hidden' | 'read_only'>();
  const ids = new Set([...defaults.keys(), ...overrides.keys()]);
  for (const id of ids) {
    const def = defaults.get(id) ?? 'full';
    const perRole = overrides.get(id);
    const levels = roleIds.length ? roleIds.map((r) => perRole?.get(r) ?? def) : [def];
    const best = levels.reduce((a, b) => (ACCESS_RANK[b] > ACCESS_RANK[a] ? b : a), 'hidden' as PropertyAccessLevel);
    if (best !== 'full') out.set(id, best);
  }
  return out;
}

async function sharingRulesOf(rows: NonNullable<PermissionRows['rest']>['rules']): Promise<SharingRule[]> {
  if (rows.length === 0) return [];
  const registry = await getRegistry();
  const rules: SharingRule[] = [];
  for (const r of rows) {
    const anchor = registry.byKey.get(r.object_type_id);
    if (!anchor || anchor.record_status !== 'active') continue;
    rules.push({ id: Number(r.id), name: r.name, anchor, filterGroups: r.filter_groups, access: r.access, associations: r.associations });
  }
  return rules;
}

export function requireScope(p: Principal, scope: Scope): void {
  if (p.scopes.has('admin') || p.scopes.has(scope)) return;
  throw forbidden(`this API key needs the "${scope}" scope`);
}

export function requireObjectPermission(p: Principal, obj: ObjectDef, action: 'read' | 'create' | 'edit' | 'delete'): void {
  if (!p.permissions) return;
  const perm = p.permissions.objects.get(obj.object_type_id);
  if (!perm || !perm[action]) throw forbidden(`your role cannot ${action} ${obj.api_name}`);
  p.onPermission?.(obj, action);
}

const PERMISSION_LABELS: Record<RolePermission, string> = {
  api_keys: 'API keys', integrations: 'Integrations', users: 'Users', roles: 'Roles',
  import: 'Import', export: 'Export', properties: 'Properties', security_log: 'Security log', owner_rotations: 'Owner rotations', views: 'Views',
  dropdown_dates: 'Correct dropdown dates'
};

export function requirePermission(p: Principal, perm: RolePermission, opts: { write?: boolean } = {}): void {
  if (!hasPermission(p, perm, opts)) throw forbidden(`this needs the ${PERMISSION_LABELS[perm]} permission`);
}

// Changing properties, dropdown choices and option lists: Super Admins and
// keys with the schema scope (as before), or a role with the Properties
// permission.
export function requirePropertyChange(p: Principal): void {
  if (p.permissions === null) return requireScope(p, 'schema');
  requirePermission(p, 'properties');
}

// Every permission the caller has (for /v1/me)
export const grantedPermissions = (p: Principal): RolePermission[] => ROLE_PERMISSIONS.filter((x) => hasPermission(p, x, { write: false }));

// Why someone who may only edit records cannot change this dropdown's
// choices with these fields, or null when they can: the dropdown lets users
// add choices (allow_user_add), does not list users or share an option list,
// and only the label, the internal value (adding) and archiving change.
export function optionChangeByEditor(prop: Pick<PropertyDef, 'type' | 'options' | 'option_list'>, fields: string[]): string | null {
  if (prop.type !== 'dropdown') return 'not a dropdown';
  if (prop.options.allow_user_add !== true) return 'users may not add choices to this dropdown';
  if (prop.options.auto_append_users === true) return 'this dropdown lists users';
  if (prop.option_list) return 'this dropdown shares an option list';
  const extra = fields.filter((f) => !['api_value', 'label', 'record_status'].includes(f));
  return extra.length ? `only the label and archiving: not ${extra.join(', ')}` : null;
}

// The signing service handles disclosure of existing external signer links.
export function isSignerBearerKey(prop: Pick<PropertyDef, 'object_type_id' | 'api_name'>): boolean {
  return prop.object_type_id === 'pc_0068' && prop.api_name === 'public_key';
}

export function propertyAccess(p: Principal, prop: PropertyDef): 'full' | 'read_only' | 'hidden' {
  if (isSignerBearerKey(prop)) return 'hidden';
  if (!p.permissions) return 'full';
  return p.permissions.propertyAccess.get(prop.pc_0002_id) ?? 'full';
}

// What the caller is about to do with the records. A role's "all records"
// switch for the mode opens every record; otherwise the user's own (or team)
// records, and sharing rules widen "read" (read rules and edit rules) and
// "edit" (edit rules only); "delete" (archive, restore, merge) is limited to
// own/team records.
export type AccessMode = 'read' | 'edit' | 'delete';

// Extra WHERE clause for record-level access ("own" / "team", plus the
// role's sharing rules), using $n params appended to params. Users have no
// owner, so only the role's object permissions limit them.
export function recordFilter(p: Principal, obj: ObjectDef, params: unknown[], alias = 't', mode: AccessMode = 'read'): string {
  // PHI files (migration 0176) have their own rule on top of everything else
  if (obj.object_type_id === FILES_CODE && obj.byName.has('contains_phi')) {
    const base = ownRecordFilter(p, obj, params, alias, mode);
    const phi = phiFilesFilter(p, params, alias);
    return base === 'true' ? phi : `(${base}) and ${phi}`;
  }
  return ownRecordFilter(p, obj, params, alias, mode);
}

const FILES_CODE = 'pc_0050';
const CONTACTS_CODE = 'pc_0010';

// Who may see and open PHI files (contains_phi Yes, migration 0176):
//   - a user whose Super Admin role has phi_files 'any' ("Open any PHI file")
//   - a user whose role has phi_files 'contacts' ("Open PHI files") and Read
//     on contacts, who can read every contact the file is associated with
//   - its uploader, while it is associated with no contact
// Nothing else: not Super Admin by itself, not keys without a user.
export function phiFilesFilter(p: Principal, params: unknown[], alias = 't'): string {
  const flagged = `coalesce(${alias}.contains_phi, '{}') @> '{true}'`;
  if (!p.userId) return `not ${flagged}`;
  params.push(p.userId);
  const u = `$${params.length}`;
  const roleHas = (level: 'any' | 'contacts') =>
    `exists (select 1 from auth.role_assignments ra join auth.roles rr on rr.id = ra.role_id and rr.phi_files = '${level}'
      where ra.user_id = ${u} or ra.team_id in (select other_record_id from crm.associations_both
        where object_type_id = 'pc_0000' and record_id = ${u} and other_object_type_id = 'pc_0006'))`;
  const contacts = cachedObject('contacts');
  const canReadContacts = contacts && (!p.permissions || p.permissions.objects.get(CONTACTS_CODE)?.read);
  const linked = `select 1 from crm.associations_both phx join crm.${CONTACTS_CODE} phc on phc.${CONTACTS_CODE}_id = phx.other_record_id
      where phx.object_type_id = '${FILES_CODE}' and phx.record_id = ${alias}.${FILES_CODE}_id and phx.other_object_type_id = '${CONTACTS_CODE}'
        and phc.record_status in ('active', 'archived')`;
  params.push(`user:${p.userId}`);
  const me = `$${params.length}`;
  // the uploader, until it is associated with a contact (to associate it)
  const own = `(${alias}.created_by = ${me} and not exists (${linked}))`;
  let viaContacts = 'false';
  if (contacts && canReadContacts) {
    const readable = ownRecordFilter(p, contacts, params, 'phc', 'read');
    viaContacts = `(${roleHas('contacts')} and exists (${linked}) and not exists (${linked} and not (${readable})))`;
  }
  return `(not ${flagged} or ${roleHas('any')} or ${own} or ${viaContacts})`;
}

function ownRecordFilter(p: Principal, obj: ObjectDef, params: unknown[], alias = 't', mode: AccessMode = 'read'): string {
  if (!p.permissions || !p.userId) return 'true';
  if (obj.object_type_id === 'pc_0000') return 'true';
  const perm = p.permissions.objects.get(obj.object_type_id);
  if (perm && (mode === 'read' ? perm.readAll : mode === 'edit' ? perm.editAll : perm.deleteAll)) return 'true';
  const owner = obj.byName.get('owner');
  const ids = p.permissions.ownScope === 'own' ? [p.userId] : p.permissions.teamUserIds;
  let base: string;
  if (owner && owner.type === 'dropdown') {
    params.push(ids);
    base = `${alias}."owner" && $${params.length}::text[]`;
  } else {
    params.push(ids.map((id) => `user:${id}`));
    base = `${alias}.created_by = any ($${params.length}::text[])`;
  }
  if (p.permissions.ownCreated && owner && owner.type === 'dropdown') {
    params.push(`user:${p.userId}`);
    base = `(${base} or ${alias}.created_by = $${params.length})`;
  }
  if (mode === 'delete') return base;
  const shared = sharingClauses(p.permissions.sharingRules, obj, params, alias, mode);
  return shared.length === 0 ? base : `(${[base, ...shared].join(' or ')})`;
}

export const noneHidden = () => false;

export function sharingClauses(rules: SharingRule[], obj: ObjectDef, params: unknown[], alias: string, mode: AccessMode): string[] {
  const out: string[] = [];
  const allowed = (access: 'read' | 'edit') => mode === 'read' || access === 'edit';
  for (const rule of rules) {
    if (rule.anchor.object_type_id === obj.object_type_id && allowed(rule.access)) {
      const clause = compileRule(rule, params, alias);
      if (clause) out.push(clause);
    }
    for (const assoc of rule.associations) {
      if (assoc.object_type_id !== obj.object_type_id || !allowed(assoc.access)) continue;
      const s = `sr${rule.id}`;
      const sa = `sa${rule.id}`;
      const clause = compileRule(rule, params, s);
      if (!clause) continue;
      let label = '';
      if (assoc.label_id) {
        params.push(assoc.label_id);
        label = ` and ${sa}.label_id = $${params.length}`;
      }
      const a = rule.anchor;
      params.push(obj.object_type_id, a.object_type_id);
      const n = params.length;
      out.push(
        `exists (select 1 from crm.associations_both ${sa} join crm.${quoteIdent(a.object_type_id)} ${s} on ${s}.${quoteIdent(a.id_column)} = ${sa}.other_record_id
         where ${sa}.object_type_id = $${n - 1} and ${sa}.record_id = ${alias}.${quoteIdent(obj.id_column)}
           and ${sa}.other_object_type_id = $${n}${label} and ${s}.record_status = 'active' and ${clause})`
      );
    }
  }
  return out;
}

// A rule whose filter no longer compiles (say its property was archived)
// grants nothing; params is left untouched in that case.
function compileRule(rule: SharingRule, params: unknown[], alias: string): string | null {
  const local = params.slice();
  try {
    const clause = compileFilterGroups(rule.anchor, rule.filterGroups, local, noneHidden, alias);
    if (!clause) return null;
    params.push(...local.slice(params.length));
    return clause;
  } catch {
    return null;
  }
}
