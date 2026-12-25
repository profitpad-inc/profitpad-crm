import { pool } from './db.js';
import { propertyAccess, USER_CAN_SIGN_IN, userPrincipal } from './auth.js';
import { getRegistry } from './registry.js';

// The reporting login (reporting_reader, a database login for reporting
// tools) reads as one CRM user, picked by a Super Admin in Settings >
// Security (migration 0181). This keeps auth.reporting_scope in step with
// that user's roles, teams and sharing rules: when the user is picked and
// every minute after. With nobody picked, or the user deactivated, the
// reporting login reads no records.

export interface ReportingScope {
  user_id: string | null;
  user_name: string | null;
  access: 'all' | 'restricted' | 'none';
  refreshed_at: string | null;
  updated_by: string | null;
  updated_at: string | null;
}

const NONE = { access: 'none', owner_ids: [], rule_ids: [], readable_objects: [], all_objects: [], hidden: [], phi_any: false };

// What the user may read, in the shape of auth.reporting_scope.
async function scopeFor(userId: string | null): Promise<typeof NONE> {
  if (!userId) return NONE;
  const { rows } = await pool.query(`select 1 from crm.pc_0000 u where u.pc_0000_id = $1 and ${USER_CAN_SIGN_IN('u')}`, [userId]);
  if (!rows.length) return NONE;
  const p = await userPrincipal(userId);
  const { rows: phi } = await pool.query(
    `select exists (select 1 from auth.role_assignments ra join auth.roles r on r.id = ra.role_id and r.phi_files = 'any'
       where ra.user_id = $1 or ra.team_id in (select other_record_id from crm.associations_both
         where object_type_id = 'pc_0000' and record_id = $1 and other_object_type_id = 'pc_0006')) as any`,
    [userId]
  );
  const phiAny = Boolean(phi[0]?.any);
  const perms = p.permissions;
  if (!perms) return { ...NONE, access: 'all', phi_any: phiAny };
  const reg = await getRegistry();
  const readable: string[] = [];
  const hidden: string[] = [];
  for (const obj of reg.objects) {
    if (!perms.objects.get(obj.object_type_id)?.read) continue;
    readable.push(obj.object_type_id);
    for (const prop of obj.properties) {
      if (propertyAccess(p, prop) === 'hidden') hidden.push(`${obj.object_type_id}:${prop.api_name}`);
    }
  }
  return {
    access: 'restricted',
    owner_ids: perms.ownScope === 'own' ? [userId] : perms.teamUserIds,
    rule_ids: perms.sharingRules.map((r) => r.id),
    readable_objects: readable,
    all_objects: [...perms.objects].filter(([, o]) => o.readAll).map(([code]) => code),
    hidden,
    phi_any: phiAny
  } as unknown as typeof NONE;
}

// Recomputes the scope for the user already picked.
export async function refreshReportingScope(): Promise<void> {
  const { rows } = await pool.query('select user_id from auth.reporting_scope where id = 1');
  const s = await scopeFor(rows[0]?.user_id ?? null);
  await pool.query(
    `update auth.reporting_scope set access = $1, owner_ids = $2, rule_ids = $3, readable_objects = $4,
       all_objects = $5, hidden = $6, phi_any = $7, refreshed_at = now()
     where id = 1 and (access, owner_ids, rule_ids, readable_objects, all_objects, hidden, phi_any)
       is distinct from ($1, $2::text[], $3::bigint[], $4::text[], $5::text[], $6::text[], $7)`,
    [s.access, s.owner_ids, s.rule_ids, s.readable_objects, s.all_objects, s.hidden, s.phi_any]
  );
}

// Picks the user (null: nobody) and applies their access at once.
export async function setReportingUser(userId: string | null, actor: string): Promise<void> {
  await pool.query('update auth.reporting_scope set user_id = $1, updated_by = $2, updated_at = now() where id = 1', [userId, actor]);
  await refreshReportingScope();
}

export async function reportingScope(): Promise<ReportingScope> {
  const { rows } = await pool.query(
    `select s.user_id, u.name as user_name, s.access, s.refreshed_at, s.updated_by, s.updated_at
     from auth.reporting_scope s left join crm.pc_0000 u on u.pc_0000_id = s.user_id where s.id = 1`
  );
  const r = rows[0];
  return r
    ? { user_id: r.user_id, user_name: r.user_name, access: r.access, refreshed_at: r.refreshed_at, updated_by: r.updated_by, updated_at: r.updated_at }
    : { user_id: null, user_name: null, access: 'none', refreshed_at: null, updated_by: null, updated_at: null };
}

export function startReportingScopeRefresh(log: { error: (o: unknown, m: string) => void }): () => void {
  const run = () => refreshReportingScope().catch((err) => log.error(err, 'could not refresh the reporting login scope'));
  void run();
  const timer = setInterval(run, 60_000);
  return () => clearInterval(timer);
}
