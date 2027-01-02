import { requestReauth } from './reauth';
import { isProxyDown, isRead, waitToRetry } from './retry';
import { noteRecordWrite } from './table-place';
import { alertDialog, promptDialog } from '../components/confirm';

// A write that opts a contact back in to marketing email without a legal
// reason (api/src/email/campaigns.ts, migration 0156): ask for one and send
// the same write again with it. Works for any write whose body carries
// `properties` (record page, table cells, bulk edit, bulk jobs).
async function withOptInReason(body: unknown): Promise<unknown | null> {
  if (!body || typeof body !== 'object' || !('properties' in body)) return null;
  const b = body as { properties?: Record<string, unknown> };
  if (!b.properties || typeof b.properties !== 'object') return null;
  const reason = await promptDialog(
    'This contact opted out of marketing email. To email them again you need a legal reason, for example that they asked to be subscribed. It is kept on the contact and in its history.',
    { title: 'Opt back in to marketing email', label: 'Legal reason', placeholder: 'They asked to be subscribed again at our booth on Nov 20', confirmLabel: 'Opt back in' }
  );
  return reason ? { ...b, properties: { ...b.properties, email_opt_in_reason: reason } } : null;
}

// Thin client for the CRM API. The UI authenticates via the HttpOnly session
// cookie set after Google sign-in (sent with credentials: 'include').

export class ApiError extends Error {
  // details.property: the property a write failed on (shown under that field)
  constructor(public status: number, message: string, public code?: string, public details?: { property?: string; field?: string } & Record<string, unknown>) {
    super(message);
  }
}

// The CRM gave no answer at all: no connection, or it is down. (Browsers only
// say "Failed to fetch" or "Load failed".) A change may still have arrived.
export class UnreachableError extends Error {
  constructor() {
    super('The CRM could not be reached, so this may not be saved. Check your connection, then try again.');
  }
}

// What to say about a refused request. A reply that never came from the API (the
// proxy's 502 while the CRM restarts, its rate limit) has no message, and
// res.statusText is always empty over HTTP/2, so never show that: the error box
// would be blank.
export function failureMessage(status: number, message?: unknown): string {
  if (typeof message === 'string' && message.trim()) return message;
  if (status === 502 || status === 503 || status === 504) return 'The CRM is not responding, it may be restarting. Try again in a minute.';
  if (status === 429) return 'Too many requests. Wait a minute, then try again.';
  if (status === 413) return 'This is too large to send.';
  return `Something went wrong (error ${status}). Try again.`;
}

// Where the API lives. Empty in dev (Vite proxies /v1) and in the published
// image (Caddy serves the UI and the API on one address); set
// VITE_API_URL=https://<api host> only when the UI is built for a static
// host apart from the API.
export const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');

// signal: stops waiting for the answer (rejects with an AbortError). For reads
// only: a write that is cut off may or may not have been saved.
export async function api<T = unknown>(method: string, path: string, body?: unknown, signal?: AbortSignal | null): Promise<T> {
  return send<T>(method, path, body, false, signal);
}
// The same for a read, without waiting for the connection to come back (below)
export async function apiOnce<T = unknown>(method: 'GET' | 'QUERY', path: string, body?: unknown): Promise<T> {
  return send<T>(method, path, body, false, null, false);
}

// Requests sent before the code that needs them has loaded (lib/start.ts, the
// record page's activities). api() takes the waiting answer instead of asking
// again: once, and only while fresh. A write in between drops them all, so
// nothing from before it is ever shown.
const EARLY_MS = 15_000;
const early = new Map<string, { at: number; answer: Promise<Response | null> }>();
// sent: asked already, by the script in index.html
export function startEarly(path: string, sent?: Promise<Response | null>): void {
  const waiting = early.get(path);
  if (waiting && Date.now() - waiting.at < EARLY_MS) return;
  early.set(path, { at: Date.now(), answer: sent ?? fetch(API_BASE + path, { credentials: 'include' }).catch(() => null) });
}
export const forgetEarly = () => {
  early.clear();
  once.clear();
};
function takeEarly(method: string, path: string): Promise<Response | null> | null {
  if (method !== 'GET') {
    if (method !== 'QUERY') forgetEarly();
    return null;
  }
  const waiting = early.get(path);
  early.delete(path);
  return waiting && Date.now() - waiting.at < EARLY_MS ? waiting.answer : null;
}

// A read that two parts of one page both make as it opens (the menu and Home):
// asked once, and both get the answer. Only for a moment, and a write in
// between drops it, so each later read asks again.
export { GET_STARTED, UNREAD_MENTIONS } from './start-list';
const ONCE_MS = 3_000;
const once = new Map<string, { at: number; answer: Promise<unknown> }>();
export function getOnce<T>(path: string): Promise<T> {
  const asked = once.get(path);
  if (asked && Date.now() - asked.at < ONCE_MS) return asked.answer as Promise<T>;
  const answer = api<T>('GET', path);
  once.set(path, { at: Date.now(), answer });
  // a failed one is not kept
  answer.catch(() => { if (once.get(path)?.answer === answer) once.delete(path); });
  return answer;
}

interface Answer { status: number; ok: boolean; type: string | null; text: string }
async function ask(method: string, path: string, body: string | undefined, signal?: AbortSignal | null): Promise<Answer> {
  // (null: it never got an answer, so ask again)
  const res = (await takeEarly(method, path)) ?? await fetch(API_BASE + path, {
    method,
    credentials: 'include',
    headers: {
      ...(body !== undefined ? { 'content-type': 'application/json' } : {})
    },
    body,
    signal
  });
  return { status: res.status, ok: res.ok, type: res.headers.get('content-type'), text: res.status === 204 ? '' : await res.text() };
}
// null: the CRM was not reached
async function tryAsk(method: string, path: string, body: string | undefined, signal?: AbortSignal | null): Promise<Answer | null> {
  try {
    const a = await ask(method, path, body, signal);
    return isProxyDown(a.status, a.type) ? null : a;
  } catch (err) {
    if (signal?.aborted) throw err;
    return null;
  }
}

// Reads that did not reach the CRM (no connection, or it restarts during an
// update) wait and are asked again until it answers, so a page opened meanwhile
// fills in by itself. Never a write: it may have been saved the first time.
// The same read asked for twice waits once, which keeps a timer that asks every
// few seconds from piling them up. The app says so while any wait (ConnectionNotice).
const waitingReads = new Map<string, { answer: Promise<Answer>; readers: number; stop: AbortController }>();
const waitingListeners = new Set<() => void>();
export const isWaitingForCrm = () => waitingReads.size > 0;
export function onWaitingForCrm(listener: () => void): () => void {
  waitingListeners.add(listener);
  return () => { waitingListeners.delete(listener); };
}
async function askUntilReached(method: string, path: string, body: string | undefined, signal?: AbortSignal | null): Promise<Answer> {
  const key = `${method} ${path} ${body ?? ''}`;
  let w = waitingReads.get(key);
  if (!w) {
    const stop = new AbortController();
    const done = () => {
      if (waitingReads.get(key)?.stop !== stop) return;
      waitingReads.delete(key);
      waitingListeners.forEach((l) => l());
    };
    // stopped: whoever asks for it next starts a new wait
    stop.signal.addEventListener('abort', done);
    const answer = (async () => {
      for (let tries = 0; ; tries++) {
        await waitToRetry(tries, stop.signal);
        const a = await tryAsk(method, path, body, stop.signal);
        if (a) return a;
      }
    })().finally(done);
    answer.catch(() => undefined); // (stopped: nobody waits for it)
    w = { answer, readers: 0, stop };
    waitingReads.set(key, w);
    waitingListeners.forEach((l) => l());
  }
  const mine = w;
  mine.readers++;
  if (!signal) return mine.answer;
  // a reader that gives up; the last one ends the wait
  return new Promise<Answer>((resolve, reject) => {
    const onAbort = () => {
      if (--mine.readers === 0) mine.stop.abort();
      reject(signal.reason);
    };
    if (signal.aborted) return onAbort();
    signal.addEventListener('abort', onAbort, { once: true });
    mine.answer.then(resolve, reject).finally(() => signal.removeEventListener('abort', onAbort));
  });
}

async function send<T>(method: string, path: string, body: unknown, retried: boolean, signal?: AbortSignal | null, wait = true): Promise<T> {
  const text = body === undefined ? undefined : JSON.stringify(body);
  let res: Answer;
  if (isRead(method, path)) {
    const first = await tryAsk(method, path, text, signal);
    if (!first && !wait) throw new UnreachableError();
    res = first ?? await askUntilReached(method, path, text, signal);
  } else {
    try {
      res = await ask(method, path, text, signal);
    } catch (err) {
      throw signal?.aborted ? err : new UnreachableError();
    }
  }
  if (res.status === 204) {
    noteRecordWrite(method, path, undefined);
    return undefined as T;
  }
  const data = res.text && res.type?.includes('json') ? JSON.parse(res.text) : res.text;
  if (!res.ok) {
    // admin changes need a recent sign-in: the app asks for one over the page
    // (the check runs before anything is written), then sends this again
    if (data?.error === 'reauth_required' && !retried && (await requestReauth())) return send<T>(method, path, body, true, signal);
    if (data?.error === 'opt_in_reason_required' && !retried) {
      const again = await withOptInReason(body);
      if (again) return send<T>(method, path, again, true);
    }
    // a "Sign in as" session that stopped holding (the user became a Super
    // Admin, say): say so, then load the app again as the Super Admin
    if (data?.error === 'sign_in_as_ended') {
      await alertDialog(data.message, { title: 'Sign in as ended' });
      window.location.reload();
    }
    throw new ApiError(res.status, failureMessage(res.status, data?.message), data?.error, data?.details);
  }
  noteRecordWrite(method, path, data);
  return data as T;
}

// A file the API makes, such as an export. It goes into a Blob as it arrives,
// which browsers keep outside the page's own memory. onBytes: how much so far.
export async function download(path: string, body: unknown, onBytes: (n: number) => void): Promise<{ blob: Blob; records: number | null }> {
  let res: Response;
  try {
    res = await fetch(API_BASE + path, { method: 'POST', credentials: 'include', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  } catch {
    throw new UnreachableError();
  }
  if (!res.ok) {
    const data = await res.json().catch(() => null);
    throw new ApiError(res.status, failureMessage(res.status, data?.message), data?.error, data?.details);
  }
  const records = res.headers.get('x-record-count');
  let bytes = 0;
  const counted = res.body?.pipeThrough(new TransformStream<Uint8Array<ArrayBuffer>, Uint8Array<ArrayBuffer>>({
    transform(chunk, out) {
      onBytes(bytes += chunk.length);
      out.enqueue(chunk);
    }
  }));
  try {
    return { blob: await new Response(counted).blob(), records: records === null ? null : Number(records) };
  } catch {
    throw new Error('The download stopped before the file was complete. Try again, or filter to fewer records.');
  }
}

// ---- types ----------------------------------------------------------------

// Role permissions besides object access (api/src/auth.ts ROLE_PERMISSIONS)
export type RolePermission = 'api_keys' | 'integrations' | 'users' | 'roles' | 'import' | 'export' | 'properties' | 'security_log' | 'owner_rotations' | 'views' | 'dropdown_dates';

// Whether the signed-in user has a role permission (Super Admins have all)
export const can = (me: Pick<Me, 'is_admin' | 'permissions'> | null | undefined, perm: RolePermission): boolean =>
  !!me && (me.is_admin || (me.permissions ?? []).includes(perm));

export interface Me {
  actor: string;
  key_name: string;
  scopes: string[];
  is_admin: boolean;
  // the knowledge base: what the user's roles allow (Super Admins edit)
  knowledge_access?: 'none' | 'read' | 'edit';
  // what the user's roles allow besides objects (Super Admins: all of them)
  permissions?: RolePermission[];
  user: {
    id: string; name: string | null; first_name: string | null; last_name: string | null; email: string | null; email_signature?: string | null;
    // profile photo: the uploaded one wins over the Google/Microsoft account's (account_photo: there is one)
    photo_url?: string | null; photo_source?: 'upload' | 'google' | 'microsoft' | null; account_photo?: boolean;
  } | null;
  // set while a Super Admin is signed in as this user ("Sign in as"): the Super Admin
  signed_in_as_by: { id: string; name: string | null; email: string | null } | null;
  // Strict mode (Settings > Security): idle_minutes signs the browser out
  // after that long without use; locked lists outside services Strict mode
  // stopped sending to (admins only); image_sources, in Strict mode, the CSP
  // sources images may load from besides the CRM itself (lib/strict-csp.ts)
  security?: { strict_mode: boolean; mcp_enabled?: boolean; idle_minutes: number | null; locked: string[]; image_sources?: string[] };
  readable_objects: string[];
}

export interface ObjectSummary {
  object_type_id: string;
  api_name: string;
  label_singular: string;
  label_plural: string;
  kind: 'system' | 'native' | 'custom';
  description: string | null;
  // Lucide icon name for menus (Settings, Objects); null uses the built-in icon or a box
  icon: string | null;
  // the activities its records show; custom objects opt in to all but notes and tasks
  activity_types: string[];
  search_properties: string[];
  id_property: string;
  // objects this one may be associated with; system_associations are associated only by the system
  associates_with: string[];
  system_associations: string[];
}

export interface DropdownOption {
  api_value: string;
  label: string;
  display_order: number;
  record_status: string;
  // stage details (migration 0035)
  parent_values?: string[];
  is_closed?: boolean;
  is_won?: boolean;
  probability?: number | null;
  // #rrggbb or null (migration 0039)
  color?: string | null;
}

export interface Property {
  id: string;
  api_name: string;
  label: string;
  description: string | null;
  type: 'text' | 'number' | 'dropdown' | 'date' | 'datetime' | 'calculation' | 'file' | 'id' | 'id_list' | 'actor' | 'email' | 'phone';
  options: Record<string, unknown>;
  dropdown_options?: DropdownOption[];
  // the shared option list this dropdown follows (Settings, Option lists)
  option_list?: { id: string; api_name: string; label: string } | null;
  calc_output_type?: 'text' | 'number' | 'date' | 'datetime';
  calc_sql?: string;
  calc_last_error?: string;
  is_base: boolean;
  is_native?: boolean;
  read_only: boolean;
  record_status: string;
}

export interface ObjectDef extends ObjectSummary {
  // what the signed-in user may do with this object's records
  permissions: { create: boolean; edit: boolean; delete: boolean };
  properties: Property[];
  // the create form: fields in order, user pickers that start on the signed-in
  // user, and values every new record starts with (api/src/native-ui.ts)
  // required_one_of: Create waits for one of these (contacts: a name, an email or a phone), hint says so
  // required: Create waits until every one of these has a value (forms: name, public name, form type)
  create_form: { fields: string[]; starts_as_me: string[]; starts_with: Record<string, unknown>; required?: string[]; required_one_of?: string[]; hint?: string };
}

export interface AssociatedRecord {
  id: string;
  labels: { label_id: string; label: string | null }[];
  properties?: Record<string, unknown>;
}

export interface CrmRecord {
  id: string;
  object_type_id: string;
  record_status: string;
  // batch read: the merged id that was asked for
  requested_id?: string;
  // single reads: false when the user can see but not edit this record
  can_edit?: boolean;
  // single reads: readable only because the user is @mentioned in it (its
  // note body or a comment on it); its associations stay hidden
  via_mention?: boolean;
  properties: Record<string, unknown>;
  associations?: Record<string, AssociatedRecord[]>;
}

// search filters: groups are OR'ed, filters inside a group AND'ed
// the search API's filter_groups (lib/filters.ts has the operators and helpers)
export type { Filter, FilterGroup } from './filters';
import type { FilterGroup } from './filters';

export interface SearchResult {
  total: number;
  // there are more than total: a search for one or two letters stops counting
  // at 10,000 (count: 'exact' gives the full number). Show it with totalText.
  total_capped?: boolean;
  results: CrmRecord[];
  next: string | null;
}

// "1,204", or "10,000+" when there are more
export const totalText = (total: number, capped?: boolean) => `${total.toLocaleString()}${capped ? '+' : ''}`;

export interface AssociationLabel {
  id: string;
  from_object_type: string;
  to_object_type: string;
  label: string | null;
  inverse_label: string | null;
  is_default: boolean;
  is_symmetric: boolean;
  category?: 'native' | 'custom';
  max_to_per_from?: number | null;
  max_from_per_to?: number | null;
  // only with ?include_archived=true (Settings -> Association labels)
  record_status?: 'active' | 'archived';
  association_count?: number | null;
}

export type Column = (
  | { type: 'property'; property: string }
  | { type: 'association'; object: string; label_id: string | null }
  // an address group as one column, named by its street property (components/AddressField.tsx)
  | { type: 'address'; street: string }
) & { width?: number };

export interface Sort {
  property: string;
  direction: 'asc' | 'desc';
}

export interface View {
  id: number;
  object_type_id: string;
  name: string;
  owner: string | null;
  shared: boolean;
  editable: boolean;
  columns: Column[];
  sorts: Sort[];
  // the view's filters
  filter_groups: FilterGroup[];
  position: number;
}

export type NavItem =
  | { type: 'home' | 'divider' }
  | { type: 'object'; object: string; label?: string }
  | { type: 'view'; object: string; view_id: number; label?: string }
  | { type: 'custom_view'; slug: string; label?: string }
  | { type: 'card_scanner'; label?: string }
  | { type: 'section'; label: string; icon?: string; items: NavItem[] }
  // mobile hotbar only: opens the full menu as a drawer
  | { type: 'menu' };

// A custom view the user can open (GET /v1/views), for menus
export interface CustomViewSummary {
  id: string;
  name: string | null;
  slug: string;
  icon: string | null;
  description: string | null;
  status: 'draft' | 'published';
  audience: 'admins' | 'everyone';
  unpublished_changes: boolean;
}

// Shared option lists (GET /v1/option-lists): dropdowns that keep the same choices
export interface OptionList {
  id: string;
  api_name: string;
  label: string;
  description: string | null;
  created_at: string;
  members: { object: string; object_label: string; property: string; property_label: string; record_status: string }[];
  choices: { api_value: string; label: string; display_order: number; record_status: string; color: string | null }[];
}

// ---- schema cache -----------------------------------------------------------

const schemaCache = new Map<string, Promise<ObjectDef>>();

export function getSchema(object: string): Promise<ObjectDef> {
  let p = schemaCache.get(object);
  if (!p) {
    p = api<ObjectDef>('GET', `/v1/schema/${encodeURIComponent(object)}`);
    p.catch(() => schemaCache.delete(object));
    schemaCache.set(object, p);
  }
  return p;
}

export function clearSchemaCache(): void {
  schemaCache.clear();
  labelCache.clear();
}

// active association labels touching one object, cached like schemas
const labelCache = new Map<string, Promise<AssociationLabel[]>>();
export function getAssociationLabels(object: string): Promise<AssociationLabel[]> {
  let p = labelCache.get(object);
  if (!p) {
    p = api<{ results: AssociationLabel[] }>('GET', `/v1/association-labels?object=${encodeURIComponent(object)}`).then((r) => r.results);
    p.catch(() => labelCache.delete(object));
    labelCache.set(object, p);
  }
  return p;
}
