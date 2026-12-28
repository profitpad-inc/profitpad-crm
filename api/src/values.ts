import { checkPhone } from './phone.js';
import { badRequest } from './errors.js';
import { isGmailTypo } from './email-typo.js';
import { isSingleValue, type PropertyDef } from './registry.js';
import { EMAIL_RE, MultiValueError, addedValues, isMultiType, normalizeMultiValue, splitMultiText, toMulti } from './multi-values.js';

const HEX_ID = /^[0-9a-f]{10}$/;
const NUMERIC = /^-?\d+(\.\d+)?([eE][-+]?\d+)?$/;
const DATE = /^(\d{4}-\d{2}-\d{2})(T00:00:00(\.0+)?Z)?$/;

// "2026-02-30" -> false: the day must exist in that month (Date rolls it over)
export function realDay(ymd: string): boolean {
  const [y, mo, d] = ymd.split('-').map(Number);
  if (mo < 1 || mo > 12 || d < 1) return false;
  const date = new Date(Date.UTC(y, mo - 1, d));
  return date.getUTCFullYear() === y && date.getUTCMonth() === mo - 1 && date.getUTCDate() === d;
}

export interface Coerced {
  value: unknown;
  // dropdown values not yet in the option list (allowed only with allow_user_add)
  newOptions: string[];
}

export function isWritable(prop: PropertyDef): boolean {
  if (prop.record_status !== 'active') return false;
  if (prop.type === 'calculation') return false; // name can be one (meta.set_name_calculation)
  if (prop.is_base) return prop.api_name === 'name' || prop.api_name === 'created_at';
  return !prop.read_only;
}

// Converts an API value into what the column stores. existing is the current
// stored value (for updates), so archived dropdown options already on the
// record are still accepted.
export function toDb(prop: PropertyDef, input: unknown, existing?: unknown): Coerced {
  // details.property lets the UI show the error under that property
  const fail = (why: string) => badRequest(`"${prop.api_name}": ${why}`, { property: prop.api_name });
  if (input === null || input === undefined || input === '' || (Array.isArray(input) && input.length === 0)) {
    // dropdowns with a default value (status on quotes, invoices, forms) are never empty
    if (prop.type === 'dropdown' && typeof prop.options.default_value === 'string') throw badRequest(`${prop.label} cannot be empty`, { property: prop.api_name });
    return { value: null, newOptions: [] };
  }
  const type = prop.type;

  if (type === 'text') {
    if (typeof input !== 'string') throw fail('expected a string');
    return { value: input, newOptions: [] };
  }
  // email and phone lists (multi-values.ts): any phone format in, only valid
  // numbers stored (+18882345678ext9); emails lowercased
  if (type === 'email' || type === 'phone') {
    try {
      const list = toMulti(type, input, existing);
      return { value: list === null ? null : JSON.stringify(list), newOptions: [] };
    } catch (err) {
      if (err instanceof MultiValueError) throw badRequest(`${prop.label}: ${err.message}`, { property: prop.api_name });
      throw err;
    }
  }
  if (type === 'number') {
    if (typeof input === 'number' && Number.isFinite(input)) return { value: String(input), newOptions: [] };
    if (typeof input === 'string' && NUMERIC.test(input.trim())) return { value: input.trim(), newOptions: [] };
    throw fail('expected a number');
  }
  if (type === 'date') {
    const m = typeof input === 'string' ? DATE.exec(input.trim()) : null;
    if (!m) throw badRequest(`${prop.label}: enter a date like 2026-12-31.`, { property: prop.api_name });
    // a day that does not exist (month 13, day 45, February 30) is refused
    // instead of rolling over into another month
    if (!realDay(m[1])) throw badRequest(`${prop.label}: ${m[1]} is not a real date. Enter a date like 2026-12-31.`, { property: prop.api_name });
    return { value: m[1], newOptions: [] };
  }
  if (type === 'datetime') {
    if (typeof input !== 'string' || !/^\d{4}-\d{2}-\d{2}T/.test(input) || Number.isNaN(Date.parse(input))) {
      throw fail('expected an ISO 8601 datetime like 2000-01-31T13:45:00.000Z');
    }
    return { value: new Date(input).toISOString(), newOptions: [] };
  }
  if (type === 'file') {
    const ids = Array.isArray(input) ? input : [input];
    if (!ids.every((id) => typeof id === 'string' && HEX_ID.test(id))) throw fail('expected file ids');
    const unique = [...new Set(ids as string[])];
    // the column's check constraint enforces it too, with a less readable message
    const max = prop.options.max_files;
    if (typeof max === 'number' && unique.length > max) {
      throw badRequest(`${prop.label} can hold at most ${max} ${max === 1 ? 'file' : 'files'}`, { property: prop.api_name });
    }
    return { value: unique, newOptions: [] };
  }
  if (type === 'dropdown') {
    // multi-value dropdowns also accept "a;b" (CSV imports and exports use ;)
    const values = Array.isArray(input)
      ? input
      : typeof input === 'string' && !isSingleValue(prop) ? input.split(';').map((s) => s.trim()).filter(Boolean) : [input];
    if (!values.every((v) => typeof v === 'string' && v !== '')) throw fail('expected option api_values');
    const unique = [...new Set(values as string[])];
    if (unique.length === 0) return { value: null, newOptions: [] };
    if (isSingleValue(prop) && unique.length > 1) throw fail('only one value is allowed');
    // archived options are still valid values through the API; only the UI
    // stops offering them (it keeps a value a record already has)
    const newOptions: string[] = [];
    for (const v of unique) {
      const opt = prop.dropdown_options.find((o) => o.api_value === v);
      if (!opt) {
        if (prop.options.allow_user_add === true && /^[A-Za-z0-9._]{1,63}$/.test(v)) newOptions.push(v);
        else throw fail(`"${v}" is not one of: ${prop.dropdown_options.filter((o) => o.record_status === 'active').map((o) => o.api_value).join(', ')}`);
      }
    }
    return { value: unique, newOptions };
  }
  throw fail('this property cannot be written');
}

// A dropdown's choices by internal value and label: an import looks up every
// cell, and a list can have a thousand choices.
interface ChoiceIndex { size: number; exact: Map<string, string>; value: Map<string, string>; label: Map<string, string> }
const choiceIndexes = new WeakMap<object, ChoiceIndex>();

// Imports: finds the choice a typed value means. The internal value wins
// (exactly, then ignoring case), then the label (ignoring case and spaces at
// the ends). Archived choices count, as they do for API writes. null: none.
export function matchOption(prop: PropertyDef, input: string): string | null {
  const v = input.trim();
  if (v === '') return null;
  const opts = prop.dropdown_options;
  let index = choiceIndexes.get(opts);
  if (!index || index.size !== opts.length) {
    index = { size: opts.length, exact: new Map(), value: new Map(), label: new Map() };
    // the first choice wins, as in the list's order
    const add = (m: Map<string, string>, k: string, value: string) => { if (!m.has(k)) m.set(k, value); };
    for (const o of opts) {
      add(index.exact, o.api_value, o.api_value);
      add(index.value, o.api_value.toLowerCase(), o.api_value);
      add(index.label, o.label.trim().toLowerCase(), o.api_value);
    }
    choiceIndexes.set(opts, index);
  }
  const lower = v.toLowerCase();
  return index.exact.get(v) ?? index.value.get(lower) ?? index.label.get(lower) ?? null;
}

// Imports: a dropdown cell with its choices matched (matchOption). Multi-value
// dropdowns take "a;b" or a list. Values with no match are left as typed, so
// the write reports them.
export function matchDropdownInput(prop: PropertyDef, input: unknown): unknown {
  if (prop.type !== 'dropdown') return input;
  const parts = Array.isArray(input)
    ? input
    : typeof input === 'string' && !isSingleValue(prop) ? input.split(';') : typeof input === 'string' ? [input] : null;
  if (!parts) return input;
  const out = parts
    .map((v) => (typeof v === 'string' ? (matchOption(prop, v) ?? v.trim()) : v))
    .filter((v) => v !== '');
  return isSingleValue(prop) ? (out[0] ?? null) : out;
}

// Email properties: the email type (always checked when written), and text
// properties named *_email or email that are not lists (imports and the CRM
// UI check those; the API itself stores any text in them).
export function isEmailProperty(prop: PropertyDef): boolean {
  return prop.type === 'email' || (prop.type === 'text' && (prop.api_name === 'email' || prop.api_name.endsWith('_email')));
}

// Record writes from the CRM UI (card scans included) and MCP: every email
// property (isEmailProperty) must be a valid address and not a gmail typo
// (email-typo.ts). records.ts skips this for the API itself and for the
// server's own writes. Synced meeting fields are left alone, so one bad invite
// address can't stop a calendar sync. Addresses already on the record pass,
// so older records can still be saved.
const SYNCED_EMAIL_PROPS = new Set(['attendee_email', 'organizer_email']);
export function emailValueProblem(prop: PropertyDef, value: unknown, existing: unknown): string | null {
  if (!isEmailProperty(prop) || SYNCED_EMAIL_PROPS.has(prop.api_name) || typeof value !== 'string') return null;
  // email lists reach here as the stored JSON (toDb); toDb already checked the format
  const added = prop.type === 'email'
    ? addedValues(JSON.parse(value), existing)
    : [value.trim()].filter((e) => e && e !== (typeof existing === 'string' ? existing.trim() : ''));
  const bad = added.filter((e) => !EMAIL_RE.test(e));
  if (bad.length > 0) return `${prop.label}: ${bad.join(', ')} ${bad.length > 1 ? 'are not valid email addresses' : 'is not a valid email address'}`;
  const typos = added.filter(isGmailTypo);
  if (typos.length > 0) return `${prop.label}: ${typos.join(', ')} looks like a typo, did you mean @gmail.com?`;
  return null;
}

// Imports: why one text cell would be refused or is not a usable value, or
// null. Phone numbers as toDb checks them, email addresses as above.
// Patterns (options.regex) are checked by the caller in Postgres, as the
// column's own check does.
export function importValueProblem(prop: PropertyDef, input: string): string | null {
  const text = input.trim();
  if (text === '' || (prop.type !== 'text' && !isMultiType(prop))) return null;
  if (isEmailProperty(prop)) {
    const parts = prop.type === 'email' ? splitMultiText('email', text) : [text];
    const bad = parts.filter((e) => !EMAIL_RE.test(e));
    if (bad.length > 0) return parts.length > 1 ? `not valid email addresses: ${bad.join(', ')}` : 'not a valid email address';
    const typos = parts.filter(isGmailTypo);
    if (typos.length > 0) return `looks like a typo, did you mean @gmail.com? (${typos.join(', ')})`;
  }
  if (prop.type === 'phone') {
    for (const part of splitMultiText('phone', text)) {
      const phone = checkPhone(part);
      if (!phone.valid) return `not a valid phone number (${phone.reason})`;
    }
  }
  return null;
}

// A single typed value for an email or phone property, as it would be stored,
// or the reason it can't be (MultiValueError message).
export function multiValueProblem(prop: PropertyDef, input: string): string | null {
  if (!isMultiType(prop)) return null;
  try {
    normalizeMultiValue(prop.type, input);
    return null;
  } catch (err) {
    if (err instanceof MultiValueError) return err.message;
    throw err;
  }
}

// Converts a stored value into its API shape.
export function fromDb(prop: PropertyDef, raw: unknown): unknown {
  if (raw === null || raw === undefined) return null;
  const type = prop.type === 'calculation' ? prop.calc_output_type : prop.type;
  if (type === 'number') {
    const n = Number(raw);
    return Number.isFinite(n) ? n : raw;
  }
  if (raw instanceof Date) return raw.toISOString();
  if (prop.type === 'dropdown' && isSingleValue(prop)) return (raw as string[])[0] ?? null;
  return raw;
}
