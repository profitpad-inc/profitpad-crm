import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ArrowDown, ArrowUp, Plus, X } from 'lucide-react';
import { api, getSchema, type Property } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from '../components/confirm';
import { SaveBar, SavedSecret, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import '../settings-access.css';

// Settings -> Card scanner (admins): how the business card scanner reads
// cards (api/src/card-scan.ts). Tesseract on this server by default; Claude
// Haiku 5.5 with the tenant's own Anthropic API key when an admin adds one. The key is
// stored sealed and never shown again, only its last four characters.
// Extra fields: contact properties the scanner reads too (a package such as
// defense adds branch, command and rank), each with a one-line hint for Claude.

interface ExtraField { property: string; label: string; hint: string }

// as api/src/card-scan-fields.ts
const MAX_EXTRA = 10;
const BUILT_IN = new Set(['first_name', 'last_name', 'job_title', 'email', 'phone', 'address_street_1', 'address_street_2', 'address_city', 'address_province', 'address_postalcode', 'address_country']);
const usable = (p: Property) => p.record_status === 'active' && ['text', 'number', 'dropdown'].includes(p.type) && !p.read_only && !p.options.auto_append_users && !BUILT_IN.has(p.api_name);

interface State {
  extra_fields: ExtraField[];
  reader: 'tesseract' | 'claude';
  has_key: boolean;
  key_unreadable: boolean;
  key_hint: string | null;
  tesseract_version: string | null;
  can_store_secrets: boolean;
}

export function CardScannerSettings() {
  const { toast } = useApp();
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<{ reader: State['reader'] } | null>(null);
  const [fields, setFields] = useState<ExtraField[]>([]);
  const [contactProps, setContactProps] = useState<Property[]>([]);
  const [key, setKey] = useState('');
  const [replacing, setReplacing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const locked = useSandbox();

  useEffect(() => {
    api<State>('GET', '/v1/card-scans/settings')
      .then((s) => { setState(s); setDraft({ reader: s.reader }); setFields(s.extra_fields); })
      .catch((err) => setError((err as Error).message));
    getSchema('contacts').then((o) => setContactProps(o.properties.filter(usable).sort((a, b) => a.label.localeCompare(b.label)))).catch(() => undefined);
  }, []);

  async function put(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      const s = await api<State>('PUT', '/v1/card-scans/settings', body);
      setState(s);
      setDraft({ reader: s.reader });
      setFields(s.extra_fields);
      setKey('');
      setReplacing(false);
      toast(done);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function removeKey() {
    if (await confirmDialog('Cards are read with Tesseract until a new key is saved, and AI call summaries stop unless Settings > Connections has a key for them. Remove the Anthropic API key?', { title: 'Remove key', confirmLabel: 'Remove key', danger: true })) put({ anthropic_key: null }, 'API key removed. Cards are read with Tesseract.');
  }

  const description = (
    <>Pick how the <Link to="/scan">card scanner</Link> reads business cards. Either way, people check what was read before anything is saved.</>
  );
  if (!state || !draft) {
    return <SettingsPage title="Card scanner" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={3} />}</SettingsPage>;
  }
  const fieldsDirty = JSON.stringify(fields) !== JSON.stringify(state.extra_fields);
  const dirty = draft.reader !== state.reader || fieldsDirty;
  const fieldsReady = fields.every((f) => f.property && f.label.trim());
  const setField = (i: number, patch: Partial<ExtraField>) => setFields((list) => list.map((f, j) => (j === i ? { ...f, ...patch } : f)));
  const move = (i: number, by: number) => setFields((list) => {
    const next = [...list];
    [next[i], next[i + by]] = [next[i + by], next[i]];
    return next;
  });
  const labelOf = (api: string) => contactProps.find((p) => p.api_name === api)?.label ?? api;

  return (
    <SettingsPage title="Card scanner" description={description}>
      <SettingsSection title="Reading cards">
        <SettingRow
          label="Read cards with"
          htmlFor="card-reader"
          hint={draft.reader === 'tesseract'
            ? 'Tesseract reads the photo on this server, so it never leaves the CRM. Good on clear, flat photos; glare, blur and fancy fonts trip it up.'
            : 'The photo goes to Anthropic with your API key, and Claude Haiku 5.5 reads it. Much better on poor photos and unusual layouts. Anthropic bills your account for each card, about US$0.0007 per card.'}
        >
          <Select
            id="card-reader"
            value={draft.reader}
            onChange={(v) => setDraft({ ...draft, reader: v as State['reader'] })}
            options={[
              { value: 'tesseract', label: 'On this server (Tesseract)' },
              { value: 'claude', label: 'Claude Haiku 5.5 (Anthropic)', disabled: !state.has_key }
            ]}
          />
        </SettingRow>
        <SettingRow label="Tesseract on this server">
          {state.tesseract_version
            ? <StatusPill tone="on">Installed (version {state.tesseract_version})</StatusPill>
            : <StatusPill tone="failed">Not installed</StatusPill>}
        </SettingRow>
        {!state.tesseract_version && state.reader === 'tesseract' && (
          <div className="callout warn">Tesseract is not installed on the API server, so cards can't be read yet; people type the details in. Install it (docs/deploy.md) or add a Claude API key below.</div>
        )}
      </SettingsSection>

      <SettingsSection title="Claude Haiku 5.5" description="Optional. Reads cards, and writes AI call summaries when those are on in Settings > Calling (unless Settings > Connections has an Anthropic or Gemini key, which they use first). Both use Anthropic's Claude Haiku 5.5 model, on your own Anthropic account: create a key at console.anthropic.com.">
        <SettingRow
          label="Anthropic API key for card scanning and AI call summaries"
          htmlFor="anthropic-key"
          hint={locked ? SANDBOX_LOCKED : state.has_key ? 'Stored encrypted. It is never shown again, only its last four characters.' : 'Checked with Anthropic before it is saved, then stored encrypted.'}
        >
          {state.key_unreadable && <div className="error">The saved key can't be opened on this server (its encryption key changed). Save the API key again.</div>}
          {!state.can_store_secrets ? (
            <div className="callout warn">This server can't store secrets yet (MASTER_ENCRYPTION_KEY is not set).</div>
          ) : (
            state.has_key && !replacing ? (
              <SavedSecret noun="Key" last={state.key_hint} busy={busy} locked={locked} onReplace={() => setReplacing(true)} onRemove={removeKey} />
            ) : (
              replacing ? (
                <>
                  <input
                    id="anthropic-key"
                    type="password"
                    autoComplete="off"
                    autoFocus={replacing}
                    placeholder={state.has_key ? 'Paste the new key' : 'sk-ant-...'}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                  <div className="key-row">
                    <button className="btn primary" disabled={busy || !key.trim()} onClick={() => put({ anthropic_key: key.trim() }, 'API key saved.')}>
                      {busy ? 'Checking…' : state.has_key ? 'Replace key' : 'Save key'}
                    </button>
                    <button className="btn ghost" disabled={busy} onClick={() => { setReplacing(false); setKey(''); }}>Cancel</button>
                  </div>
                </>
              ) : (
                <div className="key-row">
                  <input
                    id="anthropic-key"
                    type="password"
                    autoComplete="off"
                    autoFocus={replacing}
                    placeholder={state.has_key ? 'Paste the new key' : 'sk-ant-...'}
                    value={key}
                    onChange={(e) => setKey(e.target.value)}
                  />
                  <button className="btn primary" disabled={busy || !key.trim()} onClick={() => put({ anthropic_key: key.trim() }, 'API key saved.')}>
                    {busy ? 'Checking…' : state.has_key ? 'Replace key' : 'Save key'}
                  </button>
                </div>
              )
            )
          )}
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Extra fields"
        description="Contact properties the scanner reads off a card too, after its own fields: for example a department, a license number or a second phone. The hint tells Claude what to look for. Tesseract leaves them empty for people to fill in."
        actions={(
          <button className="btn small" disabled={fields.length >= MAX_EXTRA} onClick={() => setFields((list) => [...list, { property: '', label: '', hint: '' }])}>
            <Plus size={14} /> Add field
          </button>
        )}
      >
        {fields.length === 0 ? (
          <p className="muted">No extra fields. The scanner reads the name, title, company, email, phone and address.</p>
        ) : (
          <ol className="scan-extra-list">
            {fields.map((f, i) => {
              const taken = new Set(fields.filter((_, j) => j !== i).map((x) => x.property));
              const choices = contactProps.filter((p) => !taken.has(p.api_name));
              // a stored property that is gone or no longer usable still shows, so it can be removed
              const missing = f.property && !choices.some((p) => p.api_name === f.property);
              return (
                <li key={i} className="scan-extra-row">
                  <div className="scan-extra-fields">
                    <label className="field">
                      <span>Property</span>
                      <Select
                        value={f.property}
                        aria-label="Contact property"
                        onChange={(v) => setField(i, { property: v, ...(f.label && f.label !== labelOf(f.property) ? {} : { label: labelOf(v) }) })}
                        options={[
                          { value: '', label: 'Pick a contact property' },
                          ...(missing ? [{ value: f.property, label: `${f.property} (not usable)` }] : []),
                          ...choices.map((p) => ({ value: p.api_name, label: `${p.label} (${p.type})` }))
                        ]}
                      />
                    </label>
                    <label className="field">
                      <span>Label</span>
                      <input value={f.label} maxLength={63} onChange={(e) => setField(i, { label: e.target.value })} />
                    </label>
                    <label className="field wide">
                      <span>Hint for Claude</span>
                      <input value={f.hint} maxLength={200} placeholder="e.g. the department as printed, such as Sales or Finance" onChange={(e) => setField(i, { hint: e.target.value })} />
                    </label>
                  </div>
                  <div className="scan-extra-actions">
                    <button className="icon-btn" disabled={i === 0} aria-label="Move up" title="Move up" onClick={() => move(i, -1)}><ArrowUp size={16} /></button>
                    <button className="icon-btn" disabled={i === fields.length - 1} aria-label="Move down" title="Move down" onClick={() => move(i, 1)}><ArrowDown size={16} /></button>
                    <button className="icon-btn" aria-label="Remove" title="Remove" onClick={() => setFields((list) => list.filter((_, j) => j !== i))}><X size={16} /></button>
                  </div>
                </li>
              );
            })}
          </ol>
        )}
      </SettingsSection>

      <SaveBar dirty={dirty} error={error}>
        <button className="btn" disabled={!dirty || busy} onClick={() => { setDraft({ reader: state.reader }); setFields(state.extra_fields); }}>Discard</button>
        <button
          className="btn primary"
          disabled={!dirty || busy || !fieldsReady}
          title={fieldsReady ? undefined : 'Every extra field needs a property and a label.'}
          onClick={() => put({
            ...(draft.reader !== state.reader ? { reader: draft.reader } : {}),
            ...(fieldsDirty ? { extra_fields: fields.map((f) => ({ property: f.property, label: f.label.trim(), hint: f.hint.trim() })) } : {})
          }, 'Card scanner settings saved.')}
        >
          Save
        </button>
      </SaveBar>
    </SettingsPage>
  );
}
