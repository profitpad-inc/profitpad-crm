import { FULL_OBJECT_ACCESS, hasPermission, isSuperAdmin, propertyAccess, recordFilter, userPrincipal, type AccessMode, type ObjectPermission, type Permissions, type Principal } from '../auth.js';
import { activeProperties, getRegistry, type Registry } from '../registry.js';
import { forbidden } from '../errors.js';
import { parseScope, scopeText, sendsAsOthers, type Scope } from './model.js';
import { automationUserId } from './user.js';

// Who a run acts as, and who may change what (docs/automations.md,
// Permissions):
// - a run started by a trigger acts as the automation user, which has no
//   power of its own: only the objects and capabilities its scopes name. An
//   object scope covers every record of that object.
// - a run started by a person (a view, Run now, the MCP) acts as that person,
//   limited object by object to what the scopes allow.
// - publishing needs access that covers every scope: "all records" for each
//   object scope (where applicable), coverage of its properties, and the
//   matching permission for each capability.

export interface RunIdentity {
  principal: Principal;
  // automation (the automation user) or the person's user id
  actsAs: 'automation' | string;
  scopes: Scope[];
  canSendAsOtherUsers: boolean;
}

const NONE: ObjectPermission = { read: false, create: false, edit: false, delete: false, readAll: false, editAll: false, deleteAll: false };

// What the scopes allow, object by object. Any object scope also reaches the
// records the automation user created itself (read, as "own" records).
export function scopeObjects(reg: Registry, scopes: Scope[]): Map<string, ObjectPermission> {
  const out = new Map<string, ObjectPermission>();
  for (const s of scopes) {
    if (s.kind !== 'object') continue;
    const obj = reg.byKey.get(s.object);
    if (!obj) continue;
    const cur = { ...(out.get(obj.object_type_id) ?? NONE) };
    cur.read = true;
    if (s.action === 'read') cur.readAll = true;
    if (s.action === 'create') cur.create = true;
    if (s.action === 'update') {
      cur.edit = true;
      cur.editAll = true;
    }
    if (s.action === 'delete') {
      cur.delete = true;
      cur.deleteAll = true;
    }
    out.set(obj.object_type_id, cur);
  }
  return out;
}

const and = (a: ObjectPermission, b: ObjectPermission): ObjectPermission => ({
  read: a.read && b.read,
  create: a.create && b.create,
  edit: a.edit && b.edit,
  delete: a.delete && b.delete,
  readAll: a.readAll && b.readAll,
  editAll: a.editAll && b.editAll,
  deleteAll: a.deleteAll && b.deleteAll
});

function basePermissions(objects: Map<string, ObjectPermission>, userId: string): Permissions {
  return {
    objects,
    propertyAccess: new Map(),
    ownScope: 'own',
    teamUserIds: [userId],
    granted: new Set(),
    sharingRules: [],
    knowledgeAccess: 'none'
  };
}

export async function automationIdentity(automationName: string, rawScopes: string[]): Promise<RunIdentity> {
  const reg = await getRegistry();
  const scopes = rawScopes.map(parseScope);
  const userId = await automationUserId();
  return {
    actsAs: 'automation',
    scopes,
    // The declared scopes were approved at publish time or for this test.
    canSendAsOtherUsers: true,
    principal: {
      keyId: null,
      name: `Automation: ${automationName}`,
      scopes: new Set(['read', 'write']),
      userId,
      actor: `user:${userId}`,
      permissions: { ...basePermissions(scopeObjects(reg, scopes), userId), ownCreated: true },
      channel: 'api'
    }
  };
}

// A person, limited by the automation's scopes. Their sharing rules and hidden
// properties still apply; role permissions (Integrations and the like) do not
// carry over.
export async function personIdentity(person: Principal, rawScopes: string[]): Promise<RunIdentity> {
  if (!person.userId) throw forbidden('only a signed-in person can run an automation as themselves');
  const reg = await getRegistry();
  const scopes = rawScopes.map(parseScope);
  const allowed = scopeObjects(reg, scopes);
  const own = person.permissions;
  const objects = new Map<string, ObjectPermission>();
  for (const [code, perm] of allowed) objects.set(code, and(perm, own ? own.objects.get(code) ?? NONE : FULL_OBJECT_ACCESS));
  const permissions: Permissions = own
    ? { ...own, objects, granted: new Set() }
    : basePermissions(objects, person.userId);
  return {
    actsAs: person.userId,
    scopes,
    // Only matters for drafts: a Super Admin approved the published version.
    // Read from the person before their principal is narrowed.
    canSendAsOtherUsers: isSuperAdmin(person),
    principal: {
      keyId: null,
      name: person.name,
      scopes: new Set(['read', 'write']),
      userId: person.userId,
      actor: `user:${person.userId}`,
      permissions,
      channel: 'api'
    }
  };
}

export async function personById(userId: string): Promise<Principal> {
  const p = await userPrincipal(userId);
  return { ...p, scopes: new Set(['read', 'write']) };
}

// ---- who may do what with automations ---------------------------------------------------

async function automationsObject(reg?: Registry) {
  return (reg ?? (await getRegistry())).byKey.get('automations')!;
}

// View: the list, code, settings, flowchart and the summary history.
export async function canViewAutomations(p: Principal): Promise<boolean> {
  if (!p.permissions) return true;
  const obj = await automationsObject();
  return p.permissions.objects.get(obj.object_type_id)?.read === true;
}

export async function requireViewAutomations(p: Principal): Promise<void> {
  if (!(await canViewAutomations(p))) throw forbidden('your role cannot view automations');
}

// Edit: drafts, tests, settings. OAuth apps (the MCP) need the write scope,
// and an admin's apps the schema scope is not required: the role decides.
export async function requireEditAutomations(p: Principal, action: 'create' | 'edit' | 'delete' = 'edit'): Promise<void> {
  if (!p.scopes.has('write') && !p.scopes.has('admin')) throw forbidden('changing automations needs the write scope');
  if (!p.permissions) return;
  const obj = await automationsObject();
  const perm = p.permissions.objects.get(obj.object_type_id);
  if (!perm?.[action]) throw forbidden(`your role cannot ${action} automations`);
}

// Apply after the object permission check. Keep the same Own/All and sharing
// rules as the ordinary automation record API.
export async function automationRecordFilter(p: Principal, params: unknown[], alias: string, mode: AccessMode = 'read'): Promise<string> {
  if (!p.permissions) return 'true';
  return recordFilter(p, await automationsObject(), params, alias, mode);
}

// What a scope needs from whoever publishes it, or null when they have it.
export async function missingCoverage(p: Principal, scopes: Scope[], seen = new Set<string>()): Promise<string[]> {
  const reg = await getRegistry();
  const missing: string[] = [];
  const admin = isSuperAdmin(p);
  for (const s of scopes) {
    const text = scopeText(s);
    switch (s.kind) {
      case 'object': {
        if (!p.permissions) break;
        const obj = reg.byKey.get(s.object);
        const perm = obj && p.permissions.objects.get(obj.object_type_id);
        const has = s.action === 'read' ? perm?.readAll : s.action === 'create' ? perm?.create : s.action === 'update' ? perm?.editAll : perm?.deleteAll;
        if (!obj || !has) {
          missing.push(`${text} (needs "${s.action === 'create' ? 'create' : `${s.action === 'update' ? 'edit' : s.action} all records`}" on ${s.object})`);
          break;
        }
        // Every object scope grants some read access, including to records the
        // automation user creates. Create and update also grant field writes,
        // and the automation identity has no role-based property restrictions.
        const writes = s.action === 'create' || s.action === 'update';
        const restricted = activeProperties(obj).some((prop) => {
          const access = propertyAccess(p, prop);
          return access === 'hidden' || (writes && access === 'read_only');
        });
        if (restricted) missing.push(`${text} (needs access to read all properties${writes ? ' and write all editable properties' : ''} on ${s.object})`);
        break;
      }
      case 'connection':
      case 'webhook_source':
      case 'mailbox_read':
      case 'fetch':
        if (!hasPermission(p, 'integrations')) missing.push(`${text} (needs the Integrations permission)`);
        break;
      case 'mailbox_send':
        if (s.who !== 'self' && !admin) missing.push(`${text} (sending as other people needs a Super Admin)`);
        break;
      case 'automation': {
        if (seen.has(s.key)) break;
        seen.add(s.key);
        const { loadAutomation } = await import('./store.js');
        const target = await loadAutomation(s.key).catch(() => null);
        if (!target) {
          missing.push(`${text} (no automation "${s.key}")`);
          break;
        }
        const inner = await missingCoverage(p, (target.published_config?.scopes ?? []).map(parseScope), seen);
        if (inner.length) missing.push(`${text} (its own scopes: ${inner.join('; ')})`);
        break;
      }
      case 'notify_users':
      case 'ai':
        break;
    }
  }
  return missing;
}

export async function requireCoverage(p: Principal, scopes: Scope[], doing: string): Promise<void> {
  const missing = await missingCoverage(p, scopes);
  if (sendsAsOthers(scopes) && !isSuperAdmin(p) && !missing.some((m) => m.includes('Super Admin'))) {
    missing.push('mailbox:send (sending as other people needs a Super Admin)');
  }
  if (missing.length) throw forbidden(`you cannot ${doing}: your access does not cover ${missing.join('; ')}. Ask someone whose access covers these scopes to do it.`);
}
