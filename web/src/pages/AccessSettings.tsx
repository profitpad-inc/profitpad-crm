import { useCallback, useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { ChevronLeft, EllipsisVertical, Plus, ShieldCheck, Table2, Trash2, Users, X } from 'lucide-react';
import { API_BASE, api, can, type RolePermission, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { displayName } from '../lib/display';
import { primaryValue } from '../lib/multi-values';
import { UserAvatar } from '../components/UserAvatar';
import { SharingRules } from '../components/SharingRules';
import { EmptyState, SaveBar, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import { Menu } from '../components/ui';
import { confirmDialog } from '../components/confirm';
import { SaveHint } from '../components/SaveHint';
import { CreateUserModal, preloadCreateUser } from '../components/CreateUserModal';
import { CALENDAR_ERRORS } from './CalendarSettings';
import { useIsMobile } from '../lib/use-mobile';
import { useDirty } from '../lib/use-dirty';
import { useUrlSearch } from '../lib/use-url-search';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import '../settings-access.css';

// Admin pages for who can see what: users get roles (directly; team
// assignments made through the API are shown too), roles get object access
// (on the records they own, or on all records) and permissions for settings.

// can_read, can_edit and can_delete reach the records the role's users own;
// the *_all switches reach every record
interface ObjectPermission {
  object_type_id: string;
  can_read: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_delete: boolean;
  can_read_all: boolean;
  can_edit_all: boolean;
  can_delete_all: boolean;
}

// ids are bigints, which the API sends as strings
interface Role {
  id: string;
  name: string;
  description: string | null;
  is_admin: boolean;
  // what "records they own" means: owned by them, or by them or a teammate
  record_access: 'own' | 'team';
  knowledge_access: 'none' | 'read' | 'edit';
  // PHI files (migration 0176): contacts for regular roles, any for Super Admin roles
  phi_files: 'none' | 'contacts' | 'any';
  permissions: RolePermission[];
  object_permissions: ObjectPermission[];
  assignments: { id: string; user_id: string | null; team_id: string | null }[];
}

interface UserRow {
  id: string;
  name: string;
  email: string | null;
  deactivated: boolean;
  // the automation user (migration 0179): listed, never changed
  automation: boolean;
}

// GET /v1/users/connections: whether each user's mail and calendar reach the CRM; the details come with
// the Users or Roles permission
interface UserConnections {
  user_id: string;
  email: boolean;
  calendar: boolean;
  mailboxes?: { address: string; provider: 'google' | 'microsoft' | null; linked_id: string | null }[];
  calendars?: { id: string; provider: 'google' | 'microsoft'; email: string | null; status: string; via_service: boolean }[];
  linkable?: string[];
}
const CALENDAR_PROVIDER = { google: 'Google Calendar', microsoft: 'Outlook calendar' };

type PermissionKey = keyof Omit<ObjectPermission, 'object_type_id'>;

// the table's columns, grouped under Read, Create and edit, and Delete. Create and edit are one permission:
// can_create always follows can_edit (applyPermission), so it has no column of its own
const PERMISSION_GROUPS: { label: string; columns: { key: PermissionKey; label: string }[] }[] = [
  { label: 'Read', columns: [{ key: 'can_read', label: 'Own' }, { key: 'can_read_all', label: 'All' }] },
  { label: 'Create and edit', columns: [{ key: 'can_edit', label: 'Own' }, { key: 'can_edit_all', label: 'All' }] },
  { label: 'Delete', columns: [{ key: 'can_delete', label: 'Own' }, { key: 'can_delete_all', label: 'All' }] }
];
const PERMISSION_COLUMNS = PERMISSION_GROUPS.flatMap((g) => g.columns.map((c) => ({ ...c, group: g.label })));
const columnName = (c: { group: string; label: string }) => `${c.group} ${c.label === 'Own' ? 'own records' : 'all records'}`;

const NO_ACCESS = { can_read: false, can_create: false, can_edit: false, can_delete: false, can_read_all: false, can_edit_all: false, can_delete_all: false };

// Turning one switch on or off keeps the rest consistent (the API does the
// same): "all" includes "own", create follows edit, edit/delete include read, edit all and
// delete all include read all. Off works the other way round.
function applyPermission(cur: ObjectPermission, key: PermissionKey, value: boolean): ObjectPermission {
  const n = { ...cur, [key]: value };
  if (value) {
    if (key === 'can_edit_all') n.can_edit = true;
    if (key === 'can_delete_all') n.can_delete = true;
    if (n.can_edit_all || n.can_delete_all) n.can_read_all = true;
    if (n.can_read_all || n.can_edit || n.can_delete) n.can_read = true;
  } else {
    if (key === 'can_read') Object.assign(n, NO_ACCESS);
    if (key === 'can_read_all') Object.assign(n, { can_edit_all: false, can_delete_all: false });
    if (key === 'can_edit') n.can_edit_all = false;
    if (key === 'can_delete') n.can_delete_all = false;
  }
  n.can_create = n.can_edit;
  return n;
}

// Permissions besides objects, in the order shown
const ROLE_PERMISSIONS: { key: RolePermission; label: string; hint: string }[] = [
  { key: 'users', label: 'Users', hint: 'Add users, give and take roles, send invites, see sign-in history and sign people out. Adding and deactivating users also needs Create and edit on Users under Object access.' },
  { key: 'roles', label: 'Roles', hint: 'Create and change roles, their object access, permissions and sharing rules, and give roles to users.' },
  { key: 'properties', label: 'Properties', hint: 'Add, change and archive properties and dropdown choices, and manage option lists.' },
  { key: 'import', label: 'Import', hint: 'Import records from a spreadsheet, for objects the role can create.' },
  { key: 'export', label: 'Export', hint: 'Export records it can read to CSV or Excel.' },
  { key: 'integrations', label: 'Integrations', hint: 'Embed domains, webhooks, mailboxes, meetings, notification emails, payments, email settings, card scanner and address autocomplete. Sending email campaigns comes with Edit on Email campaigns under Object access, not with this.' },
  { key: 'api_keys', label: 'API keys', hint: 'Create, rotate and revoke API keys.' },
  { key: 'security_log', label: 'Security log', hint: 'See sign-ins, key and role changes, and exports.' },
  { key: 'owner_rotations', label: 'Owner rotations', hint: 'Create and change owner rotations (who gets new records, time off, boosts, shares, pause) and see their log and report. Connected apps such as Claude can be given this one.' },
  { key: 'views', label: 'Views', hint: 'Create, change, publish and archive custom views, and build them with Claude. Everyone opens the views their audience allows. A view runs with the access of whoever opens it, so give this only to people you trust with everyone\'s data.' },
  { key: 'dropdown_dates', label: 'Correct dropdown dates', hint: 'Correct when a dropdown was set to each value, such as the day a contact became a customer, on records the role can edit. Reports use the corrected dates. The Changes tab keeps what really happened and shows the correction. Connected apps such as Claude can be given this one.' }
];

// header checkbox that ticks or clears a whole column; shows a dash when only some rows are ticked
function ColumnCheck({ label, name, checked, partial, onChange }: { label: string; name?: string; checked: boolean; partial: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="column-check">
      <span className="column-check-label">{label}</span>
      <input
        type="checkbox"
        aria-label={`${name ?? label}: every object`}
        checked={checked}
        ref={(el) => { if (el) el.indeterminate = partial; }}
        onChange={(e) => onChange(e.target.checked)}
      />
    </label>
  );
}

const KNOWLEDGE_ACCESS: { value: Role['knowledge_access']; label: string }[] = [
  { value: 'none', label: 'No access' },
  { value: 'read', label: 'Read' },
  { value: 'edit', label: 'Read and edit (add, change, delete articles)' }
];

const RECORD_ACCESS: { value: Role['record_access']; label: string }[] = [
  { value: 'own', label: 'Records they own' },
  { value: 'team', label: 'Records they or their team own' }
];

function useAccessData() {
  const [roles, setRoles] = useState<Role[]>([]);
  const [users, setUsers] = useState<UserRow[]>([]);
  const [loaded, setLoaded] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reloadRoles = useCallback(async () => {
    const res = await api<{ results: Role[] }>('GET', '/v1/roles');
    setRoles(res.results);
    return res.results;
  }, []);

  const reloadUsers = useCallback(async () => {
    // everyone, not only the first page: the search below and the role pages need them all
    const all: SearchResult['results'] = [];
    let after: string | undefined;
    do {
      const r = await api<SearchResult>('QUERY', '/v1/objects/users/search', {
        limit: 200, after, count: 'none', properties: ['name', 'first_name', 'last_name', 'email', 'status', 'user_type'], sorts: [{ property: 'name', direction: 'asc' }]
      });
      all.push(...r.results);
      after = r.next ?? undefined;
    } while (after);
    setUsers(all.map((u) => ({
      id: u.id,
      name: displayName(u.properties, u.id),
      email: primaryValue(u.properties.email),
      deactivated: ([] as unknown[]).concat(u.properties.status ?? []).includes('deactivated'),
      automation: ([] as unknown[]).concat(u.properties.user_type ?? []).includes('automation')
    })));
  }, []);

  useEffect(() => {
    Promise.all([reloadRoles(), reloadUsers()])
      .catch((err) => setError((err as Error).message))
      .finally(() => setLoaded(true));
  }, [reloadRoles, reloadUsers]);

  return { roles, users, loaded, error, setError, reloadRoles, reloadUsers };
}

// rows drawn at first, and with each Show more
const USERS_SHOWN = 100;

export function UserSettings() {
  const { me, toast } = useApp();
  const { roles, users, loaded, error, setError, reloadRoles, reloadUsers } = useAccessData();
  // Active or Deactivated lives in the URL (?show=deactivated), so a reload or a copied link keeps it
  const [params, setParams] = useSearchParams();
  const show: 'active' | 'deactivated' = params.get('show') === 'deactivated' ? 'deactivated' : 'active';
  const setShow = (v: 'active' | 'deactivated') => setParams((prev) => {
    const n = new URLSearchParams(prev);
    if (v === 'deactivated') n.set('show', v);
    else n.delete('show');
    return n;
  }, { replace: true });
  const [creating, setCreating] = useState(false);
  const isMobile = useIsMobile();
  // the sandbox: connecting mailboxes and calendars, and "Sign in as", are greyed
  const locked = useSandbox();
  const lockedTitle = locked ? SANDBOX_LOCKED : undefined;
  const [search, setSearch] = useUrlSearch();
  const words = search.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const ofStatus = users.filter((u) => (show === 'active') === !u.deactivated);
  const found = ofStatus.filter((u) => words.every((w) => `${u.name} ${u.email ?? ''}`.toLowerCase().includes(w)));
  const [limit, setLimit] = useState(USERS_SHOWN);
  useEffect(() => setLimit(USERS_SHOWN), [show, search]);
  const shown = found.slice(0, limit);
  // giving roles (and so adding users): the Users or Roles permission; invites,
  // deactivating and sign-outs: Users. Super Admin roles, and the roles of a
  // Super Admin, stay with Super Admins (the API checks all of this again).
  const canAssign = can(me, 'users') || can(me, 'roles');
  const canManage = can(me, 'users');
  // email and calendar for each user; Super Admins can connect them for someone else
  const [connections, setConnections] = useState<Map<string, UserConnections> | null>(null);
  const [canConnect, setCanConnect] = useState(false);
  const [calendarConfig, setCalendarConfig] = useState<{ google: boolean; microsoft: boolean }>({ google: false, microsoft: false });
  const [notice, setNotice] = useState<string | null>(null);
  const reloadConnections = useCallback(async () => {
    const r = await api<{ results: UserConnections[]; can_connect: boolean }>('GET', '/v1/users/connections');
    setConnections(new Map(r.results.map((c) => [c.user_id, c])));
    setCanConnect(r.can_connect);
  }, []);
  useEffect(() => {
    reloadConnections().catch(() => setConnections(null));
    api<{ google: boolean; microsoft: boolean }>('GET', '/v1/calendar/config').then(setCalendarConfig).catch(() => undefined);
  }, [reloadConnections]);
  // back from connecting a calendar for someone (the provider round trip), shown once
  const navigate = useNavigate();
  useEffect(() => {
    const failed = params.get('calendar_error');
    if (params.get('calendar') === 'connected') toast('Calendar connected');
    else if (failed) setNotice([CALENDAR_ERRORS[failed] ?? CALENDAR_ERRORS.failed, params.get('calendar_detail')].filter(Boolean).join(' '));
    if (params.has('calendar') || failed) navigate('/settings/users', { replace: true });
  }, [params, navigate, toast]);
  // the roles are here already, so the form does not ask for them again
  useEffect(() => { if (canAssign && loaded) preloadCreateUser(roles); }, [canAssign, loaded, roles]);
  // the sign-in options this CRM has set up, named in the description
  const [signIn, setSignIn] = useState('Google or Microsoft');
  useEffect(() => {
    api<{ google?: boolean; microsoft?: boolean }>('GET', '/v1/auth/config', undefined, null)
      .then((c) => {
        if (c.google && !c.microsoft) setSignIn('Google');
        else if (c.microsoft && !c.google) setSignIn('Microsoft');
      })
      .catch(() => undefined);
  }, []);

  async function run(fn: () => Promise<unknown>) {
    setError(null);
    try {
      await fn();
      await reloadRoles();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  const rolesOf = (userId: string) =>
    roles.flatMap((r) => r.assignments.filter((a) => a.user_id === userId).map((a) => ({ role: r, assignmentId: a.id })));

  // "Sign in as": Super Admins, on another active user who is not a Super Admin
  // (the API checks all of this again; same rule as the user record's menu)
  async function signInAs(u: UserRow) {
    if (!(await confirmDialog('Until you go back to your own account you will see and do everything as them, with their permissions, and every change is recorded as theirs.', { title: `Sign in as ${u.name}?`, confirmLabel: 'Sign in as them' }))) return;
    try {
      await api('POST', `/v1/users/${u.id}/sign-in-as`);
      // a full load, so the menu, objects and views are theirs
      window.location.assign('/');
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // an email from the system sender (Settings → Notification emails) asking them to sign in
  async function sendInvite(u: UserRow) {
    if (!(await confirmDialog(`They get an email at ${u.email} asking them to sign in.`, { title: `Send ${u.name} an invite?`, confirmLabel: 'Send invite' }))) return;
    setError(null);
    try {
      const r = await api<{ to: string }>('POST', `/v1/users/${u.id}/invite`);
      toast(`Invite on its way to ${r.to}.`);
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // the user's own address, reached through the organization's mailbox service account
  async function linkMailbox(u: UserRow, address: string) {
    if (!(await confirmDialog(`The CRM reaches ${address} through the organization's mailbox service account, as if ${u.name} had signed in with it: they can send from it, their email is logged by their setting, and their calendar is checked when Settings > Meetings has calendars on.`, { title: `Connect ${address}?`, confirmLabel: 'Connect' }))) return;
    await connectionChange(() => api('POST', `/v1/users/${u.id}/linked-mailboxes`, { address }), 'Connected');
  }

  async function connectCalendar(u: UserRow, provider: 'google' | 'microsoft') {
    if (!(await confirmDialog(`You go to ${provider === 'google' ? 'Google' : 'Microsoft'} next. Sign in there with ${u.name}'s account (not yours) and allow calendar access; the calendar is then connected for them.`, { title: `Connect a calendar for ${u.name}?`, confirmLabel: 'Continue' }))) return;
    window.location.href = `${API_BASE}/v1/calendar/${provider}/connect?for=${encodeURIComponent(u.id)}`;
  }

  async function removeConnection(u: UserRow, what: string, path: string) {
    if (!(await confirmDialog(`${u.name} can connect it again, or you can.`, { title: `Remove ${what}?`, confirmLabel: 'Remove', danger: true }))) return;
    await connectionChange(() => api('DELETE', path), 'Removed');
  }

  async function connectionChange(fn: () => Promise<unknown>, message: string) {
    setError(null);
    try {
      await fn();
      toast(message);
      await reloadConnections();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  async function setStatus(u: UserRow, status: 'active' | 'deactivated') {
    if (status === 'deactivated' && !(await confirmDialog('They are signed out everywhere, can no longer sign in, and API keys linked to them stop working.', { title: `Deactivate ${u.name}?`, confirmLabel: 'Deactivate', danger: true }))) return;
    setError(null);
    try {
      await api('PATCH', `/v1/objects/users/${u.id}`, { properties: { status: [status] } });
      await reloadUsers();
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // one user: a table row, or on phones a card like the record tables (name and actions, then label and value)
  function userRow(u: UserRow) {
    // the automation user (migration 0179): listed, never changed
    if (u.automation) {
      const autoName = (
        <span className="person">
          <UserAvatar userId={u.id} name={u.name} className="person-avatar" />
          <Link to={`/objects/users/${u.id}`}>{u.name}</Link>
          <StatusPill tone="info">Automation</StatusPill>
        </span>
      );
      const note = <span className="muted small">No roles: each automation acts only with its own scopes. It cannot sign in or be changed.</span>;
      if (isMobile) {
        return (
          <li key={u.id} className="user-card">
            <div className="user-card-head">{autoName}</div>
            <div className="user-card-field"><span className="user-card-label">Roles</span><span className="user-card-value">{note}</span></div>
          </li>
        );
      }
      return (
        <tr key={u.id}>
          <td className="primary-cell">{autoName}</td>
          <td><span className="muted">No email</span></td>
          <td><StatusPill tone="on">Active</StatusPill></td>
          <td />
          <td colSpan={2} className="wrap">{note}</td>
        </tr>
      );
    }
    const assigned = rolesOf(u.id);
    const userIsSuperAdmin = assigned.some((a) => a.role.is_admin);
    const canChange = (roleIsAdmin: boolean) => canAssign && (me.is_admin || (!roleIsAdmin && !userIsSuperAdmin));
    const available = roles.filter((r) => canChange(r.is_admin) && !assigned.some((a) => a.role.id === r.id));
    const isMe = me.user?.id === u.id;
    const canSignInAs = me.is_admin && !me.signed_in_as_by && !isMe && !u.deactivated && !userIsSuperAdmin;
    const canSetStatus = canManage && !isMe && (me.is_admin || !userIsSuperAdmin);
    const canInvite = canManage && !u.deactivated && !!u.email;
    const conn = connections?.get(u.id);
    const linkable = canConnect && !u.deactivated ? conn?.linkable ?? [] : [];
    const linked = canConnect ? (conn?.mailboxes ?? []).filter((m) => m.linked_id) : [];
    const ownCalendars = canConnect ? (conn?.calendars ?? []).filter((c) => !c.via_service) : [];
    const calendarProviders = canConnect && !isMe && !u.deactivated ? (['google', 'microsoft'] as const).filter((p) => calendarConfig[p]) : [];
    const connectItems = linkable.length + linked.length + ownCalendars.length + calendarProviders.length > 0;
    const name = (
      <span className="person">
        <UserAvatar userId={u.id} name={u.name} className="person-avatar" />
        <Link to={`/objects/users/${u.id}`}>{u.name}</Link>
        {isMe && <span className="muted small">You</span>}
      </span>
    );
    const email = u.email ?? <span className="muted">No email</span>;
    const status = u.deactivated ? <StatusPill tone="off">Deactivated</StatusPill> : <StatusPill tone="on">Active</StatusPill>;
    const connected = (
      <>
        {conn && !u.deactivated && (
          <span className="connection-pills">
            <span title={conn.mailboxes?.length ? conn.mailboxes.map((m) => `${m.address}${m.provider ? '' : ' (no mailbox service account for this domain)'}${m.linked_id ? ', connected by an admin' : ''}`).join('\n') : conn.email ? undefined : 'Not connected: they have not signed in with Google or Microsoft in a domain set up in Settings > Mailboxes'}>
              <StatusPill tone={conn.email ? 'on' : 'off'}>{conn.email ? 'Email' : 'No email'}</StatusPill>
            </span>
            <span title={conn.calendars?.length ? conn.calendars.map((c) => `${c.email ?? CALENDAR_PROVIDER[c.provider]}${c.via_service ? ' (through the organization)' : ''}${c.status !== 'active' ? `, ${c.status.replace(/_/g, ' ')}` : ''}`).join('\n') : conn.calendar ? undefined : 'No connected calendar'}>
              <StatusPill tone={conn.calendar ? 'on' : conn.calendars?.length ? 'warn' : 'off'}>{conn.calendar ? 'Calendar' : 'No calendar'}</StatusPill>
            </span>
          </span>
        )}
      </>
    );
    const roleChips = (
      <div className="role-chips">
        {assigned.length === 0 && <span className="muted small">No role</span>}
        {assigned.map(({ role, assignmentId }) => (
          <span key={assignmentId} className={`role-chip${role.is_admin ? ' admin' : ''}`}>
            {role.name}
            {canChange(role.is_admin) && (
              <button
                className="icon-btn"
                aria-label={`Remove ${role.name}`}
                onClick={async () => {
                  // a removed role takes its access away at once, so ask first (one stray click on the x used to do it)
                  if (!(await confirmDialog(`${u.name} loses the access this role gives them. You can add it again from the row menu.`, { title: `Remove ${role.name} from ${u.name}?`, confirmLabel: 'Remove role', danger: true }))) return;
                  run(() => api('DELETE', `/v1/roles/${role.id}/assignments/${assignmentId}`));
                }}
              >
                <X size={12} />
              </button>
            )}
          </span>
        ))}
      </div>
    );
    const actions = (
      <>
        {(available.length > 0 || canSignInAs || canInvite || canSetStatus || connectItems) && (
          <Menu
            align="right"
            trigger={(toggle) => (
              <button className="icon-btn" onClick={toggle} aria-label={`Actions for ${u.name}`}>
                <EllipsisVertical size={16} />
              </button>
            )}
          >
            {(close) => (
              <>
                {available.length > 0 && (
                  <>
                    <div className="menu-label">Add role</div>
                    {available.map((r) => (
                      <button key={r.id} onClick={() => { close(); run(() => api('POST', `/v1/roles/${r.id}/assignments`, { user_id: u.id })); }}>
                        <Plus size={14} /> {r.name}
                      </button>
                    ))}
                    {(canSignInAs || canInvite || canSetStatus || connectItems) && <div className="menu-sep" />}
                  </>
                )}
                {connectItems && (
                  <>
                    <div className="menu-label">Email and calendar</div>
                    {linkable.map((a) => (
                      <button key={a} disabled={locked} title={lockedTitle} onClick={() => { close(); linkMailbox(u, a); }}><Plus size={14} /> Connect {a} through the organization</button>
                    ))}
                    {calendarProviders.map((p) => (
                      <button key={p} disabled={locked} title={lockedTitle} onClick={() => { close(); connectCalendar(u, p); }}><Plus size={14} /> Connect {p === 'microsoft' ? 'an' : 'a'} {CALENDAR_PROVIDER[p]} for them</button>
                    ))}
                    {linked.map((m) => (
                      <button key={m.address} className="danger" onClick={() => { close(); removeConnection(u, m.address, `/v1/users/${u.id}/linked-mailboxes/${m.linked_id}`); }}>Remove {m.address}</button>
                    ))}
                    {ownCalendars.map((c) => (
                      <button key={c.id} className="danger" onClick={() => { close(); removeConnection(u, `the calendar ${c.email ?? CALENDAR_PROVIDER[c.provider]}`, `/v1/users/${u.id}/calendar-connections/${c.id}`); }}>Remove calendar {c.email ?? CALENDAR_PROVIDER[c.provider]}</button>
                    ))}
                    {(canSignInAs || canInvite || canSetStatus) && <div className="menu-sep" />}
                  </>
                )}
                {canSignInAs && <button disabled={locked} title={lockedTitle} onClick={() => { close(); signInAs(u); }}>Sign in as {u.name}</button>}
                {canInvite && <button onClick={() => { close(); sendInvite(u); }}>Send invite</button>}
                {/* the one destructive item sits apart from the harmless ones above it */}
                {canSetStatus && (canSignInAs || canInvite) && <div className="menu-sep" />}
                {canSetStatus && (u.deactivated
                  ? <button onClick={() => { close(); setStatus(u, 'active'); }}>Reactivate</button>
                  : <button className="danger" onClick={() => { close(); setStatus(u, 'deactivated'); }}>Deactivate</button>)}
              </>
            )}
          </Menu>
        )}
      </>
    );
    if (isMobile) {
      return (
        <li key={u.id} className="user-card">
          <div className="user-card-head">{name}<span className="user-card-actions">{actions}</span></div>
          <div className="user-card-field"><span className="user-card-label">Email</span><span className="user-card-value">{email}</span></div>
          <div className="user-card-field"><span className="user-card-label">Status</span><span className="user-card-value">{status}</span></div>
          {conn && !u.deactivated && <div className="user-card-field"><span className="user-card-label">Connected</span><span className="user-card-value">{connected}</span></div>}
          <div className="user-card-field"><span className="user-card-label">Roles</span><span className="user-card-value">{roleChips}</span></div>
        </li>
      );
    }
    return (
      <tr key={u.id}>
        <td className="primary-cell">{name}</td>
        <td>{email}</td>
        <td>{status}</td>
        <td>{connected}</td>
        <td className="roles-cell">{roleChips}</td>
        <td className="row-actions">{actions}</td>
      </tr>
    );
  }

  return (
    <SettingsPage
      title="Users"
      description={<>
        People sign in with {signIn} when their email matches a user here whose Status is not Deactivated. What
        they can see comes from their roles; a user with no role sees nothing.
      </>}
      actions={<>
        <Link className="btn" to="/objects/users"><Table2 size={14} /> View table</Link>
        {canAssign && <button className="btn primary" onClick={() => setCreating(true)}><Plus size={14} /> Create user</button>}
      </>}
    >
      {loaded && users.length > 0 && (
        <div className="settings-toolbar">
          <div className="segmented" role="group" aria-label="Which users">
            <button type="button" aria-pressed={show === 'active'} onClick={() => setShow('active')}>Active</button>
            <button type="button" aria-pressed={show === 'deactivated'} onClick={() => setShow('deactivated')}>Deactivated</button>
          </div>
          <input type="search" placeholder="Search name or email" value={search} onChange={(e) => setSearch(e.target.value)} aria-label="Search users" />
        </div>
      )}
      {error && <div className="error">{error}</div>}
      {notice && <div className="error">{notice}</div>}
      {!loaded && <TableSkeleton rows={4} />}
      {loaded && users.length === 0 && (
        <EmptyState icon={<Users size={18} />} title="No users yet" action={canAssign ? <button className="btn primary" onClick={() => setCreating(true)}>Create user</button> : undefined}>
          Create a user record with someone's email so they can sign in.
        </EmptyState>
      )}
      {loaded && ofStatus.length > 0 && found.length === 0 && (
        <EmptyState icon={<Users size={18} />} title="No matching users">Nobody here has that name or email.</EmptyState>
      )}
      {loaded && users.length > 0 && ofStatus.length === 0 && (
        <EmptyState icon={<Users size={18} />} title={show === 'active' ? 'No active users' : 'No deactivated users'}>
          {show === 'active' ? 'Everyone here is deactivated. Reactivate someone from Deactivated, or create a user.' : 'Users you deactivate will appear here.'}
        </EmptyState>
      )}
      {loaded && shown.length > 0 && (
        <div className="access-table pin-ends">
          {isMobile ? (
            <ul className="user-cards">{shown.map(userRow)}</ul>
          ) : (
            <table className="grid">
              <thead>
                <tr><th>Name</th><th>Email</th><th>Status</th><th>Connected</th><th>Roles</th><th aria-label="Actions" /></tr>
              </thead>
              <tbody>{shown.map(userRow)}</tbody>
            </table>
          )}
        </div>
      )}
      {loaded && found.length > USERS_SHOWN && (
        <div className="actions">
          <span className="muted">Showing {shown.length.toLocaleString()} of {found.length.toLocaleString()}</span>
          {shown.length < found.length && <button className="btn" onClick={() => setLimit((n) => n + USERS_SHOWN)}>Show more</button>}
        </div>
      )}
      {creating && (
        <CreateUserModal
          onClose={() => setCreating(false)}
          onCreated={async () => {
            setCreating(false);
            toast('User created');
            await Promise.all([reloadUsers(), reloadRoles()]).catch((err) => setError((err as Error).message));
          }}
        />
      )}
    </SettingsPage>
  );
}

type RoleDraft = Pick<Role, 'name' | 'is_admin' | 'record_access' | 'knowledge_access' | 'permissions' | 'phi_files'> & { description: string };
const EMPTY_DRAFT: RoleDraft = { name: '', description: '', is_admin: false, record_access: 'own', knowledge_access: 'read', permissions: [], phi_files: 'none' };
const draftOf = (r: Role): RoleDraft => ({
  name: r.name, description: r.description ?? '', is_admin: r.is_admin, record_access: r.record_access, knowledge_access: r.knowledge_access, permissions: r.permissions ?? [], phi_files: r.phi_files ?? 'none'
});
const samePermissions = (a: RolePermission[], b: RolePermission[]) => a.length === b.length && a.every((x) => b.includes(x));
const sameAccess = (a: ObjectPermission, b: ObjectPermission) => (Object.keys(NO_ACCESS) as PermissionKey[]).every((k) => a[k] === b[k]);

export function RoleSettings() {
  const { me, objects: allObjects } = useApp();
  // Views follow the Views permission below, not object access
  const objects = allObjects.filter((o) => o.api_name !== 'views');
  const { roles, users, loaded, error, setError, reloadRoles } = useAccessData();
  const [selected, setSelected] = useState<string | null>(null);
  const [draft, setDraft] = useState<RoleDraft>(EMPTY_DRAFT);
  // object access changed but not saved yet, by object type id: saved with the rest of the role
  const [accessEdits, setAccessEdits] = useState<Record<string, ObjectPermission>>({});
  const [saving, setSaving] = useState(false);
  // the open role lives in the URL (?role=), so coming back to the page opens it again
  const [params, setParams] = useSearchParams();
  const askedRole = params.get('role');
  const opened = useRef(false);
  const [message, setMessage] = useState<string | null>(null);
  // phones: the roles are cards like the record tables; picking one opens it in place of the list
  const isMobile = useIsMobile();

  const role = selected && selected !== 'new' ? roles.find((r) => r.id === selected) ?? null : null;
  // Super Admin roles are changed by Super Admins only (the API refuses others)
  const locked = !!role?.is_admin && !me.is_admin;

  const savedAccess = (objectTypeId: string): ObjectPermission =>
    role?.object_permissions.find((p) => p.object_type_id === objectTypeId) ?? { object_type_id: objectTypeId, ...NO_ACCESS };
  const permissionOf = (objectTypeId: string): ObjectPermission => accessEdits[objectTypeId] ?? savedAccess(objectTypeId);
  // Super Admin roles use every object, so they get no rows of their own
  const accessChanges = draft.is_admin ? [] : objects.filter((o) => !sameAccess(permissionOf(o.object_type_id), savedAccess(o.object_type_id)));

  // unsaved changes to the role (sharing rules save on their own)
  const dirty = selected === 'new'
    ? draft.name.trim() !== '' || draft.description.trim() !== '' || draft.is_admin || draft.permissions.length > 0
      || accessChanges.length > 0
    : !!role && (detailsDirty(role) || accessChanges.length > 0);
  // only registers it, so leaving the page asks first (UnsavedGuard); the page starts out clean
  useDirty(dirty);

  function detailsDirty(role: Role) {
    return draft.name !== role.name || draft.description !== (role.description ?? '') || draft.is_admin !== role.is_admin || draft.record_access !== role.record_access
      || draft.knowledge_access !== role.knowledge_access || draft.phi_files !== (role.phi_files ?? 'none') || !samePermissions(draft.permissions, role.permissions ?? []);
  }

  // id is a role id or 'new'
  async function pick(id: string | null, list = roles) {
    if (id !== selected && dirty && !(await confirmDialog('Your unsaved changes to this role are lost.', { title: 'Discard changes?', confirmLabel: 'Discard', danger: true }))) return;
    if (id === null) { setSelected(null); setMessage(null); setError(null); return; }
    load(id, list);
  }

  function load(id: string, list = roles) {
    setSelected(id);
    setMessage(null);
    setError(null);
    const r = list.find((x) => x.id === id);
    setDraft(r ? draftOf(r) : EMPTY_DRAFT);
    setAccessEdits({});
  }

  // the URL follows the open role. Before the effect that opens the first one, so it never clears the role asked for
  const openId = role?.id ?? null;
  useEffect(() => {
    if (!opened.current || askedRole === openId) return;
    setParams((prev) => {
      const n = new URLSearchParams(prev);
      if (openId) n.set('role', openId);
      else n.delete('role');
      return n;
    }, { replace: true });
  }, [askedRole, openId, setParams]);

  useEffect(() => {
    if (!loaded) return;
    const asked = opened.current ? undefined : roles.find((r) => r.id === askedRole);
    opened.current = true;
    if (asked) load(asked.id);
    else if (selected === null && roles.length && !isMobile) load(roles[0].id);
  }, [loaded, roles, isMobile]); // eslint-disable-line react-hooks/exhaustive-deps

  async function run(fn: () => Promise<unknown>, done?: string) {
    setError(null);
    setMessage(null);
    try {
      const result = await fn();
      await reloadRoles();
      if (done) setMessage(done);
      return result;
    } catch (err) {
      setError((err as Error).message);
      return undefined;
    }
  }

  async function save(e?: FormEvent) {
    e?.preventDefault();
    if (!dirty || saving) return;
    const body = {
      name: draft.name.trim(), description: draft.description.trim() || null, is_admin: draft.is_admin, record_access: draft.record_access,
      knowledge_access: draft.knowledge_access, permissions: draft.permissions,
      // only Super Admins may change it; the API refuses anyone else
      ...(me.is_admin ? { phi_files: draft.phi_files } : {})
    };
    if (!body.name) return setError('A role needs a name.');
    const isNew = selected === 'new';
    const access = accessChanges.map((o) => ({ o, next: permissionOf(o.object_type_id) }));
    setSaving(true);
    let failed: string[] = [];
    const done = (await run(async () => {
      const saved = isNew ? await api<Role>('POST', '/v1/roles', body) : role!;
      if (!isNew && detailsDirty(saved)) await api('PATCH', `/v1/roles/${saved.id}`, body);
      // the details are saved from here on, so a failed row is reported on its own and stays unsaved
      const rows = await Promise.allSettled(access.map(({ o, next }) => putPermission(saved.id, o.api_name, next)));
      failed = access.filter((_, i) => rows[i].status === 'rejected').map(({ o }) => o.label_plural);
      const kept = access.filter((_, i) => rows[i].status === 'fulfilled');
      return { saved, kept };
    })) as { saved: Role; kept: typeof access } | undefined;
    setSaving(false);
    if (!done) return;
    // drops what was saved, not a switch changed again in the meantime
    setAccessEdits((cur) => Object.fromEntries(Object.entries(cur).filter(([id, p]) => !done.kept.some(({ next }) => next === p && next.object_type_id === id))));
    if (isNew) {
      setSelected(done.saved.id);
      setDraft(draftOf(done.saved));
    }
    if (failed.length) setError(`The role was saved, but its access to these objects was not: ${failed.join(', ')}. Save again to retry.`);
    else setMessage(!isNew ? 'Saved.' : draft.is_admin || access.length ? 'Role created.' : 'Role created. Now choose which objects it can use.');
  }

  async function remove() {
    if (!role || !(await confirmDialog('Its users lose the access it gave them.', { title: `Delete the role "${role.name}"?`, confirmLabel: 'Delete', danger: true }))) return;
    const list = (await run(() => api('DELETE', `/v1/roles/${role.id}`).then(reloadRoles))) as Role[] | undefined;
    if (list) {
      setSelected(null);
      if (list.length && !isMobile) load(list[0].id, list);
    }
  }

  function putPermission(roleId: string, apiName: string, next: ObjectPermission) {
    const { object_type_id: _, ...body } = next;
    return api('PUT', `/v1/roles/${roleId}/object-permissions/${apiName}`, body);
  }

  function setPermission(objectTypeId: string, key: PermissionKey, value: boolean) {
    setMessage(null);
    setAccessEdits((cur) => ({ ...cur, [objectTypeId]: applyPermission(cur[objectTypeId] ?? savedAccess(objectTypeId), key, value) }));
  }

  // ticks or clears one column for every object
  function setColumn(key: PermissionKey, value: boolean) {
    setMessage(null);
    setAccessEdits(Object.fromEntries(objects.map((o) => [o.object_type_id, applyPermission(permissionOf(o.object_type_id), key, value)])));
  }

  const members = role
    ? role.assignments.map((a) => ({ id: a.id, name: a.user_id ? users.find((u) => u.id === a.user_id)?.name ?? `User ${a.user_id}` : `Team ${a.team_id}` }))
    : [];
  const accessLabel = (r: Role) => (r.is_admin ? 'Super Admin' : r.description || `${r.object_permissions.filter((x) => x.can_read).length} objects`);
  // a column's header switch: turns the column on or off for every object
  function columnState(key: PermissionKey) {
    const ticked = objects.filter((o) => permissionOf(o.object_type_id)[key]).length;
    return { checked: objects.length > 0 && ticked === objects.length, partial: ticked > 0 && ticked < objects.length };
  }
  function columnHead(column: { key: PermissionKey; label: string; group: string }) {
    return (
      <th key={column.key} className="cell-check">
        <ColumnCheck
          label={column.label}
          name={columnName(column)}
          {...columnState(column.key)}
          onChange={(v) => setColumn(column.key, v)}
        />
      </th>
    );
  }
  // one card per object on narrow screens: each permission is a row of its Own and All switches, the first card
  // sets every object at once like the table's header switches
  function accessCard(key: string, title: string, switchFor: (c: (typeof PERMISSION_COLUMNS)[number]) => ReactNode) {
    return (
      <li key={key} className="access-card">
        <div className="access-card-title">{title}</div>
        {PERMISSION_GROUPS.map((g) => (
          <div key={g.label} className="access-card-row">
            <span className="access-card-label">{g.label}</span>
            {PERMISSION_COLUMNS.filter((c) => c.group === g.label).map((c) => (
              <label key={c.key} className="check">{switchFor(c)}{c.label}</label>
            ))}
          </div>
        ))}
      </li>
    );
  }
  const togglePermission = (key: RolePermission, on: boolean) =>
    setDraft({ ...draft, permissions: on ? [...draft.permissions.filter((x) => x !== key), key] : draft.permissions.filter((x) => x !== key) });

  return (
    <SettingsPage
      className="wide"
      title="Roles"
      description={<>
        A role decides which objects its users can read, create, edit and delete (on the records they own, or on all records), and
        which settings they can manage. Someone with several roles gets the most permissive combination. Assign roles on
        the <Link to="/settings/users">Users</Link> page.
      </>}
      actions={<button className="btn primary" onClick={() => pick('new')}><Plus size={14} /> Create role</button>}
    >
      {!loaded ? <TableSkeleton rows={4} /> : (
        <div className="roles-layout">
          {isMobile && selected === null && (
            <ul className="access-table role-cards" aria-label="Roles">
              {roles.map((r) => (
                <li key={r.id}>
                  <button type="button" className="role-card" onClick={() => pick(r.id)}>
                    <span className="role-card-title">{r.name}</span>
                    <span className="role-card-field"><span className="role-card-label">Access</span><span className="role-card-value">{accessLabel(r)}</span></span>
                    <span className="role-card-field"><span className="role-card-label">Users</span><span className="role-card-value">{r.assignments.length}</span></span>
                  </button>
                </li>
              ))}
              {roles.length === 0 && <li className="muted small role-cards-empty">No roles yet.</li>}
            </ul>
          )}
          {isMobile && selected !== null && (
            <button type="button" className="btn role-back" onClick={() => pick(null)}><ChevronLeft size={14} /> All roles</button>
          )}
          {!isMobile && <div className="role-list" role="list" aria-label="Roles">
            {roles.map((r) => (
              <button key={r.id} role="listitem" className={selected === r.id ? 'active' : ''} onClick={() => pick(r.id)} aria-current={selected === r.id}>
                {r.name}
                <span>{accessLabel(r)}</span>
              </button>
            ))}
            {selected === 'new' && <button role="listitem" className="active" aria-current>New role<span>Not saved yet</span></button>}
            {roles.length === 0 && selected !== 'new' && <span className="muted small">No roles yet.</span>}
          </div>}

          <div className="role-editor">
            {error && <div className="error">{error}</div>}
            {!role && selected !== 'new' && !isMobile && (
              <EmptyState icon={<ShieldCheck size={18} />} title="No role chosen" action={<button className="btn primary" onClick={() => pick('new')}>Create role</button>}>
                Pick a role on the left, or create one.
              </EmptyState>
            )}
            {(role || selected === 'new') && (
              <SettingsSection title={selected === 'new' ? 'New role' : 'Details'}>
                {locked && <div className="callout">Only Super Admins can change Super Admin roles.</div>}
                <form className="role-form" onSubmit={save}>
                  <fieldset disabled={locked} className="plain-fieldset">
                    <label className="field">
                      <span>Name</span>
                      <input value={draft.name} maxLength={63} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
                    </label>
                    <label className="field">
                      <span>Description</span>
                      <input value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
                    </label>
                    {me.is_admin && (
                      <label className="check">
                        <input type="checkbox" checked={draft.is_admin} onChange={(e) => setDraft({ ...draft, is_admin: e.target.checked, phi_files: 'none' })} />
                        Super Admin: full access to every object, record and setting
                      </label>
                    )}
                    {!draft.is_admin && (
                      <label className="field">
                        <span>Records they own means</span>
                        <Select value={draft.record_access} onChange={(v) => setDraft({ ...draft, record_access: v as Role['record_access'] })}>
                          {RECORD_ACCESS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                        <span className="muted small">
                          Used by the Own columns under Object access (owner, or creator when an object has no owner), plus anything a sharing rule below opens up.
                        </span>
                      </label>
                    )}
                    {!draft.is_admin && (
                      <label className="field">
                        <span>Knowledge base</span>
                        <Select value={draft.knowledge_access} onChange={(v) => setDraft({ ...draft, knowledge_access: v as Role['knowledge_access'] })}>
                          {KNOWLEDGE_ACCESS.map((o) => <option key={o.value} value={o.value}>{o.label}</option>)}
                        </Select>
                        <span className="muted small">
                          Also what their AI agents can do with it over MCP. Articles marked admins only stay with Super Admins.
                        </span>
                      </label>
                    )}
                    {me.is_admin && (
                      <label className="check">
                        <input
                          type="checkbox"
                          checked={draft.phi_files !== 'none'}
                          onChange={(e) => setDraft({ ...draft, phi_files: e.target.checked ? (draft.is_admin ? 'any' : 'contacts') : 'none' })}
                        />
                        {draft.is_admin
                          ? 'Open any PHI file (protected health information): every file marked Contains PHI, whoever it belongs to'
                          : 'Open PHI files (protected health information): files marked Contains PHI, for contacts this role can read (every contact the file is associated with)'}
                      </label>
                    )}
                  </fieldset>
                  {role && !locked && (
                    <div className="actions">
                      <button type="button" className="btn ghost danger-text" onClick={remove}><Trash2 size={14} /> Delete role</button>
                    </div>
                  )}
                </form>
              </SettingsSection>
            )}

            {(role || selected === 'new') && !draft.is_admin && (
              <SettingsSection title="Permissions" description="Settings and tools besides objects. Saved with the role's details.">
                <div className="permission-list">
                  {ROLE_PERMISSIONS.map((x) => (
                    <label key={x.key} className="check permission-row">
                      <input type="checkbox" checked={draft.permissions.includes(x.key)} disabled={locked} onChange={(e) => togglePermission(x.key, e.target.checked)} />
                      <span>
                        {x.label}
                        <span className="muted small">{x.hint}</span>
                      </span>
                    </label>
                  ))}
                </div>
              </SettingsSection>
            )}

            {role && (
              <SettingsSection title="Members" description={members.length ? undefined : 'Nobody has this role yet. Assign it on the Users page.'}>
                {members.length > 0 && (
                  <div className="member-list">
                    {members.map((m) => (
                      <span key={m.id} className="person"><UserAvatar userId={m.id} name={m.name} className="person-avatar" />{m.name}</span>
                    ))}
                  </div>
                )}
              </SettingsSection>
            )}

            {(role || selected === 'new') && (
              <SettingsSection
                title="Object access"
                description={draft.is_admin
                  ? 'Super Admin roles can use every object.'
                  : `Own reaches the records they own (see Details); All reaches every record and includes Own. Create and edit is one permission: with either switch they can also create records. It includes Read, and so does Delete. Saved with the role's details.`}
              >
                {role && !draft.is_admin && !objects.some((o) => permissionOf(o.object_type_id).can_read) && (
                  <div className="callout warn">This role cannot read any object yet, so its users see nothing. Turn on Read for the objects they should use.</div>
                )}
                {!draft.is_admin && (
                  <ul className="access-table access-cards">
                    {accessCard('every', 'Every object', (c) => {
                      const { checked, partial } = columnState(c.key);
                      return (
                        <input
                          type="checkbox"
                          aria-label={`${columnName(c)}: every object`}
                          checked={checked}
                          ref={(el) => { if (el) el.indeterminate = partial; }}
                          onChange={(e) => setColumn(c.key, e.target.checked)}
                        />
                      );
                    })}
                    {objects.map((o) => {
                      const p = permissionOf(o.object_type_id);
                      return accessCard(o.object_type_id, o.label_plural, (c) => (
                        <input
                          type="checkbox"
                          aria-label={`${o.label_plural}: ${columnName(c)}`}
                          checked={p[c.key]}
                          onChange={(e) => setPermission(o.object_type_id, c.key, e.target.checked)}
                        />
                      ));
                    })}
                  </ul>
                )}
                {!draft.is_admin && (
                  <div className="access-table object-access-frame">
                    <table className="grid object-access">
                      <thead>
                        <tr>
                          <th rowSpan={2}>Object</th>
                          {PERMISSION_GROUPS.map((g) => <th key={g.label} colSpan={g.columns.length} className="cell-group">{g.label}</th>)}
                        </tr>
                        <tr>
                          {PERMISSION_COLUMNS.map((c) => columnHead(c))}
                        </tr>
                      </thead>
                      <tbody>
                        {objects.map((o) => {
                          const p = permissionOf(o.object_type_id);
                          return (
                            <tr key={o.object_type_id}>
                              <td>{o.label_plural}</td>
                              {PERMISSION_COLUMNS.map((c) => (
                                <td key={c.key} className="cell-check">
                                  <input
                                    type="checkbox"
                                    aria-label={`${o.label_plural}: ${columnName(c)}`}
                                    checked={p[c.key]}
                                    onChange={(e) => setPermission(o.object_type_id, c.key, e.target.checked)}
                                  />
                                </td>
                              ))}
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </SettingsSection>
            )}

            {role && !role.is_admin && <SharingRules roleId={role.id} />}
          </div>
        </div>
      )}
      {loaded && (role || selected === 'new') && !locked && (
        <SaveBar dirty={dirty} message={message}>
          <button className="btn" disabled={!dirty || saving} onClick={() => {
            if (selected === 'new') { setSelected(null); if (roles.length && !isMobile) load(roles[0].id); return; }
            if (role) load(role.id);
          }}>{selected === 'new' ? 'Cancel' : 'Discard'}</button>
          {selected === 'new' && dirty && <SaveHint missing={[!draft.name.trim() && 'a name']} />}
          <button className="btn primary" disabled={!dirty || saving || (selected === 'new' && !draft.name.trim())} onClick={() => void save()}>{selected === 'new' ? 'Create role' : 'Save role'}</button>
        </SaveBar>
      )}
    </SettingsPage>
  );
}
