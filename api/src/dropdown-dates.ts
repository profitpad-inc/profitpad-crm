import { pool, quoteIdent, withTx } from './db.js';
import { badRequest, forbidden } from './errors.js';
import { hasPermission, propertyAccess, requireObjectPermission, requirePermission, requireScope, type Principal } from './auth.js';
import type { ObjectDef, PropertyDef } from './registry.js';
import { assertAccessible, canEditRecord, drainCalcQueue } from './records.js';

// When a record's dropdowns were set to each value (migration 0248). The
// database keeps the dates on the record (row_dropdown_dates, by property id)
// with every write; people with the "Correct dropdown dates" permission may
// correct them, which meta.set_dropdown_dates checks and writes.

export interface DropdownPeriod { value: string; label: string; from: string | null; to: string | null }
export interface DropdownDates { property: string; label: string; single_value: boolean; can_correct: boolean; periods: DropdownPeriod[] }

type Stored = Record<string, [string | null, (string | null)?][]>;

// Oldest first; without a start it sorts by its end, and without either it is
// the newest (the same order as the database).
export function periodsOf(prop: Pick<PropertyDef, 'dropdown_options'>, stored: Stored | null | undefined): DropdownPeriod[] {
  const labels = new Map(prop.dropdown_options.map((o) => [o.api_value, o.label]));
  const at = (p: DropdownPeriod) => p.from ?? p.to ?? '~';
  return Object.entries(stored ?? {})
    .flatMap(([value, list]) => list.map(([from, to]) => ({ value, label: labels.get(value) ?? value, from: from ?? null, to: to ?? null })))
    .sort((a, b) => (at(a) < at(b) ? -1 : at(a) > at(b) ? 1 : (a.to ?? '~') < (b.to ?? '~') ? -1 : (a.to ?? '~') > (b.to ?? '~') ? 1 : 0));
}

// The dates of a signature are evidence: they stay as they happened.
const NEVER_CORRECTED = new Set(['pc_0067', 'pc_0068']);

function dropdownOf(p: Principal, obj: ObjectDef, name: string): PropertyDef {
  const prop = obj.byName.get(name.toLowerCase());
  if (!prop || prop.record_status !== 'active' || propertyAccess(p, prop) === 'hidden') throw badRequest(`unknown property "${name}"`);
  if (prop.type !== 'dropdown') throw badRequest(`"${prop.api_name}" is not a dropdown: only dropdowns keep dates`);
  return prop;
}

const mayCorrect = (p: Principal, obj: ObjectDef, prop: PropertyDef) => !NEVER_CORRECTED.has(obj.object_type_id) && propertyAccess(p, prop) === 'full';

export async function dropdownDates(p: Principal, obj: ObjectDef, id: string, property?: string): Promise<DropdownDates[]> {
  requireScope(p, 'read');
  requireObjectPermission(p, obj, 'read');
  await assertAccessible(pool, obj, p, [id]);
  const props = property
    ? [dropdownOf(p, obj, property)]
    : obj.properties.filter((pr) => pr.type === 'dropdown' && pr.record_status === 'active' && propertyAccess(p, pr) !== 'hidden');
  const [{ rows }, editable] = await Promise.all([
    pool.query<{ dates: Record<string, Stored> | null }>(
      `select row_dropdown_dates as dates from crm.${quoteIdent(obj.object_type_id)} where ${quoteIdent(obj.id_column)} = $1`, [id]),
    hasPermission(p, 'dropdown_dates') ? canEditRecord(pool, obj, p, id) : false
  ]);
  return props
    .map((prop) => ({
      property: prop.api_name, label: prop.label, single_value: prop.options.single_value === true,
      can_correct: editable && mayCorrect(p, obj, prop), periods: periodsOf(prop, rows[0]?.dates?.[prop.pc_0002_id])
    }))
    .filter((d) => property || d.periods.length > 0);
}

const WITH_ZONE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:?\d{2})$/;

export function checkPeriods(input: unknown): { value: string; from: string | null; to: string | null }[] {
  if (!Array.isArray(input)) throw badRequest('periods must be a list of { value, from, to }');
  return input.map((x: { value?: unknown; from?: unknown; to?: unknown } | null) => {
    if (!x || typeof x !== 'object' || typeof x.value !== 'string' || !x.value) throw badRequest('each period needs a value');
    const date = (v: unknown, key: string): string | null => {
      if (v === null || v === undefined || v === '') return null;
      if (typeof v !== 'string' || !WITH_ZONE.test(v) || Number.isNaN(Date.parse(v))) {
        throw badRequest(`${key} must be a date and time with a time zone, like 2026-12-10T09:00:00-05:00`);
      }
      return v;
    };
    return { value: x.value, from: date(x.from, 'from'), to: date(x.to, 'to') };
  });
}

export async function correctDropdownDates(
  p: Principal, obj: ObjectDef, id: string, property: string, input: unknown, source = 'api'
): Promise<DropdownDates> {
  requireScope(p, 'write');
  requirePermission(p, 'dropdown_dates');
  requireObjectPermission(p, obj, 'edit');
  const prop = dropdownOf(p, obj, property);
  if (!mayCorrect(p, obj, prop)) {
    throw forbidden(NEVER_CORRECTED.has(obj.object_type_id) ? 'the dates of signatures cannot be corrected' : `your role cannot change ${prop.label}`);
  }
  await assertAccessible(pool, obj, p, [id]);
  if (!(await canEditRecord(pool, obj, p, id))) throw forbidden(`you do not have access to edit this ${obj.label_singular.toLowerCase()}`);
  const periods = checkPeriods(input);
  await withTx({ principal: p, source }, (c) => c.query('select meta.set_dropdown_dates($1, $2, $3, $4)', [obj.object_type_id, id, prop.api_name, JSON.stringify(periods)]));
  await drainCalcQueue([{ object_type_id: obj.object_type_id, ids: [id] }]);
  return (await dropdownDates(p, obj, id, prop.api_name))[0];
}
