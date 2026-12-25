import type { Principal, RolePermission } from './auth.js';

// Who may use the role permissions, worked out from the principal alone.
// db.ts needs these for the settings of every transaction, and nearly every
// module imports db.ts, so this file has no imports that run: auth.ts here
// would make a circle in which errors.ts is used before it is ready. Other
// modules import these from auth.ts.

export const REAUTH_HOURS = 4;

// A Super Admin: a user with an admin role (any credential but an OAuth app
// limited otherwise by its route), or a key with the admin scope.
export const isSuperAdmin = (p: Principal): boolean => p.scopes.has('admin') || (p.userId !== null && p.permissions === null);

// Permissions that hand out access or show who did what: never through a
// connected app (OAuth), as the admin scope never was. The others reach
// connected apps of Super Admins only (as before; their routes may also ask
// for the schema scope).
const NEVER_FOR_APPS = new Set<RolePermission>(['api_keys', 'users', 'roles', 'security_log']);
const ONLY_FOR_ADMIN_APPS = new Set<RolePermission>(['integrations', 'properties']);

// Super Admins have every role permission, but credentials still need the
// right scope: write for changes, read for looking (write: false), or admin.
export function hasPermission(p: Principal, perm: RolePermission, opts: { write?: boolean } = {}): boolean {
  if (p.oauth && NEVER_FOR_APPS.has(perm)) return false;
  if (!p.scopes.has('admin') && !p.scopes.has(opts.write === false ? 'read' : 'write')) return false;
  if (p.permissions === null) return isSuperAdmin(p);
  if (p.oauth && ONLY_FOR_ADMIN_APPS.has(perm)) return false;
  return p.permissions.granted.has(perm);
}

// Giving someone a role, or a place in a team (which carries the team's roles)
export const canAssignRoles = (p: Principal): boolean => hasPermission(p, 'roles') || hasPermission(p, 'users');

// Only browser sessions go stale: API keys are not interactive.
export function hasRecentSignIn(p: Principal): boolean {
  return !p.session || Date.now() - p.session.signedInAt.getTime() <= REAUTH_HOURS * 3600_000;
}
