import { useEffect, useState } from 'react';
import { SaveHint } from './SaveHint';
import { api, ApiError, getSchema, type CrmRecord, type ObjectDef } from '../lib/api';
import { Modal, PropertyInput, fromInput } from './ui';
import { Select } from './Select';
import { useApp } from '../lib/app-context';

// Create a user: first name, last name, email, phone and a role. The role is
// a role assignment (the Users or Roles permission; Super Admin roles only
// for Super Admins), not a property, so this is its own form
// rather than the generic CreateRecordPanel. The API requires the same four
// (role goes in the create properties, see api/src/routes/users.ts).
//
// Whether an email goes out on Create: a database trigger (migration 0099,
// meta.tg_notify_user_invite) queues an invite for every new user only while
// notification emails are on and "Invite new users" is turned on in
// Settings > Notification emails. Reading those settings needs the
// Integrations permission, so without it the dialog says both cases.

type FieldKey = 'first_name' | 'last_name' | 'email' | 'phone';

const FIELDS: { key: FieldKey; label: string; required: boolean }[] = [
  { key: 'first_name', label: 'First name', required: true },
  { key: 'last_name', label: 'Last name', required: true },
  { key: 'email', label: 'Email', required: true },
  { key: 'phone', label: 'Phone', required: false }
];

interface RoleOption { id: string; name: string; is_admin: boolean }

// 'invite': an invite email goes out on Create; 'none': no email; 'unknown': the settings could not be read
type InviteMode = 'invite' | 'none' | 'unknown';

// The schema and roles are preloaded by the pages that open this modal
// (preloadCreateUser on mount), so the form opens fully drawn instead of
// flashing its loading state. The modal still refreshes them each time it
// opens, in case roles changed since.
interface Prefetched { schema: ObjectDef; roles: RoleOption[] }
let cached: Prefetched | null = null;
let pending: Promise<Prefetched> | null = null;

const roleOptions = (list: RoleOption[]) => list.map((x) => ({ id: String(x.id), name: x.name, is_admin: x.is_admin }));

function loadCreateUser(): Promise<Prefetched> {
  if (!pending) {
    pending = Promise.all([getSchema('users'), api<{ results: RoleOption[] }>('GET', '/v1/roles')])
      .then(([schema, r]) => (cached = { schema, roles: roleOptions(r.results) }))
      .finally(() => { pending = null; });
  }
  return pending;
}

const INVITE_NOTE: Record<InviteMode, string> = {
  invite: 'They get an email at this address inviting them to sign in.',
  none: 'No email is sent. Tell them to sign in with Google or Microsoft using this address.',
  unknown: 'They get an invite email at this address only if "Invite new users" is on in Settings > Notification emails. Otherwise no email is sent, so tell them to sign in with Google or Microsoft using this address.'
};

// known: the roles, on a page that has them already
export function preloadCreateUser(known?: RoleOption[]): void {
  if (cached) return;
  if (!known?.length) loadCreateUser().catch(() => {});
  else getSchema('users').then((schema) => { cached ??= { schema, roles: roleOptions(known) }; }).catch(() => {});
}

export function CreateUserModal({ onClose, onCreated }: { onClose: () => void; onCreated: (record: CrmRecord) => void }) {
  const { me } = useApp();
  const [schema, setSchema] = useState<ObjectDef | null>(cached?.schema ?? null);
  const [roles, setRoles] = useState<RoleOption[] | null>(cached?.roles ?? null);
  const [values, setValues] = useState<Record<string, string>>({});
  const [roleId, setRoleId] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ message: string; field?: string } | null>(null);
  const [invite, setInvite] = useState<InviteMode | null>(null);

  useEffect(() => {
    let cancelled = false;
    api<{ sender: { enabled: boolean; invite_new_users: boolean } | null }>('GET', '/v1/notifications/settings')
      .then((r) => !cancelled && setInvite(r.sender?.enabled && r.sender.invite_new_users ? 'invite' : 'none'))
      .catch(() => !cancelled && setInvite('unknown'));
    return () => { cancelled = true; };
  }, []);

  useEffect(() => {
    let cancelled = false;
    loadCreateUser()
      .then((d) => {
        if (cancelled) return;
        setSchema(d.schema);
        setRoles(d.roles);
      })
      .catch((err) => !cancelled && setError({ message: (err as Error).message }));
    return () => { cancelled = true; };
  }, []);

  const propertyOf = (key: string) => schema?.properties.find((p) => p.api_name === key);

  async function save() {
    if (!schema) return;
    for (const f of FIELDS) {
      if (f.required && !(values[f.key] ?? '').trim()) {
        setError({ message: `${f.label} is required.`, field: f.key });
        return;
      }
    }
    if (!roleId) {
      setError({ message: 'Role is required.', field: 'role' });
      return;
    }
    setBusy(true);
    setError(null);
    try {
      const properties: Record<string, unknown> = { role: roleId };
      for (const f of FIELDS) {
        const p = propertyOf(f.key);
        const v = (values[f.key] ?? '').trim();
        if (p && v) properties[f.key] = fromInput(p, v);
      }
      // a calculated name fills itself; an editable one gets first + last
      const name = propertyOf('name');
      if (name && !name.read_only && name.type !== 'calculation') {
        properties.name = [properties.first_name, properties.last_name].filter(Boolean).join(' ');
      }
      onCreated(await api<CrmRecord>('POST', '/v1/objects/users', { properties }));
    } catch (err) {
      const property = err instanceof ApiError ? err.details?.property : undefined;
      setError({ message: (err as Error).message, field: property === 'role' || FIELDS.some((f) => f.key === property) ? property : undefined });
      setBusy(false);
    }
  }

  const missing = [...FIELDS.filter((f) => f.required && !(values[f.key] ?? '').trim()).map((f) => `${/^[aeiou]/i.test(f.label) ? 'an' : 'a'} ${f.label.toLowerCase()}`), !roleId && 'a role'];
  const ready = !!schema && !!roles && missing.every((m) => !m);
  // anything typed or a role picked: Escape, the X and a click outside ask first
  const dirty = !busy && (!!roleId || Object.values(values).some((v) => v.trim() !== ''));

  return (
    <Modal
      title="Create user"
      onClose={onClose}
      dirty={dirty}
      footer={
        <>
          {!!schema && !!roles && <SaveHint missing={missing} />}
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={save} disabled={busy || !ready}>
            {busy ? 'Creating…' : 'Create user'}
          </button>
        </>
      }
    >
      <div className="form">
        {FIELDS.map((f, i) => {
          const p = propertyOf(f.key);
          // the sign-in address is one plain box: the contact-style extras (label picker, primary star,
          // "Add email") mean nothing for it, and fromInput turns plain text into the one-entry list
          if (f.key === 'email') {
            return (
              <label key={f.key} className="field">
                <span>{f.label}{f.required && ' *'}</span>
                <input type="email" inputMode="email" autoCapitalize="none" autoComplete="off" spellCheck={false} disabled={!schema} value={values.email ?? ''} onChange={(e) => setValues((s) => ({ ...s, email: e.target.value }))} />
                {invite && <span className="muted small">{INVITE_NOTE[invite]}</span>}
                {error?.field === f.key && <div className="error prop-error" role="alert">{error.message}</div>}
              </label>
            );
          }
          return (
            <label key={f.key} className="field">
              <span>{f.label}{f.required && ' *'}</span>
              {p
                ? <PropertyInput property={p} object="users" value={values[f.key] ?? ''} autoFocus={i === 0} onChange={(v) => setValues((s) => ({ ...s, [f.key]: v }))} />
                : <input type="text" disabled={!schema} value={values[f.key] ?? ''} onChange={(e) => setValues((s) => ({ ...s, [f.key]: e.target.value }))} />}
              {error?.field === f.key && <div className="error prop-error" role="alert">{error.message}</div>}
            </label>
          );
        })}
        <label className="field">
          <span>Role *</span>
          <Select
            value={roleId}
            onChange={setRoleId}
            loading={!roles}
            options={[{ value: '', label: 'Pick a role', disabled: true }, ...(roles ?? []).filter((r) => me.is_admin || !r.is_admin).map((r) => ({ value: r.id, label: r.name }))]}
          />
          {error?.field === 'role' && <div className="error prop-error" role="alert">{error.message}</div>}
        </label>
        {error && !error.field && <div className="error">{error.message}</div>}
      </div>
    </Modal>
  );
}
