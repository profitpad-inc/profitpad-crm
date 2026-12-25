// Owner rotations: loading them, giving a record its next owner, and the log
// behind Settings -> Owner rotations (migration 0136, rules in pick.ts).
//
// Every authorized record that reaches a rotation is logged, whatever happens to it. The
// rotation's place and boosts change only for assigned records, in the same
// transaction as the owner change, under a row lock on the rotation, so two
// records at once never go to the same person by mistake.

import type pg from 'pg';
import { quoteIdent, type Db } from '../db.js';
import { ApiError, badRequest, forbidden, notFound } from '../errors.js';
import { propertyAccess, recordFilter, requireObjectPermission, requireScope, type Principal } from '../auth.js';
import { activeProperties, cachedObject, getObject, type ObjectDef } from '../registry.js';
import { updateRecord, visibleProperties } from '../records.js';
import { pickMember, type MemberState, type Pick, type RotationState } from './pick.js';

// 'territory': a territory route that points at this rotation (territories/service.ts)
export type Source = 'booking_page' | 'api' | 'mcp' | 'ui' | 'territory';

export interface Rotation extends RotationState {
  id: number;
  name: string;
  pauseReason: string | null;
  members: (MemberState & { name: string | null; email: string | null; awayReason: string | null })[];
}

const ID_RE = /^\d{1,18}$/;
export const RECORD_ID_RE = /^[0-9a-f]{10}$/;

export function rotationId(raw: unknown): string {
  const s = String(raw ?? '');
  if (!ID_RE.test(s)) throw notFound('owner rotation not found');
  return s;
}

const date = (v: unknown) => (v ? new Date(v as string) : null);

// The rotation and its members in order (lock: hold the rotation row until commit).
export async function loadRotation(db: Db, id: string, lock = false): Promise<Rotation> {
  const { rows } = await db.query(
    `select * from auth.owner_rotations where id = $1 and archived_at is null${lock ? ' for update' : ''}`, [id]);
  const r = rows[0];
  if (!r) throw notFound('owner rotation not found');
  const { rows: ms } = await db.query(
    `select m.*, u.name, u.email -> 0 ->> 'value' as email from auth.owner_rotation_members m left join crm.pc_0000 u on u.pc_0000_id = m.user_id
     where m.rotation_id = $1 order by m.position, m.id`, [id]);
  return {
    id: Number(r.id), name: r.name, mode: r.mode, paused: r.paused, pausedUntil: date(r.paused_until), pauseReason: r.pause_reason,
    skipIfOwned: r.skip_if_owned, lastMemberId: r.last_member_id === null ? null : Number(r.last_member_id), lastPosition: r.last_position,
    members: ms.map((m) => ({
      id: Number(m.id), userId: m.user_id, position: m.position, enabled: m.enabled, awayFrom: date(m.away_from), awayUntil: date(m.away_until),
      awayReason: m.away_reason, boostRemaining: m.boost_remaining, weight: m.weight, name: m.name ?? null, email: m.email ?? null
    }))
  };
}

// The log's note for an assigned record: a boost, or a weighted draw's chance.
export function pickReason(pick: Pick): string | null {
  if (pick.boosted) return 'Boost';
  if (pick.chance !== undefined) return `Drawn by share (${Math.round(pick.chance * 1000) / 10}% chance)`;
  return null;
}

// After an assigned record: the rotation moves on, or a boost is used up.
export async function advance(client: pg.PoolClient, rotation: Rotation, pick: Pick): Promise<void> {
  if (pick.status !== 'assigned' || !pick.member) return;
  if (pick.boosted) {
    await client.query('update auth.owner_rotation_members set boost_remaining = greatest(boost_remaining - 1, 0) where id = $1', [pick.member.id]);
  } else {
    await client.query('update auth.owner_rotations set last_member_id = $2, last_position = $3, updated_at = now() where id = $1',
      [rotation.id, pick.member.id, pick.member.position]);
  }
}

export interface LogRow {
  source: Source;
  sourceId?: string | null;
  objectTypeId: string;
  recordId: string | null;
  recordName: string | null;
  previousOwner: string | null;
  owner: string | null;
  memberId: number | null;
  status: Pick['status'] | 'error';
  reason?: string | null;
  skipped?: Pick['skipped'];
  boosted?: boolean;
}

export async function logAssignment(db: Db, rotation: number, row: LogRow): Promise<number> {
  const { rows } = await db.query(
    `insert into auth.owner_rotation_assignments (rotation_id, source, source_id, object_type_id, record_id, record_name, previous_owner, owner,
       member_id, status, reason, skipped, boosted)
     values ($1, $2, $3, $4, $5, left($6, 300), $7, $8, $9, $10, left($11, 1000), $12, $13) returning id`,
    [rotation, row.source, row.sourceId ?? null, row.objectTypeId, row.recordId, row.recordName, row.previousOwner, row.owner,
      row.memberId, row.status, row.reason ?? null, JSON.stringify(row.skipped ?? []), row.boosted ?? false]
  );
  return Number(rows[0].id);
}

// Read ownership inputs in the same query that enforces record access.
export async function ownershipRecord(
  db: Db, obj: ObjectDef, id: string, reader: Principal | null, inputs: (string | undefined | null)[] = [],
  { requireEdit = false }: { requireEdit?: boolean } = {}
) {
  if (reader) {
    requireObjectPermission(reader, obj, 'read');
    if (requireEdit) requireObjectPermission(reader, obj, 'edit');
  }
  if (obj.byName.get('owner')?.record_status !== 'active') throw badRequest(`${obj.label_plural} have no owner, so a rotation cannot assign them`, { field: 'object' });
  const active = (name: string) => obj.byName.get(name)?.record_status === 'active';
  const visible = new Set((reader ? visibleProperties(obj, reader) : activeProperties(obj)).map((p) => p.api_name));
  // an archived property (a map's county, say) counts as empty, not as hidden
  const required = ['owner', ...inputs.filter((name): name is string => !!name && active(name))];
  if (required.some((name) => !visible.has(name))) throw forbidden('Your role cannot read the fields needed for ownership assignment.');
  const columns = new Set([...required, ...['name', 'first_name', 'last_name', 'email'].filter((name) => visible.has(name))]);
  const params: unknown[] = [id];
  const access = reader ? recordFilter(reader, obj, params) : 'true';
  const edit = reader && requireEdit ? ` and (${recordFilter(reader, obj, params, 't', 'edit')}) for update` : '';
  const { rows } = await db.query(
    `select ${[...columns].map((name) => `t.${quoteIdent(name)}`).join(', ')}
     from crm.${quoteIdent(obj.object_type_id)} t
     where t.${quoteIdent(obj.id_column)} = $1 and t.record_status in ('active', 'archived') and (${access})${edit}`, params);
  const row = rows[0];
  if (!row) throw notFound(`This ${obj.label_singular.toLowerCase()} was not found. It may have been deleted.`);
  const displayName = visible.has('name') ? row.name : [row.first_name, row.last_name].filter(Boolean).join(' ').trim();
  const email = Array.isArray(row.email) ? row.email[0]?.value : row.email;
  return { row, owner: (row.owner?.[0] ?? null) as string | null, name: (displayName || email || null) as string | null };
}

export function canReadOwnerName(p: Principal): boolean {
  const users = cachedObject('pc_0000');
  const name = users?.byName.get('name');
  return !!name && name.record_status === 'active' && propertyAccess(p, name) !== 'hidden'
    && (!p.permissions || p.permissions.objects.get('pc_0000')?.read === true);
}

export interface AssignResult {
  id: number;
  status: LogRow['status'];
  owner: string | null;
  owner_name: string | null;
  boosted: boolean;
  skipped: Pick['skipped'];
  reason: string | null;
}

// n8n, the API and the MCP: give the record the rotation's next owner. The
// owner change is the caller's own edit (their access applies); if it is
// refused, the record is logged as an error and the rotation does not move.
export async function assignRecord(
  client: pg.PoolClient, principal: Principal, rid: string, objectKey: string, recordId: string, source: Source
): Promise<AssignResult> {
  if (!RECORD_ID_RE.test(recordId)) throw badRequest('record_id must be a record id', { field: 'record_id' });
  requireScope(principal, 'write');
  requireScope(principal, 'read');
  const obj = await getObject(objectKey);
  const rotation = await loadRotation(client, rid, true);
  const rec = await ownershipRecord(client, obj, recordId, principal);
  const pick = pickMember(rotation, rotation.members, { now: new Date(), currentOwner: rec.owner });
  const base = { source, objectTypeId: obj.object_type_id, recordId, recordName: rec.name, previousOwner: rec.owner, skipped: pick.skipped, boosted: pick.boosted };
  const nameOf = (u: string | null) => canReadOwnerName(principal) ? rotation.members.find((m) => m.userId === u)?.name ?? null : null;
  if (pick.status !== 'assigned') {
    const reason = pick.status === 'paused' ? (rotation.pauseReason ? `Paused: ${rotation.pauseReason}` : 'The rotation is paused.')
      : pick.status === 'kept_existing' ? 'Already had an owner.' : 'Nobody in the rotation can take it (off, on time off, or no share).';
    const owner = pick.status === 'kept_existing' ? rec.owner : null;
    const id = await logAssignment(client, rotation.id, { ...base, owner, memberId: pick.member?.id ?? null, status: pick.status, reason });
    return { id, status: pick.status, owner, owner_name: nameOf(owner), boosted: false, skipped: pick.skipped, reason };
  }
  const owner = pick.member!.userId;
  await client.query('savepoint rotation_assign');
  try {
    await updateRecord(client, obj, principal, recordId, { owner });
  } catch (err) {
    await client.query('rollback to savepoint rotation_assign');
    const reason = err instanceof ApiError ? err.message : 'The owner could not be changed.';
    const id = await logAssignment(client, rotation.id, { ...base, owner: null, memberId: pick.member!.id, status: 'error', reason });
    return { id, status: 'error', owner: null, owner_name: null, boosted: false, skipped: pick.skipped, reason };
  }
  await advance(client, rotation, pick);
  const reason = pickReason(pick);
  const id = await logAssignment(client, rotation.id, { ...base, owner, memberId: pick.member!.id, status: 'assigned', reason });
  return { id, status: 'assigned', owner, owner_name: nameOf(owner), boosted: pick.boosted, skipped: pick.skipped, reason };
}
