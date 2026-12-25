import type pg from 'pg';
import { isSuperAdmin, type Principal } from './auth.js';
import type { Db } from './db.js';
import { badRequest, forbidden } from './errors.js';
import { getObject, type ObjectDef } from './registry.js';
import { onWrite } from './records.js';
import { toDb } from './values.js';

// The defense package's trips (Travel Ops): only the approver named on a trip,
// or a Super Admin, approves or rejects it. A client's own object that happens
// to be called trips keeps its own rules.

const APPROVAL_FIELDS = ['status', 'approver', 'approved_date', 'approval_notes'] as const;

export async function isPackageTrips(db: Db, obj: ObjectDef): Promise<boolean> {
  if (obj.api_name !== 'trips') return false;
  const { rows } = await db.query(
    `select 1 from meta.package_items where package = 'defense' and kind = 'object' and object_type_id = $1 limit 1`, [obj.object_type_id]);
  return rows.length > 0;
}

export const isTripApprovalField = (name: string): boolean => (APPROVAL_FIELDS as readonly string[]).includes(name);

// single choice dropdowns are stored as lists
const plain = (v: unknown): unknown => (Array.isArray(v) ? v[0] : v) ?? null;

export function checkTripApproval(obj: ObjectDef, p: Principal, properties: Record<string, unknown>, existing: Record<string, unknown> | null): void {
  if (isSuperAdmin(p)) return;
  const before = (name: string) => plain(existing?.[name]);
  // compared as stored, so sending the value it already has is no change
  const after = (name: string) => {
    const prop = name in properties ? obj.byName.get(name) : undefined;
    return prop ? plain(toDb(prop, properties[name], existing?.[name]).value) : before(name);
  };
  const changed = (name: string) => after(name) !== before(name);
  const status = after('status');

  if (changed('approver')) {
    if (existing) throw forbidden('Only a Super Admin can change the approver on a saved trip.');
    if (!p.userId) throw forbidden('A user is needed to pick an approver: use an API key that belongs to one.');
    if (after('approver') === p.userId) throw forbidden('Choose someone else to approve this trip.');
  }
  const decision = changed('status') && (status === 'approved' || status === 'rejected');
  if ((decision || changed('approved_date') || changed('approval_notes')) && !(p.userId && p.userId === before('approver'))) {
    throw forbidden('Only the approver named on this trip, or a Super Admin, can approve or reject it or change its approval details.');
  }
  if (decision && before('status') !== 'pending_approval') throw badRequest('Only trips waiting for approval can be approved or rejected.');
  if (changed('status') && status === 'completed' && before('status') !== 'approved') throw badRequest('Only approved trips can be marked completed.');
}

onWrite('trips', async (client, properties, existing, _create, principal) => {
  const obj = await getObject('trips');
  if (await isPackageTrips(client, obj)) checkTripApproval(obj, principal, properties, existing);
  return properties;
});

// A merge fills the winner's empty fields from the loser in SQL, past the hook.
export async function checkTripMerge(client: pg.PoolClient, obj: ObjectDef, p: Principal, winner: string, loser: string): Promise<void> {
  if (isSuperAdmin(p) || !(await isPackageTrips(client, obj))) return;
  const { rows } = await client.query<{ id: string; data: Record<string, unknown> }>(
    `select t.${obj.id_column} as id, to_jsonb(t) as data from crm.${obj.object_type_id} t where t.${obj.id_column} in ($1, $2) order by 1 for update`,
    [winner, loser]
  );
  const of = (id: string) => rows.find((r) => r.id === id)?.data ?? {};
  if (APPROVAL_FIELDS.some((f) => plain(of(winner)[f]) === null && plain(of(loser)[f]) !== null)) {
    throw badRequest('Merging these trips would copy approval details to the trip you keep. Ask a Super Admin to merge them.');
  }
}
