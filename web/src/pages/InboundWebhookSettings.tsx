import { useEffect, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { Plus, Webhook } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from '../components/confirm';
import { Select } from '../components/Select';
import { CopyField, EmptyState, SavedSecret, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { friendlyDate } from '../lib/date-format';
import '../settings-access.css';

// Settings > Inbound webhooks (api/src/automations/webhook-sources.ts): outside
// services allowed to start automations, like embed domains. Each has its own
// address, a secret header or an HMAC signature check, an on/off switch and a
// rate limit. An AI may add a source through the MCP; only a person here sets
// its secret and turns it on.

interface Source {
  id: string;
  key: string;
  name: string;
  url: string;
  verification: 'header' | 'hmac';
  header_name: string;
  algorithm: 'sha256' | 'sha1';
  signature_prefix: string;
  ready: boolean;
  secret_hint: string | null;
  enabled: boolean;
  rate_per_minute: number;
  last_received_at: string | null;
  received_count: number;
  rejected_count: number;
}

function SourceCard({ s, focus, onChanged, onDeleted }: { s: Source; focus: boolean; onChanged: (s: Source) => void; onDeleted: () => void }) {
  const { toast } = useApp();
  const [secret, setSecret] = useState('');
  const [shown, setShown] = useState<string | null>(null);
  const [replacing, setReplacing] = useState(!s.ready);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run<T>(fn: () => Promise<T>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      toast(done);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const setSecretTo = (generate: boolean) => run(async () => {
    const r = await api<Source & { secret?: string }>('PUT', `/v1/inbound-webhooks/${s.key}/secret`, generate ? { generate: true } : { secret });
    setShown(r.secret ?? null);
    setSecret('');
    setReplacing(false);
    onChanged(r);
  }, generate ? 'Secret generated: copy it into the other service now' : 'Secret saved');
  const toggle = (enabled: boolean) => run(async () => onChanged(await api<Source>('PATCH', `/v1/inbound-webhooks/${s.key}`, { enabled })), enabled ? 'Turned on' : 'Turned off');
  async function remove() {
    if (!(await confirmDialog('Calls to its address stop working, and automations using it stop starting.', { title: `Delete ${s.name}?`, confirmLabel: 'Delete', danger: true }))) return;
    await run(async () => {
      await api('DELETE', `/v1/inbound-webhooks/${s.key}`);
      onDeleted();
    }, 'Inbound webhook deleted');
  }

  return (
    <SettingsSection className={focus ? 'highlight' : undefined} title={s.name} description={`Key: ${s.key}. Triggers use {"type": "webhook", "source": "${s.key}"}.`}
      actions={<button className="btn ghost danger-text" disabled={busy} onClick={() => void remove()}>Delete</button>}>
      {error && <div className="error">{error}</div>}
      <SettingRow label="On">
        <label className="switch-row">
          <input type="checkbox" role="switch" checked={s.enabled} disabled={busy || (!s.enabled && !s.ready)} onChange={(e) => void toggle(e.target.checked)} />
          {s.enabled ? 'Receiving' : s.ready ? 'Off' : 'Set the secret first'}
        </label>
      </SettingRow>
      <SettingRow label="Address" hint="Give this to the other service. It must POST here.">
        <CopyField value={s.url} label="Webhook address" />
      </SettingRow>
      <SettingRow label="Check">{s.verification === 'header' ? `The secret in the ${s.header_name} header` : `An HMAC ${s.algorithm} signature of the body in ${s.header_name}${s.signature_prefix ? ` (after "${s.signature_prefix}")` : ''}`}</SettingRow>
      <SettingRow label="Secret">
        {shown && <div className="callout warn">Copy this secret into the other service now; it is not shown again.<CopyField value={shown} label="Secret" secret /></div>}
        {s.ready && !replacing ? (
          <SavedSecret noun="Secret" last={s.secret_hint?.replace('…', '')} busy={busy} onReplace={() => setReplacing(true)} />
        ) : (
          <div className="key-row">
            <input type="password" autoComplete="off" placeholder="Paste the secret the other service gives you" value={secret} onChange={(e) => setSecret(e.target.value)} aria-label="Secret" />
            <button className="btn primary" disabled={busy || !secret.trim()} onClick={() => void setSecretTo(false)}>Save</button>
            <button className="btn" disabled={busy} onClick={() => void setSecretTo(true)}>Generate one</button>
            {s.ready && <button className="btn ghost" disabled={busy} onClick={() => setReplacing(false)}>Cancel</button>}
          </div>
        )}
      </SettingRow>
      <SettingRow label="Calls">
        <StatusPill tone="off">{s.received_count} accepted</StatusPill>{' '}
        {s.rejected_count > 0 && <StatusPill tone="failed">{s.rejected_count} rejected</StatusPill>}{' '}
        <span className="muted small">{s.last_received_at ? `last ${friendlyDate(s.last_received_at, true)}` : 'none yet'}, at most {s.rate_per_minute} a minute</span>
      </SettingRow>
    </SettingsSection>
  );
}

export function InboundWebhookSettings() {
  const { toast } = useApp();
  const [params] = useSearchParams();
  const focus = params.get('source');
  const [list, setList] = useState<Source[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [adding, setAdding] = useState(false);
  const [form, setForm] = useState({ key: '', name: '', verification: 'header', header_name: 'X-Webhook-Secret', algorithm: 'sha256', signature_prefix: '' });
  const [busy, setBusy] = useState(false);
  const load = () => api<{ results: Source[] }>('GET', '/v1/inbound-webhooks').then((r) => setList(r.results)).catch((e: Error) => setError(e.message));
  useEffect(() => {
    void load();
  }, []);

  async function add() {
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/v1/inbound-webhooks', { ...form, key: form.key.trim(), name: form.name.trim() });
      setAdding(false);
      toast('Inbound webhook created. Set its secret, then turn it on.');
      await load();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const valid = /^[a-z0-9][a-z0-9_-]{0,62}$/.test(form.key.trim()) && form.name.trim() && /^[A-Za-z0-9-]{1,64}$/.test(form.header_name);
  return (
    <SettingsPage title="Inbound webhooks" description="Outside services allowed to start automations (a form tool, a payment provider, your website). Each gets its own address and is checked with a secret before any automation runs. Turning one off stops every automation using it."
      actions={!adding && <button className="btn primary" onClick={() => setAdding(true)}><Plus size={14} /> Create inbound webhook</button>}>
      {error && <div className="error">{error}</div>}
      {adding && (
        <SettingsSection title="New inbound webhook">
          <SettingRow label="Name" htmlFor="src-name"><input id="src-name" autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Typeform" /></SettingRow>
          <SettingRow label="Key" htmlFor="src-key" hint={form.key.trim() && !/^[a-z0-9][a-z0-9_-]{0,62}$/.test(form.key.trim()) ? 'Use lowercase letters, digits, - and _, starting with a letter or digit.' : 'Automations refer to this webhook by its key. Lowercase letters, digits, - and _.'}><input id="src-key" value={form.key} onChange={(e) => setForm({ ...form, key: e.target.value })} placeholder="typeform" /></SettingRow>
          <SettingRow label="Check">
            <Select value={form.verification} onChange={(v) => setForm({ ...form, verification: v, header_name: v === 'hmac' ? 'X-Signature' : 'X-Webhook-Secret' })}
              options={[{ value: 'header', label: 'A secret in a header' }, { value: 'hmac', label: 'A signature of the body (HMAC)' }]} />
          </SettingRow>
          <SettingRow label="Header" htmlFor="src-header"><input id="src-header" value={form.header_name} onChange={(e) => setForm({ ...form, header_name: e.target.value })} /></SettingRow>
          {form.verification === 'hmac' && (
            <>
              <SettingRow label="Algorithm"><Select value={form.algorithm} onChange={(v) => setForm({ ...form, algorithm: v })} options={[{ value: 'sha256', label: 'SHA-256' }, { value: 'sha1', label: 'SHA-1' }]} /></SettingRow>
              <SettingRow label="Text before the signature" htmlFor="src-prefix" hint='Such as "sha256=" (GitHub). Blank when there is none.'><input id="src-prefix" value={form.signature_prefix} onChange={(e) => setForm({ ...form, signature_prefix: e.target.value })} /></SettingRow>
            </>
          )}
          {/* a hint for what is missing, then Cancel and the main action, as in the other create forms in Settings */}
          <div className="key-row create-foot">
            {!valid && <span className="muted small">Needs a name, a key and a header name.</span>}
            <button className="btn" disabled={busy} onClick={() => setAdding(false)}>Cancel</button>
            <button className="btn primary" disabled={busy || !valid} onClick={() => void add()}>Create inbound webhook</button>
          </div>
        </SettingsSection>
      )}
      {!list ? <TableSkeleton rows={3} /> : list.length === 0 && !adding ? (
        <EmptyState icon={<Webhook size={18} />} title="No inbound webhooks yet" action={<button className="btn primary" onClick={() => setAdding(true)}>Create inbound webhook</button>}>
          Outside services that may start your automations will appear here. Create one, or ask your AI to request one for an automation.
        </EmptyState>
      ) : list.map((s) => (
        <SourceCard key={s.key} s={s} focus={focus === s.key}
          onChanged={(n) => setList((cur) => cur?.map((x) => (x.key === n.key ? n : x)) ?? null)}
          onDeleted={() => setList((cur) => cur?.filter((x) => x.key !== s.key) ?? null)} />
      ))}
    </SettingsPage>
  );
}
