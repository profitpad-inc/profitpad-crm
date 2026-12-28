import { databaseLost } from './db.js';
import { cachedObject, cachedPropertyById } from './registry.js';

export class ApiError extends Error {
  constructor(
    public status: number,
    message: string,
    public code = 'error',
    public details?: unknown
  ) {
    super(message);
  }
}

export const badRequest = (message: string, details?: unknown) => new ApiError(400, message, 'invalid_request', details);
export const notFound = (message: string) => new ApiError(404, message, 'not_found');
export const forbidden = (message: string) => new ApiError(403, message, 'forbidden');

// SQLSTATEs raised by the meta.* functions and Postgres itself.
const PG_STATUS: Record<string, [number, string]> = {
  '22023': [400, 'invalid_request'],
  '22P02': [400, 'invalid_request'],
  '22007': [400, 'invalid_request'],
  '22008': [400, 'invalid_request'],
  '22003': [400, 'invalid_request'],
  '23514': [400, 'rule_violation'],
  '23505': [409, 'conflict'],
  '55006': [409, 'blocked_by_dependencies'],
  P0002: [404, 'not_found'],
  PRA01: [403, 'reauth_required'],
  '42501': [403, 'forbidden'],
  '57014': [504, 'timeout']
};

export function fromPg(err: unknown): ApiError | null {
  const code = (err as { code?: string })?.code;
  // pg-pool: no connection came free in time (connectionTimeoutMillis, db.ts)
  if (!code && (err as Error)?.message === 'timeout exceeded when trying to connect') {
    return new ApiError(503, 'The CRM is too busy right now, so this was not done. Try again in a moment.', 'busy');
  }
  // a save may have gone through just before the connection ended, so ask to check
  if (databaseLost(err)) {
    return new ApiError(503, 'The CRM lost its connection to the database for a moment. Check whether this was done before you try again.', 'database_unavailable');
  }
  if (!code || !PG_STATUS[code]) return null;
  const [status, kind] = PG_STATUS[code];
  const pgErr = err as { message: string; constraint?: string };
  // unique properties are enforced by indexes named pci_<property id>_uq
  const unique = code === '23505' && /^pci_(\w+)_uq$/.exec(pgErr.constraint ?? '');
  const found = unique ? cachedPropertyById(unique[1]) : null;
  if (found) {
    return new ApiError(status, `Another ${found.obj.label_singular.toLowerCase()} already uses this ${found.prop.label.toLowerCase()}. Choose a different one.`, kind,
      { property: found.prop.api_name });
  }
  // PostgreSQL detail can contain entire rows or key values. Its visibility
  // checks use the database role, not the caller's CRM property permissions.
  if (code === '23514' && pgErr.constraint) {
    // property rules are constraints named pcc_<property id>_<rule>: say which field, never its value
    const broken = /^pcc_([0-9a-f]{10})_/.exec(pgErr.constraint);
    const on = broken ? cachedPropertyById(broken[1]) : null;
    if (on) return new ApiError(status, `The value of "${on.prop.label}" does not meet that property's rules. Check it and try again.`, kind, { property: on.prop.api_name });
    return new ApiError(status, 'A value does not meet a record rule. Check the values you entered.', kind);
  }
  const friendly = friendlyPgMessage(pgErr.message);
  if (friendly) {
    // the database's own wording stays in details.raw for scripts and logs
    return new ApiError(status, friendly, kind, { raw: pgErr.message });
  }
  return new ApiError(status, pgErr.message, kind);
}

// "pc_0010" -> "contacts", falling back to the id before the registry loads
const objectWord = (id: string): string => cachedObject(id)?.label_plural.toLowerCase() ?? id;
const singularWord = (key: string): string => cachedObject(key)?.label_singular.toLowerCase() ?? 'record';

// Plain sentences for the messages the meta.* functions raise most often, so
// people see what is wrong and how to fix it instead of internal names and ids.
// Anything not listed here passes through unchanged.
export function friendlyPgMessage(message: string): string | null {
  let m = /^a property with api_name "([^"]+)" already exists on (\w+)$/.exec(message);
  if (m) return `A property with this name already exists on ${objectWord(m[2])} (internal name "${m[1]}"). Pick another name.`;
  m = /^a property labeled "([^"]+)" already exists on (\w+)$/.exec(message);
  if (m) return `A property with this name already exists on ${objectWord(m[2])}. Pick another name.`;
  if (message === 'min cannot be greater than max') return 'The minimum is larger than the maximum. Make the minimum smaller or the maximum larger.';
  m = /^option "([^"]*)" \/ "([^"]*)" already exists on this property$/.exec(message);
  if (m) return `This property already has an option "${m[2]}". Give each option its own name and value.`;
  m = /^record (\w+)\/(\w+) (does not exist|is not active)$/.exec(message);
  // keeps "not found" in the text: pages look for it to show their not-found state
  if (m) return `This ${singularWord(m[1])} was not found. It may have been archived or deleted.`;
  m = /^record (\w+) does not exist$/.exec(message);
  if (m) return 'This record was not found. It may have been archived or deleted.';
  return null;
}
