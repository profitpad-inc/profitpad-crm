import { useEffect, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { EllipsisVertical, KeyRound, Plus, Trash2 } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from '../components/confirm';
import { Select } from '../components/Select';
import { Menu, Modal } from '../components/ui';
import { EmptyState, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { friendlyDate } from '../lib/date-format';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import '../settings-access.css';

// Settings > Connections (api/src/automations/connections.ts): credentials
// automations use for outside APIs, one table row each. An AI can add a
// connection through the MCP but never its key: the key is pasted here, by a
// person, and stored encrypted. The AI's link (?connection=<name>) opens that
// connection's key dialog. Each connection lists the hosts its key may be sent to.
// A "Webhook URL" connection (Slack, Teams, Discord, Zapier, Make) holds an
// address that is itself the secret: it is pasted and hidden like a key, and
// its host becomes the allowed host.
// Below them, the built-in services (Stripe, Postmark, card scanner, address
// autocomplete) are listed read-only: each keeps its own key on its own settings
// page, and automations can't use them through connection().

interface Connection {
  id: string;
  name: string;
  type: string;
  description: string | null;
  settings: Record<string, string>;
  allowed_hosts: string[];
  ready: boolean;
  secret_hint: string | null;
  last_used_at: string | null;
  created_by: string | null;
}

const TYPES: { value: string; label: string; short: string; settings: { key: string; label: string; placeholder: string; optional?: boolean }[]; hosts: boolean; secret: string }[] = [
  { value: 'webhook_url', label: 'Webhook URL (Slack, Teams, Discord, Zapier, Make)', short: 'Webhook URL', settings: [], hosts: false, secret: 'Webhook URL' },
  { value: 'bearer', label: 'Bearer token (Authorization: Bearer)', short: 'Bearer token', settings: [], hosts: true, secret: 'Token' },
  { value: 'header', label: 'Secret header', short: 'Secret header', settings: [{ key: 'header_name', label: 'Header name', placeholder: 'X-API-Key' }], hosts: true, secret: 'Key' },
  { value: 'basic', label: 'User name and password (basic auth)', short: 'Basic auth', settings: [{ key: 'username', label: 'User name', placeholder: 'api' }], hosts: true, secret: 'Password' },
  { value: 'query', label: 'Key in the address (query parameter)', short: 'Query parameter', settings: [{ key: 'param_name', label: 'Parameter name', placeholder: 'api_key' }], hosts: true, secret: 'Key' },
  { value: 'anthropic', label: 'Anthropic API key (Claude, for ai())', short: 'Anthropic', settings: [], hosts: false, secret: 'API key' },
  { value: 'openai', label: 'OpenAI API key (GPT, for ai())', short: 'OpenAI', settings: [], hosts: false, secret: 'API key' },
  { value: 'gemini', label: 'Google Gemini API key (for ai())', short: 'Google Gemini', settings: [], hosts: false, secret: 'API key' },
  { value: 's3', label: 'S3-compatible storage (history export)', short: 'S3 storage', settings: [
    { key: 'bucket', label: 'Bucket', placeholder: 'my-crm-history' },
    { key: 'region', label: 'Region', placeholder: 'us-east-1' },
    { key: 'access_key_id', label: 'Access key id', placeholder: 'AKIA...' },
    { key: 'endpoint', label: 'Endpoint (blank for AWS)', placeholder: 'https://s3.example.com', optional: true }
  ], hosts: false, secret: 'Secret access key' }
];

const typeOf = (type: string) => TYPES.find((t) => t.value === type);
// "API key" and "Webhook URL" keep their capitals; "Token", "Password" read lowercase mid-sentence
const nounOf = (type: string, lower = false) => {
  const n = typeOf(type)?.secret ?? 'Key';
  if (!lower || n.startsWith('API')) return n;
  return n === 'Webhook URL' ? 'webhook URL' : n.toLowerCase();
};
const isHook = (type: string) => type === 'webhook_url';

// Pasting or replacing a connection's key, in a dialog over the table.
function KeyModal({ c, onSaved, onClose }: { c: Connection; onSaved: (c: Connection) => void; onClose: () => void }) {
  const { toast } = useApp();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function save() {
    if (!value.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      onSaved(await api<Connection>('PUT', `/v1/connections/${c.name}/secret`, { secret: value }));
      toast(`${nounOf(c.type)} saved`);
      onClose();
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  }
  return (
    <Modal title={`${c.ready ? 'Replace' : 'Paste'} the ${nounOf(c.type, true)} for ${c.name}`} onClose={onClose}
      footer={<>
        <button className="btn ghost" disabled={busy} onClick={onClose}>Cancel</button>
        <button className="btn primary" disabled={busy || !value.trim()} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
      </>}>
      <p className="muted small">
        {isHook(c.type)
          ? <>The whole address, starting with https://. It works like a password: anyone who has it can post to your channel. Stored encrypted and only posted to {c.allowed_hosts.join(', ') || 'the host in the address'}.</>
          : <>Stored encrypted and only sent to {c.allowed_hosts.join(', ') || 'its service'}.</>}
        {' '}It is never shown again, only its last four characters.
      </p>
      <input type="password" autoComplete="off" autoFocus aria-label={nounOf(c.type)} placeholder={`Paste the ${nounOf(c.type, true)}`}
        value={value} onChange={(e) => setValue(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && void save()} />
      {error && <div className="error">{error}</div>}
    </Modal>
  );
}

// A built-in service, read from its own settings endpoint and shown read-only.
interface BuiltIn { name: string; usedFor: string; to: string; page: string; tone: 'on' | 'pending' | 'off'; status: string }

const hint = (h: string | null | undefined) => (h ? ` ••••${h.replace('…', '')}` : '');

async function loadBuiltIns(): Promise<BuiltIn[]> {
  const [pay, mail, scan, addr] = await Promise.allSettled([
    api<{ configured: boolean; connection: { account_id: string; status: string } | null }>('GET', '/v1/payments/connection'),
    api<{ has_token: boolean; token_hint: string | null; missing: unknown[] }>('GET', '/v1/email/settings'),
    api<{ has_key: boolean; key_hint: string | null; reader: string }>('GET', '/v1/card-scans/settings'),
    api<{ has_key: boolean; key_hint: string | null; enabled: boolean }>('GET', '/v1/address/settings')
  ]);
  const out: BuiltIn[] = [];
  if (pay.status === 'fulfilled') {
    const { configured, connection: c } = pay.value;
    out.push({
      name: 'Stripe', usedFor: 'Online payments', to: '/settings/payments', page: 'Payments',
      ...(!configured ? { tone: 'off', status: 'Off: Stripe keys not added on the server' }
        : !c ? { tone: 'off', status: 'Not connected' }
        : c.status === 'active' ? { tone: 'on', status: 'Connected' }
        : { tone: 'pending', status: c.status === 'onboarding' ? 'Finishing setup' : 'Needs attention' })
    });
  }
  if (mail.status === 'fulfilled') {
    const m = mail.value;
    out.push({
      name: 'Postmark', usedFor: 'Campaign, tracked and notification email', to: '/settings/email', page: 'Sending email',
      ...(m.missing.length === 0 ? { tone: 'on', status: `Ready${hint(m.token_hint)}` }
        : m.has_token ? { tone: 'pending', status: `Almost ready${hint(m.token_hint)}` }
        : { tone: 'off', status: 'Not set up' })
    });
  }
  if (scan.status === 'fulfilled') {
    const c = scan.value;
    out.push({
      name: 'Card scanner (Anthropic)', usedFor: 'Reading business cards with Claude', to: '/settings/card-scanner', page: 'Card scanner',
      ...(c.has_key ? { tone: 'on', status: `Saved${hint(c.key_hint)}` } : { tone: 'off', status: 'No key, reads with Tesseract' })
    });
  }
  if (addr.status === 'fulfilled') {
    const a = addr.value;
    out.push({
      name: 'Google Maps', usedFor: 'Address suggestions and the territory map', to: '/settings/address-autocomplete', page: 'Google Maps',
      ...(!a.has_key ? { tone: 'off', status: 'Not set up' }
        : a.enabled ? { tone: 'on', status: `Saved${hint(a.key_hint)}` }
        : { tone: 'pending', status: `Turned off${hint(a.key_hint)}` })
    });
  }
  return out;
}

function BuiltInServices() {
  const [list, setList] = useState<BuiltIn[] | null>(null);
  useEffect(() => {
    void loadBuiltIns().then(setList);
  }, []);
  if (list && list.length === 0) return null;
  return (
    <SettingsSection title="Built-in services"
      description="Services the CRM itself uses. Each keeps its key on its own settings page, so they can't be changed here, and automations can't use them with connection().">
      {!list ? <TableSkeleton rows={4} /> : (
        // cells wrap within a set range so the four columns fit the page at 1440px
        <div className="access-table">
          <table className="grid">
            <thead>
              <tr><th>Service</th><th>Used for</th><th>Key</th><th>Managed in</th></tr>
            </thead>
            <tbody>
              {list.map((b) => (
                <tr key={b.name}>
                  <td className="primary-cell wrap-cell">{b.name}</td>
                  <td className="wrap-cell">{b.usedFor}</td>
                  <td className="wrap-cell"><StatusPill tone={b.tone}>{b.status}</StatusPill></td>
                  <td className="small wrap-cell"><Link to={b.to}>Settings &gt; {b.page}</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </SettingsSection>
  );
}

export function ConnectionSettings() {
  const { toast } = useApp();
  const [params] = useSearchParams();
  const focus = params.get('connection');
  const [list, setList] = useState<Connection[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ name: '', type: 'bearer', description: '', hosts: '', settings: {} as Record<string, string>, secret: '' });
  const [busy, setBusy] = useState(false);
  const [keyFor, setKeyFor] = useState<Connection | null>(null);
  // the sandbox: no new connections, and no keys for the ones there are
  const locked = useSandbox();
  const lockedTitle = locked ? SANDBOX_LOCKED : undefined;

  const load = () => api<{ results: Connection[] }>('GET', '/v1/connections').then((r) => setList(r.results)).catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);
  // the link an AI gives opens that connection, and its key dialog when it has no key yet
  useEffect(() => {
    if (!focus || !list) return;
    document.getElementById(`connection-${focus}`)?.scrollIntoView({ block: 'center' });
    const c = list.find((x) => x.name === focus);
    if (c && !c.ready && !locked) setKeyFor(c);
  }, [focus, list]);

  async function add() {
    setBusy(true);
    setError(null);
    try {
      const t = typeOf(form.type)!;
      await api('POST', '/v1/connections', {
        name, type: form.type, description: form.description || undefined,
        allowed_hosts: t.hosts ? form.hosts.split(/[\s,]+/).filter(Boolean) : undefined,
        settings: Object.fromEntries(Object.entries(form.settings).filter(([, v]) => v.trim()))
      });
      // the key goes in right after, in the same click; if that fails the
      // connection is there and its key can be pasted from the table
      if (form.secret.trim()) await api('PUT', `/v1/connections/${name}/secret`, { secret: form.secret.trim() });
      setAdding(false);
      setForm({ name: '', type: 'bearer', description: '', hosts: '', settings: {}, secret: '' });
      toast(form.secret.trim() ? 'Connection created' : `Connection created. Paste its ${nounOf(form.type, true)} from the table.`);
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function remove(c: Connection) {
    if (!(await confirmDialog(`Automations using connection('${c.name}') will fail until it is added again.`, { title: `Delete ${c.name}?`, confirmLabel: 'Delete', danger: true }))) return;
    try {
      await api('DELETE', `/v1/connections/${c.name}`);
      toast('Connection deleted');
      await load();
    } catch (e) {
      setError((e as Error).message);
    }
  }

  const type = typeOf(form.type)!;
  // what the code calls it: the name as typed, lowercased, spaces as dashes
  const name = form.name.trim().toLowerCase().replace(/\s+/g, '-');
  const nameOk = /^[a-z0-9][a-z0-9_-]{0,62}$/.test(name);
  const formValid = nameOk && (!type.hosts || form.hosts.trim()) && type.settings.every((s) => s.optional || form.settings[s.key]?.trim());
  return (
    <SettingsPage
      title="Connections"
      description="Keys and passwords automations use for outside services. Paste keys here, never in a chat with an AI: automations use them by name, connection('name'), and never see them. Each key is only sent to the hosts listed."
      actions={!adding && <button className="btn primary" disabled={locked} title={lockedTitle} onClick={() => setAdding(true)}><Plus size={14} /> Create connection</button>}
    >
      {error && <div className="error">{error}</div>}
      {adding && (
        <SettingsSection title="New connection">
          <SettingRow label="Name" htmlFor="conn-name"
            hint={form.name.trim() && !nameOk ? 'Use letters, digits, - and _ only, starting with a letter or digit.' : name ? `Automations use connection('${name}').` : 'Automations use it by this name.'}>
            <input id="conn-name" value={form.name} autoFocus onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="stripe" />
          </SettingRow>
          <SettingRow label="Type">
            <Select value={form.type} onChange={(v) => setForm({ ...form, type: v, settings: {} })} options={TYPES.map((t) => ({ value: t.value, label: t.label }))} />
          </SettingRow>
          {type.settings.map((s) => (
            <SettingRow key={s.key} label={s.label} htmlFor={`conn-${s.key}`}>
              <input id={`conn-${s.key}`} value={form.settings[s.key] ?? ''} placeholder={s.placeholder} onChange={(e) => setForm({ ...form, settings: { ...form.settings, [s.key]: e.target.value } })} />
            </SettingRow>
          ))}
          {type.hosts && (
            <SettingRow label="Allowed hosts" htmlFor="conn-hosts" hint="Where the key may be sent, e.g. api.stripe.com (*.example.com for subdomains). Separate with spaces or commas.">
              <input id="conn-hosts" value={form.hosts} onChange={(e) => setForm({ ...form, hosts: e.target.value })} placeholder="api.example.com" />
            </SettingRow>
          )}
          <SettingRow label={type.secret} htmlFor="conn-secret"
            hint={isHook(form.type)
              ? 'The whole address, starting with https://. It works like a password: stored encrypted, only posted to its own host, and never shown again, only its last four characters. You can also add it later.'
              : 'Stored encrypted. It is never shown again, only its last four characters. You can also add it later.'}>
            <input id="conn-secret" type="password" autoComplete="off" value={form.secret} onChange={(e) => setForm({ ...form, secret: e.target.value })} placeholder={`Paste the ${nounOf(form.type, true)}`} />
          </SettingRow>
          <SettingRow label="Description" htmlFor="conn-desc">
            <input id="conn-desc" value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} placeholder="What it is for" />
          </SettingRow>
          {/* Cancel, then the main action, as in the other create forms in Settings */}
          <div className="key-row create-foot">
            {!formValid && <span className="muted small">Needs a name{type.hosts ? ', allowed hosts' : ''}{type.settings.some((x) => !x.optional) ? ` and ${type.settings.filter((x) => !x.optional).map((x) => x.label.toLowerCase()).join(', ')}` : ''}.</span>}
            <button className="btn" disabled={busy} onClick={() => setAdding(false)}>Cancel</button>
            <button className="btn primary" disabled={busy || !formValid} onClick={() => void add()}>Create connection</button>
          </div>
        </SettingsSection>
      )}
      {!list ? <TableSkeleton rows={3} /> : list.length === 0 ? (!adding && (
        <EmptyState icon={<KeyRound size={18} />} title="No connections yet" action={<button className="btn primary" onClick={() => setAdding(true)}>Create connection</button>}>
          Keys for outside services your automations use will appear here. Create one, or ask your AI to request one when an automation needs it.
        </EmptyState>
      )) : (
        <div className="access-table pin-ends">
          <table className="grid">
            <thead>
              <tr><th>Name</th><th>Type</th><th>Sent only to</th><th>Key</th><th>Last used</th><th /></tr>
            </thead>
            <tbody>
              {list.map((c) => (
                <tr key={c.name} id={`connection-${c.name}`} className={focus === c.name ? 'reviewing' : undefined}>
                  <td className="primary-cell wrap-cell">
                    {c.name}
                    {c.description && <span className="sub">{c.description}</span>}
                  </td>
                  <td className="wrap">
                    {typeOf(c.type)?.short ?? c.type}
                    {Object.entries(c.settings).map(([k, v]) => (
                      <span key={k} className="sub">{typeOf(c.type)?.settings.find((x) => x.key === k)?.label ?? k}: {v}</span>
                    ))}
                  </td>
                  <td className="small wrap">
                    {c.allowed_hosts.map((h) => <code key={h} className="scope-pill">{h}</code>)}
                    {isHook(c.type) && c.allowed_hosts.length === 0 && <span className="muted">The host of the URL</span>}
                  </td>
                  <td>
                    {c.ready
                      ? <StatusPill tone="on">Saved{c.secret_hint ? ` ••••${c.secret_hint.replace('…', '')}` : ''}</StatusPill>
                      : <StatusPill tone="pending">{isHook(c.type) ? 'Needs its URL' : 'Needs its key'}</StatusPill>}
                  </td>
                  <td className="small">{c.last_used_at ? friendlyDate(c.last_used_at, true) : <span className="muted">Never</span>}</td>
                  <td className="row-actions">
                    <Menu
                      align="right"
                      trigger={(toggle) => (
                        <button className="icon-btn" onClick={toggle} aria-label={`Actions for ${c.name}`}>
                          <EllipsisVertical size={16} />
                        </button>
                      )}
                    >
                      {(close) => (
                        <>
                          <button disabled={locked} title={lockedTitle} onClick={() => { close(); setKeyFor(c); }}>
                            <KeyRound size={14} /> {c.ready ? `Replace ${nounOf(c.type, true)}` : `Paste ${nounOf(c.type, true)}`}
                          </button>
                          <div className="menu-sep" />
                          <button className="danger" onClick={() => { close(); void remove(c); }}><Trash2 size={14} /> Delete</button>
                        </>
                      )}
                    </Menu>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <BuiltInServices />
      {keyFor && <KeyModal c={keyFor} onClose={() => setKeyFor(null)} onSaved={(n) => setList((cur) => cur?.map((x) => (x.name === n.name ? n : x)) ?? null)} />}
    </SettingsPage>
  );
}
