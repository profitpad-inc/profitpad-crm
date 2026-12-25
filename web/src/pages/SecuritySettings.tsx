import { useCallback, useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { KeyRound, Plus, ScrollText } from 'lucide-react';
import { api, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { displayName } from '../lib/display';
import { CopyField, EditPanel, EmptyState, SettingsPage, StatusPill, TableSkeleton, type Tone } from '../components/settings';
import { Select } from '../components/Select';
import { confirmDialog, alertDialog } from '../components/confirm';
import { SaveHint } from '../components/SaveHint';
import { friendlyDate } from '../lib/date-format';
import '../settings-access.css';

// Admin pages for API keys and the security log (migration 0019).

interface ApiKey {
  id: string;
  name: string;
  key_prefix: string;
  user_id: string | null;
  scopes: string[];
  created_at: string;
  created_by: string;
  last_used_at: string | null;
  last_used_ip: string | null;
  expires_at: string | null;
  revoked_at: string | null;
  replaced_by: string | null;
}

interface NewKey {
  id: string;
  name: string;
  key: string;
  expires_at: string;
}

const SCOPES = ['read', 'write', 'schema', 'admin'] as const;
// what each scope lets a key do, in the words shown in the New API key form (the API's names stay as the values)
const SCOPE_TEXT: Record<(typeof SCOPES)[number], { label: string; hint: string }> = {
  read: { label: 'Read records', hint: 'See the records and settings the key\'s user can see.' },
  write: { label: 'Create and change records', hint: 'Create, change and delete what the key\'s user may change.' },
  schema: { label: 'Change objects and properties', hint: 'Change objects, properties, views and landing pages.' },
  admin: { label: 'Admin settings', hint: 'Everything, including users, roles and workspace settings. Only a Super Admin\'s key can have it; give it only when an integration truly needs it.' }
};
const EXPIRY_DAYS = [90, 180, 365] as const;

// "Dec 2, 2026, 1:29 AM", the app's one date and time format
const when = (iso: string | null) => (iso ? friendlyDate(iso, true) : '');

function keyStatus(k: ApiKey): string {
  if (k.revoked_at) return 'Revoked';
  if (k.expires_at && new Date(k.expires_at).getTime() <= Date.now()) return 'Expired';
  if (k.replaced_by) return `Rotated, ends ${when(k.expires_at)}`;
  return k.expires_at ? `Expires ${friendlyDate(k.expires_at)}` : 'Never expires';
}

function keyTone(k: ApiKey): Tone {
  if (k.revoked_at) return 'off';
  if (k.expires_at && new Date(k.expires_at).getTime() <= Date.now()) return 'failed';
  return k.replaced_by ? 'pending' : 'on';
}

export function ApiKeySettings() {
  const { toast, me } = useApp();
  const [keys, setKeys] = useState<ApiKey[] | null>(null);
  const [users, setUsers] = useState<{ id: string; name: string }[]>([]);
  const [status, setStatus] = useState<'active' | 'all'>('active');
  const [error, setError] = useState<string | null>(null);
  const [created, setCreated] = useState<NewKey | null>(null);
  const [draft, setDraft] = useState<{ name: string; user_id: string; scopes: string[]; days: number } | null>(null);

  const load = useCallback(async () => {
    const res = await api<{ results: ApiKey[] }>('GET', `/v1/api-keys?status=${status}`);
    setKeys(res.results);
  }, [status]);

  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
  }, [load]);

  useEffect(() => {
    api<SearchResult>('QUERY', '/v1/objects/users/search', { limit: 200, properties: ['name', 'first_name', 'last_name', 'email'], sorts: [{ property: 'name', direction: 'asc' }] })
      .then((r) => setUsers(r.results.map((u) => ({ id: u.id, name: displayName(u.properties, u.id) }))))
      .catch(() => undefined);
  }, []);

  const userName = (id: string | null) => (id ? users.find((u) => u.id === id)?.name ?? id : null);

  async function run(fn: () => Promise<NewKey | void>, message?: string) {
    setError(null);
    try {
      const res = await fn();
      if (res) setCreated(res);
      if (message) toast(message);
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const newKey = () => setDraft({ name: '', user_id: me.user?.id ?? '', scopes: ['read'], days: 90 });

  return (
    <SettingsPage
      title="API keys"
      description={<>
        Keys let scripts and integrations use the API. Each key acts as its user and can never do more than that user; only Super Admins
        can hold the admin scope. Keys expire after 90, 180 or 365 days. Rotating a key gives a replacement and keeps the old one working for
        24 hours so integrations can switch over.
      </>}
      actions={!draft && <button className="btn primary" onClick={newKey}><Plus size={14} /> Create API key</button>}
    >
      {error && <div className="error">{error}</div>}
      {created && (
        <div className="callout success">
          <div className="callout-title">Key “{created.name}” created. Copy it now: it is never shown again.</div>
          <CopyField value={created.key} label="New API key" secret />
          <div className="actions"><button className="btn" onClick={() => setCreated(null)}>Done</button></div>
        </div>
      )}
      {draft && (
        <EditPanel
          title="New API key"
          onSubmit={() => run(async () => {
            const res = await api<NewKey>('POST', '/v1/api-keys', { name: draft.name, user_id: draft.user_id, scopes: draft.scopes, expires_in_days: draft.days });
            setDraft(null);
            return res;
          })}
          footer={<>
            <SaveHint missing={[!draft.name.trim() && 'a name', !draft.user_id && 'a user', draft.scopes.length === 0 && 'at least one scope']} />
            <button className="btn" type="button" onClick={() => setDraft(null)}>Cancel</button>
            <button className="btn primary" type="submit" disabled={!draft.name.trim() || !draft.user_id || draft.scopes.length === 0}>Create key</button>
          </>}
        >
          <div className="field-row">
            <label>Name<input value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} required maxLength={63} /></label>
            <label>
              User
              <Select value={draft.user_id} onChange={(v) => setDraft({ ...draft, user_id: v })}>
                <option value="">Choose a user</option>
                {users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
              </Select>
            </label>
            <label>
              Expires after
              <Select value={draft.days} onChange={(v) => setDraft({ ...draft, days: Number(v) })}>
                {EXPIRY_DAYS.map((d) => <option key={d} value={d}>{d} days</option>)}
              </Select>
            </label>
          </div>
          <fieldset className="scope-list">
            <legend>What this key can do</legend>
            {SCOPES.map((s) => (
              <label key={s} className={`check${s === 'admin' ? ' scope-admin' : ''}`}>
                <input
                  type="checkbox"
                  checked={draft.scopes.includes(s)}
                  onChange={(e) => setDraft({ ...draft, scopes: e.target.checked ? [...draft.scopes, s] : draft.scopes.filter((x) => x !== s) })}
                />
                <span className="scope-text">
                  <span className="scope-name">{SCOPE_TEXT[s].label}</span>
                  <span className="muted">{SCOPE_TEXT[s].hint}</span>
                </span>
              </label>
            ))}
          </fieldset>
        </EditPanel>
      )}
      <div className="settings-toolbar">
        <Select value={status} onChange={(v) => setStatus(v as 'active' | 'all')} aria-label="Which keys">
          <option value="active">Active keys</option>
          <option value="all">All keys</option>
        </Select>
      </div>
      {!keys && !error && <TableSkeleton rows={3} />}
      {keys && keys.length === 0 && (
        <EmptyState icon={<KeyRound size={18} />} title={status === 'active' ? 'No active keys' : 'No keys yet'} action={!draft && <button className="btn primary" onClick={newKey}>Create API key</button>}>
          Create a key to let a script or integration use the API as one of your users.
        </EmptyState>
      )}
      {keys && keys.length > 0 && (
        <div className="access-table">
          <table className="grid">
            <thead>
              <tr><th>Name</th><th>User</th><th>Scopes</th><th>Last used</th><th>Status</th><th /></tr>
            </thead>
            <tbody>
              {keys.map((k) => {
                const live = keyStatus(k).startsWith('Expires') || keyStatus(k) === 'Never expires';
                return (
                  <tr key={k.id}>
                    <td className="primary-cell">{k.name}<span className="sub">pcrm_{k.key_prefix}_…</span></td>
                    <td>{k.user_id ? <Link to={`/objects/users/${k.user_id}`}>{userName(k.user_id)}</Link> : <span className="muted">No user</span>}</td>
                    <td title={k.scopes.join(', ')}>{k.scopes.map((x) => SCOPE_TEXT[x as (typeof SCOPES)[number]]?.label ?? x).join(', ')}</td>
                    <td>{k.last_used_at ? <>{when(k.last_used_at)}{k.last_used_ip && <span className="sub">{k.last_used_ip}</span>}</> : <span className="muted">Never</span>}</td>
                    <td><StatusPill tone={keyTone(k)}>{keyStatus(k)}</StatusPill></td>
                    <td className="row-actions">
                      {live && (
                        <span className="row-actions-inner">
                          <button className="btn small ghost" title="Gives a replacement key; this one keeps working for 24 hours" onClick={() => {
                            if (!k.user_id) {
                              void alertDialog('This key has no user, and every key now needs one. Create a new key for the right user, switch your integration to it, then revoke this one.', { title: 'This key cannot be rotated' });
                              return;
                            }
                            run(() => api<NewKey>('POST', `/v1/api-keys/${k.id}/rotate`, {}), 'Key rotated; the old key works for 24 more hours');
                          }}>Rotate</button>
                          <button className="btn small ghost danger-text" onClick={async () => (await confirmDialog('It stops working immediately.', { title: `Revoke “${k.name}”?`, confirmLabel: 'Revoke', danger: true })) && run(() => api('DELETE', `/v1/api-keys/${k.id}`), 'Key revoked')}>Revoke</button>
                        </span>
                      )}
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
    </SettingsPage>
  );
}

interface SecurityEvent {
  id: string;
  occurred_at: string;
  event: string;
  actor: string;
  actor_name: string | null;
  user_id: string | null;
  user_name: string | null;
  ip: string | null;
  target_type: string | null;
  target_id: string | null;
  details: Record<string, unknown>;
}

const EVENT_LABELS: Record<string, string> = {
  sign_in: 'Signed in',
  'sign_in.failed': 'Sign-in refused',
  sign_out: 'Signed out',
  'session.revoked': 'Session ended',
  'api_key.created': 'API key created',
  'api_key.revoked': 'API key revoked',
  'api_key.rotated': 'API key rotated',
  'role.created': 'Role created',
  'role.updated': 'Role changed',
  'role.deleted': 'Role deleted',
  'role.object_permission': 'Role object access changed',
  'role.property_permission': 'Role property access changed',
  'property.access': 'Property access changed',
  'role.assigned': 'Role given',
  'role.unassigned': 'Role removed',
  'sharing_rule.created': 'Sharing rule created',
  'sharing_rule.updated': 'Sharing rule changed',
  'sharing_rule.deleted': 'Sharing rule deleted',
  'settings.updated': 'Settings changed',
  'system.update_requested': 'CRM update started',
  'system.maintenance': 'Weekly maintenance',
  'oauth.client_registered': 'App registered',
  'oauth.authorized': 'App connected',
  'oauth.denied': 'App connection denied',
  'oauth.revoked': 'App disconnected',
  'oauth.token_reuse': 'App token reused (chain revoked)',
  'oauth.app_blocked': 'App blocked',
  'oauth.app_unblocked': 'App unblocked',
  'calendar.connected': 'Calendar connected',
  'calendar.connect_failed': 'Calendar connection refused',
  'calendar.disconnected': 'Calendar disconnected',
  'payments.connected': 'Stripe account created',
  'payments.onboarding_link': 'Stripe setup opened',
  'payments.removed': 'Stripe removed',
  'webhook.endpoint_created': 'Webhook endpoint added',
  'webhook.endpoint_updated': 'Webhook endpoint changed',
  'webhook.endpoint_deleted': 'Webhook endpoint deleted',
  'webhook.secret_revealed': 'Webhook secret revealed',
  'webhook.secret_rotated': 'Webhook secret replaced',
  'webhook.subscription_created': 'Webhook subscription added',
  'webhook.subscription_updated': 'Webhook subscription changed',
  'webhook.subscription_deleted': 'Webhook subscription deleted',
  'webhook.endpoint_approved': 'Webhook endpoint approved',
  'webhook.subscription_approved': 'Webhook subscription approved',
  'webhook_source.created': 'Inbound webhook created',
  'webhook_source.updated': 'Inbound webhook changed',
  'webhook_source.deleted': 'Inbound webhook deleted',
  'api_key.failed': 'API key refused',
  'automation.published': 'Automation published',
  'automation.state_changed': 'Automation turned on or off',
  'automation.settings_changed': 'Automation settings changed',
  'automation.records_enrolled': 'Records enrolled in an automation',
  'automation.history_exported': 'Automation history exported',
  'break_glass.issued': 'Emergency sign-in link made',
  'break_glass.used': 'Emergency sign-in used',
  'sign_in_as.started': 'Signed in as someone else',
  'sign_in_as.ended': 'Back to own account',
  'calendar.service_changed': 'Organization calendar access changed',
  'connection.created': 'Connection created',
  'connection.updated': 'Connection changed',
  'connection.deleted': 'Connection deleted',
  'connection.secret_set': 'Connection secret saved',
  'contact.erased': 'Contact erased',
  'contact.exported': 'Contact data exported',
  'file.phi_changed': 'File PHI marking changed',
  'mailbox.autolog_changed': 'Email logging changed',
  'mailbox.linked': 'Mailbox connected for a user',
  'mailbox.unlinked': 'Mailbox disconnected for a user',
  'mailbox.settings_changed': 'Mailbox settings changed',
  'mailbox.shared_changed': 'Shared mailbox changed',
  'meetings.settings_changed': 'Meeting settings changed',
  'notification_email.settings_changed': 'Notification email settings changed',
  'outbound_domain.added': 'Allowed domain added',
  'outbound_domain.removed': 'Allowed domain removed',
  'view_script_domain.added': 'View script domain allowed',
  'view_script_domain.removed': 'View script domain removed',
  'vendor_agreement.confirmed': 'Agreement with a service confirmed',
  'vendor_agreement.withdrawn': 'Agreement with a service withdrawn',
  'zoom.settings_changed': 'Zoom settings changed',
  export: 'Records exported'
};

// An event code the list above does not know yet still reads as words: "automation.state_changed" becomes
// "Automation state changed" (the code itself stays on hover)
function eventLabel(code: string): string {
  if (EVENT_LABELS[code]) return EVENT_LABELS[code];
  const words = code.replace(/[._]+/g, ' ').trim();
  return words.charAt(0).toUpperCase() + words.slice(1);
}

// A detail key as words ("invite_new_users" reads "Invite new users")
const keyLabel = (k: string) => { const w = k.replace(/_+/g, ' ').trim(); return w.charAt(0).toUpperCase() + w.slice(1); };

// One detail value as short text: yes or no, lists joined, small objects as their own "key: value" pairs
function detailValue(v: unknown): string {
  if (v === null || v === undefined || v === '') return 'none';
  if (typeof v === 'boolean') return v ? 'yes' : 'no';
  if (Array.isArray(v)) return v.length ? v.map(detailValue).join(', ') : 'none';
  if (typeof v === 'object') {
    const entries = Object.entries(v as Record<string, unknown>);
    // permission maps such as {"read":true,"edit":false}: name what is on
    if (entries.length && entries.every(([, x]) => typeof x === 'boolean')) {
      const on = entries.filter(([, x]) => x).map(([k]) => keyLabel(k).toLowerCase());
      return on.length ? on.join(', ') : 'nothing';
    }
    return entries.map(([k, x]) => `${keyLabel(k).toLowerCase()} ${detailValue(x)}`).join('; ');
  }
  // timestamps such as expires_at read as dates in the app's format
  if (typeof v === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/.test(v)) return when(v);
  return String(v);
}

const EVENT_FILTERS: { value: string; label: string }[] = [
  { value: '', label: 'All events' },
  { value: 'sign_in', label: 'Sign-ins' },
  { value: 'sign_in.failed', label: 'Refused sign-ins' },
  { value: 'session', label: 'Ended sessions' },
  { value: 'api_key', label: 'API keys' },
  { value: 'role', label: 'Roles' },
  { value: 'sharing_rule', label: 'Sharing rules' },
  { value: 'settings', label: 'Settings' },
  { value: 'oauth', label: 'Connected apps' },
  { value: 'calendar', label: 'Calendars' },
  { value: 'automation', label: 'Automations' },
  { value: 'webhook', label: 'Webhooks' },
  { value: 'webhook_source', label: 'Inbound webhooks' },
  { value: 'connection', label: 'Connections' },
  { value: 'mailbox', label: 'Mailboxes' },
  { value: 'sign_in_as', label: 'Signing in as someone else' },
  { value: 'vendor_agreement', label: 'Outside service agreements' },
  { value: 'outbound_domain', label: 'Allowed domains' },
  { value: 'view_script_domain', label: 'View script domains' },
  { value: 'contact', label: 'Contact erasure and data exports' },
  { value: 'export', label: 'Exports' }
];

export function SecurityLog() {
  const [events, setEvents] = useState<SecurityEvent[]>([]);
  const [next, setNext] = useState<string | null>(null);
  // the picked kind of event lives in the URL (?event=), so a reload or a copied link keeps it
  const [params, setParams] = useSearchParams();
  const filter = params.get('event') ?? '';
  const setFilter = (v: string) => setParams((prev) => {
    const next = new URLSearchParams(prev);
    if (v) next.set('event', v);
    else next.delete('event');
    return next;
  }, { replace: true });
  const [error, setError] = useState<string | null>(null);
  const [loaded, setLoaded] = useState(false);

  const load = useCallback(async (before?: string) => {
    const q = new URLSearchParams({ limit: '50' });
    if (filter) q.set('event', filter);
    if (before) q.set('before', before);
    const res = await api<{ results: SecurityEvent[]; next: string | null }>('GET', `/v1/security-events?${q}`);
    setEvents((cur) => (before ? [...cur, ...res.results] : res.results));
    setNext(res.next);
    setLoaded(true);
  }, [filter]);

  useEffect(() => {
    load().catch((e) => setError((e as Error).message));
  }, [load]);

  // role ids in the log read as role names when the viewer may list roles (otherwise "Role 3")
  const [roleNames, setRoleNames] = useState<Map<string, string>>(new Map());
  useEffect(() => {
    api<{ results: { id: string; name: string }[] }>('GET', '/v1/roles')
      .then((r) => setRoleNames(new Map(r.results.map((x) => [String(x.id), x.name]))))
      .catch(() => undefined);
  }, []);

  // who did it: a person by name; the system, an API key or an app by a plain word, the raw actor on hover
  const who = (e: SecurityEvent) => {
    if (e.actor.startsWith('user:')) return e.actor_name ?? e.actor;
    if (e.actor === 'system' || e.actor.startsWith('system:')) return 'The CRM';
    if (e.actor.startsWith('key:') || e.actor.startsWith('api:')) return 'An API key';
    if (e.actor === 'public') return 'Someone not signed in';
    if (e.actor === 'cli') return 'The server command line';
    if (e.actor.startsWith('cli:')) return `${e.actor.slice(4)}, on the server`;
    return e.actor;
  };

  // what it was done to, as words: "Role: Standard", "User: Pat Lee"
  const target = (e: SecurityEvent): string | null => {
    if (!e.target_type) return null;
    const type = keyLabel(e.target_type);
    if (e.target_type === 'role' && e.target_id) return `${type}: ${roleNames.get(e.target_id) ?? e.target_id}`;
    if (e.target_type === 'user' && e.target_id && e.target_id === e.user_id && e.user_name) return `${type}: ${e.user_name}`;
    return e.target_id ? `${type}: ${e.target_id}` : type;
  };

  return (
    <SettingsPage
      className="wide security-log"
      title="Security log"
      description="Sign-ins, ended sessions, API keys, role and sharing changes, settings and exports. Entries cannot be edited or removed."
    >
      <div className="settings-toolbar">
        <Select value={filter} onChange={(v) => setFilter(v)} aria-label="Filter events">
          {EVENT_FILTERS.map((f) => <option key={f.value} value={f.value}>{f.label}</option>)}
        </Select>
      </div>
      {error && <div className="error">{error}</div>}
      {!loaded && !error && <TableSkeleton rows={6} />}
      {loaded && events.length === 0 && (
        <EmptyState
          icon={<ScrollText size={18} />}
          title="No events"
          action={filter ? <button className="btn" onClick={() => setFilter('')}>Show all events</button> : undefined}
        >
          {filter ? 'None of this kind yet. They will appear here as they happen.' : 'Sign-ins and admin changes show up here as they happen.'}
        </EmptyState>
      )}
      {events.length > 0 && (
        <div className="access-table">
          <table className="grid">
            <thead>
              <tr><th>When</th><th>Event</th><th>Done by</th><th>Affected user</th><th>Details</th><th>IP</th></tr>
            </thead>
            <tbody>
              {events.map((e) => {
                const t = target(e);
                const details = Object.entries(e.details ?? {});
                return (
                  <tr key={e.id}>
                    <td className="when-cell" title={e.occurred_at}>{when(e.occurred_at)}</td>
                    <td className="event-cell" title={e.event}>{eventLabel(e.event)}</td>
                    <td title={e.actor}>{who(e)}</td>
                    <td>{e.user_id ? <Link to={`/objects/users/${e.user_id}`}>{e.user_name ?? e.user_id}</Link> : ''}</td>
                    <td className="details-cell">
                      {(t || details.length > 0) && (
                        <ul className="detail-lines">
                          {t && <li>{t}</li>}
                          {details.map(([k, v]) => <li key={k}><span className="detail-key">{keyLabel(k)}:</span> {detailValue(v)}</li>)}
                        </ul>
                      )}
                      {details.length > 0 && (
                        <details className="raw-details">
                          <summary>Raw data</summary>
                          <pre>{JSON.stringify({ event: e.event, actor: e.actor, target_type: e.target_type, target_id: e.target_id, details: e.details }, null, 2)}</pre>
                        </details>
                      )}
                    </td>
                    <td className="mono">{e.ip ?? ''}</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {next && <div className="load-more"><button className="btn" onClick={() => load(next).catch((err) => setError((err as Error).message))}>Load more</button></div>}
    </SettingsPage>
  );
}
