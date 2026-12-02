import { pool, type Db } from './db.js';
import type { ObjectDef, PropertyDef } from './registry.js';
import { getProperty } from './registry.js';

// Extra card scanner fields (Settings > Card scanner, package manifests'
// card_scanner.fields): contact properties the scanner reads off a card on
// top of its own fields, such as a military branch, command or rank. Stored
// in ui.settings under the key 'card_scan_fields' as {fields: [...]}, so no
// table of its own. The Claude reader returns them as "extra", keyed by the
// property's api_name; Tesseract leaves them empty.

export const SCAN_FIELDS_KEY = 'card_scan_fields';
export const MAX_SCAN_FIELDS = 10;
export const MAX_SCAN_LABEL = 63;
export const MAX_SCAN_HINT = 200;
export const SCAN_FIELD_TYPES = ['text', 'number', 'dropdown'] as const;

// The contact properties the scanner fills itself (api/src/card-scan.ts);
// an extra field cannot be one of them.
export const BUILT_IN_SCAN_FIELDS = [
  'first_name', 'last_name', 'job_title', 'email', 'phone',
  'address_street_1', 'address_street_2', 'address_city', 'address_province', 'address_postalcode', 'address_country'
] as const;

export interface ScanField {
  property: string;
  label: string;
  hint: string;
}

const NAME_RE = /^[a-z][a-z0-9_]{0,62}$/;

// The list's shape, without looking at the CRM's properties (a package
// manifest is checked before it is installed anywhere). fail throws.
export function checkScanFieldList(raw: unknown, fail: (msg: string) => never, where = 'fields'): ScanField[] {
  if (!Array.isArray(raw)) fail(`${where} must be a list`);
  const list = raw as unknown[];
  if (list.length > MAX_SCAN_FIELDS) fail(`${where}: at most ${MAX_SCAN_FIELDS} extra fields`);
  const seen = new Set<string>();
  return list.map((f, i) => {
    const o = (f ?? {}) as Record<string, unknown>;
    const property = typeof o.property === 'string' ? o.property.trim().toLowerCase() : '';
    if (!NAME_RE.test(property)) fail(`${where}[${i}]: property must be a contacts property's api_name`);
    if ((BUILT_IN_SCAN_FIELDS as readonly string[]).includes(property)) fail(`${where}[${i}]: the scanner already reads ${property}`);
    if (seen.has(property)) fail(`${where}: ${property} is listed twice`);
    seen.add(property);
    const label = typeof o.label === 'string' ? o.label.trim() : '';
    if (!label || label.length > MAX_SCAN_LABEL) fail(`${where}[${i}] (${property}): label must be 1 to ${MAX_SCAN_LABEL} characters`);
    if (o.hint !== undefined && typeof o.hint !== 'string') fail(`${where}[${i}] (${property}): hint must be text`);
    const hint = typeof o.hint === 'string' ? o.hint.trim().replace(/\s+/g, ' ') : '';
    if (hint.length > MAX_SCAN_HINT) fail(`${where}[${i}] (${property}): hint must be at most ${MAX_SCAN_HINT} characters`);
    return { property, label, hint };
  });
}

// Why a contacts property cannot be an extra field, or null when it can.
export function scanFieldProblem(prop: Pick<PropertyDef, 'type' | 'read_only' | 'record_status' | 'options'> | undefined): string | null {
  if (!prop || prop.record_status !== 'active') return 'is not a contacts property';
  if (!(SCAN_FIELD_TYPES as readonly string[]).includes(prop.type)) return `is a ${prop.type} property (only text, number and dropdown can be read off a card)`;
  if (prop.read_only) return 'is read-only';
  if (prop.options?.auto_append_users) return 'is a dropdown of users';
  return null;
}

// The stored list as saved (properties archived since are left in; use
// usableScanFields to drop them).
export async function loadScanFields(db: Db = pool): Promise<ScanField[]> {
  const { rows } = await db.query('select value from ui.settings where key = $1', [SCAN_FIELDS_KEY]);
  const fields = rows[0]?.value?.fields;
  if (!Array.isArray(fields)) return [];
  return fields.filter((f): f is ScanField => !!f && typeof f.property === 'string' && typeof f.label === 'string')
    .map((f) => ({ property: f.property, label: f.label, hint: typeof f.hint === 'string' ? f.hint : '' }));
}

// The stored fields whose property still works on contacts.
export function usableScanFields(contacts: ObjectDef, fields: ScanField[]): (ScanField & { prop: PropertyDef })[] {
  const out: (ScanField & { prop: PropertyDef })[] = [];
  for (const f of fields) {
    const prop = getProperty(contacts, f.property);
    if (prop && !scanFieldProblem(prop)) out.push({ ...f, prop });
  }
  return out;
}

export async function saveScanFields(db: Db, fields: ScanField[], actor: string): Promise<void> {
  await db.query(
    `insert into ui.settings (key, value, updated_by) values ($1, $2, $3)
     on conflict (key) do update set value = excluded.value, updated_at = now(), updated_by = excluded.updated_by`,
    [SCAN_FIELDS_KEY, JSON.stringify({ fields }), actor]
  );
}
