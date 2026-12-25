import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, API_BASE } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog } from '../components/confirm';
import { DatePicker, localToday } from '../components/DatePicker';
import { Select } from '../components/Select';
import { SaveBar, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import '../settings-access.css';

// Settings > Automations (api/src/automations/settings.ts): the switch that
// stops every automation, how long execution history keeps what (full
// detail, what keep() picked, the summary), the AI key and monthly cap, how
// deep automations may call each other, and the daily export of history to
// S3-compatible storage. Super Admins change them; others read them.

interface State {
  enabled: boolean;
  full_days: number;
  partial_days: number;
  summary_days: number | null;
  ai_connection: string | null;
  ai_monthly_cap_usd: number | null;
  ai_spent_this_month_usd: number;
  max_chain_depth: number;
  export_enabled: boolean;
  export_approved: boolean;
  export_connection: string | null;
  export_prefix: string;
  last_export_day: string | null;
  last_export_error: string | null;
  active_runs: number;
  failed_today: number;
}

type Draft = Pick<State, 'enabled' | 'full_days' | 'partial_days' | 'summary_days' | 'ai_connection' | 'ai_monthly_cap_usd' | 'max_chain_depth' | 'export_enabled' | 'export_connection' | 'export_prefix'>;
const KEYS: (keyof Draft)[] = ['enabled', 'full_days', 'partial_days', 'summary_days', 'ai_connection', 'ai_monthly_cap_usd', 'max_chain_depth', 'export_enabled', 'export_connection', 'export_prefix'];
const pick = (s: State): Draft => Object.fromEntries(KEYS.map((k) => [k, s[k]])) as Draft;

interface Conn {
  name: string;
  type: string;
  ready: boolean;
  destination_revision?: string;
  settings?: { bucket?: string; region?: string; endpoint?: string; access_key_id?: string };
}
const PROVIDER: Record<string, string> = { anthropic: 'Anthropic', openai: 'OpenAI', gemini: 'Gemini', s3: 'S3' };

export function AutomationSettings() {
  const { toast, me } = useApp();
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [conns, setConns] = useState<Conn[]>([]);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [from, setFrom] = useState(localToday(new Date(Date.now() - 7 * 864e5)));
  const [to, setTo] = useState(localToday());
  const admin = me.is_admin;

  const loadConns = () => api<{ results: Conn[] }>('GET', '/v1/connections').then((r) => setConns(r.results)).catch(() => undefined);
  useEffect(() => {
    api<State>('GET', '/v1/automation-settings').then((s) => { setState(s); setDraft(pick(s)); }).catch((e: Error) => setError(e.message));
    void loadConns();
  }, []);

  const exportTarget = conns.find((c) => c.name === draft?.export_connection && c.type === 's3');

  async function save(approve = false) {
    if (!state || !draft) return;
    if (state.enabled && !draft.enabled && !(await confirmDialog('No automation starts new runs until this is on again. Runs already going finish.', { title: 'Stop all automations?', confirmLabel: 'Stop all', danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      const changed = Object.fromEntries(KEYS.filter((k) => draft[k] !== state[k]).map((k) => [k, draft[k]]));
      if (draft.export_enabled && (approve || !state.export_enabled || draft.export_connection !== state.export_connection)) {
        if (!exportTarget?.ready || !exportTarget.destination_revision) throw new Error('Choose an S3 connection with a key before approving history export.');
        changed.export_destination_revision = exportTarget.destination_revision;
      }
      const s = await api<State>('PUT', '/v1/automation-settings', changed);
      setState(s);
      setDraft(pick(s));
      toast('Automation settings saved');
    } catch (e) {
      setError((e as Error).message);
      // the bucket or key may have changed since this page opened: show the current one
      void loadConns();
    } finally {
      setBusy(false);
    }
  }

  const description = <>Rules for every automation at once: whether they run, how much run history is kept, and which AI key they use. The automations themselves are written by an AI connected to the CRM and listed under <Link to="/objects/automations">Automations</Link>.</>;
  if (!state || !draft) return <SettingsPage title="Automations" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={4} />}</SettingsPage>;
  const dirty = KEYS.some((k) => draft[k] !== state[k]);
  const num = (k: keyof Draft, v: string, nullable = false) => setDraft({ ...draft, [k]: v === '' && nullable ? null : Number(v) });
  const options = (...types: string[]) => [{ value: '', label: 'None' }, ...conns.filter((c) => types.includes(c.type)).map((c) => ({ value: c.name, label: `${c.name} (${PROVIDER[c.type] ?? c.type})${c.ready ? '' : ', no key yet'}` }))];

  return (
    <SettingsPage title="Automations" description={description}>
      <SettingsSection title="Running">
        <SettingRow label="Automations run" hint="Off stops every automation's triggers at once (runs from views and tests still work).">
          <label className="switch-row"><input type="checkbox" role="switch" disabled={!admin} checked={draft.enabled} onChange={(e) => setDraft({ ...draft, enabled: e.target.checked })} /> {draft.enabled ? 'On' : 'Stopped'}</label>
        </SettingRow>
        <SettingRow label="Now">
          <StatusPill tone={state.active_runs ? 'info' : 'off'}>{state.active_runs} active runs</StatusPill>{' '}
          <StatusPill tone={state.failed_today ? 'failed' : 'off'}>{state.failed_today} failed today</StatusPill>
        </SettingRow>
        <SettingRow label="Calls between automations" htmlFor="chain" hint="How many automations deep a chain may go (one changing a record that starts another), before it stops.">
          <input id="chain" type="number" min={1} max={20} disabled={!admin} value={draft.max_chain_depth} onChange={(e) => num('max_chain_depth', e.target.value)} />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Execution history" description="Each automation can keep less, never more. The summary (status, timings, record ids, errors, AI cost) is small.">
        <SettingRow label="Full detail" htmlFor="full" hint="Request and response bodies, query rows, AI prompts and answers.">
          <span className="input-suffix"><input id="full" type="number" min={0} max={365} disabled={!admin} value={draft.full_days} onChange={(e) => num('full_days', e.target.value)} /> days</span>
        </SettingRow>
        <SettingRow label="What keep() picked" htmlFor="partial" hint="The parts of each step the automation chose to keep, such as ids.">
          <span className="input-suffix"><input id="partial" type="number" min={0} max={3650} disabled={!admin} value={draft.partial_days} onChange={(e) => num('partial_days', e.target.value)} /> days</span>
        </SettingRow>
        <SettingRow label="Summary" htmlFor="summary" hint="Blank keeps it forever.">
          <span className="input-suffix"><input id="summary" type="number" min={1} disabled={!admin} placeholder="Forever" value={draft.summary_days ?? ''} onChange={(e) => num('summary_days', e.target.value, true)} /> days</span>
        </SettingRow>
        <SettingRow label="Daily export" hint="Every day's runs, with full detail, go to an S3-compatible bucket as gzipped JSON lines before they leave a tier. With export on, nothing is cleared before its day was exported.">
          <label className="switch-row"><input type="checkbox" role="switch" disabled={!admin} checked={draft.export_enabled} onChange={(e) => setDraft({ ...draft, export_enabled: e.target.checked })} /> {draft.export_enabled ? 'On' : 'Off'}</label>
        </SettingRow>
        {draft.export_enabled && (
          <>
            <SettingRow label="Bucket" hint={<>An s3 connection (<Link to="/settings/connections">Connections</Link>).</>}>
              <Select value={draft.export_connection ?? ''} disabled={!admin} onChange={(v) => setDraft({ ...draft, export_connection: v || null })} options={options('s3')} />
              {admin && exportTarget?.settings && (
                <div className="small">{exportTarget.settings.bucket} · {exportTarget.settings.endpoint ?? 'AWS S3'} · {exportTarget.settings.region} · Key ID: {exportTarget.settings.access_key_id}</div>
              )}
              {admin && state.export_enabled && !state.export_approved && !dirty && (
                <button className="btn" disabled={busy || !exportTarget?.ready} onClick={() => void save(true)}>Approve destination</button>
              )}
            </SettingRow>
            <SettingRow label="Folder in the bucket" htmlFor="prefix">
              <input id="prefix" disabled={!admin} value={draft.export_prefix} onChange={(e) => setDraft({ ...draft, export_prefix: e.target.value })} />
            </SettingRow>
          </>
        )}
        {state.export_enabled && (
          <SettingRow label="Last export">
            {state.last_export_day ? `Through ${state.last_export_day}` : 'Not yet'}
            {!state.export_approved && <div className="error small">Export is paused until a Super Admin approves the destination.</div>}
            {state.last_export_error && <div className="error small">{state.last_export_error}</div>}
          </SettingRow>
        )}
        {admin && (
          <SettingRow label="Download history" hint="Runs and steps for the dates, as gzipped JSON lines (up to 92 days).">
            <span className="key-row">
              <DatePicker value={from} onChange={setFrom} ariaLabel="From" />
              <DatePicker value={to} onChange={setTo} ariaLabel="To" />
              <a className="btn" href={`${API_BASE}/v1/automation-runs/export?from=${from}&to=${to}`}>Download</a>
            </span>
          </SettingRow>
        )}
      </SettingsSection>

      <SettingsSection title="AI" description="The ai() action in automations uses your own key for Anthropic (Claude), OpenAI or Google Gemini, stored as a connection. The one picked here is the default; an automation can name another.">
        <SettingRow label="Default AI key" hint={<>An Anthropic, OpenAI or Gemini connection (<Link to="/settings/connections">Connections</Link>). None picked: the first Anthropic one.</>}>
          <Select value={draft.ai_connection ?? ''} disabled={!admin} onChange={(v) => setDraft({ ...draft, ai_connection: v || null })} options={options('anthropic', 'openai', 'gemini')} />
        </SettingRow>
        <SettingRow label="Monthly cap" htmlFor="cap" hint={`Estimated spend this month: US$${state.ai_spent_this_month_usd.toFixed(2)}. Only Claude calls are priced; OpenAI and Gemini calls and web searches are not counted. Blank: no cap.`}>
          <span className="input-suffix">US$ <input id="cap" type="number" min={0} step="1" disabled={!admin} placeholder="No cap" value={draft.ai_monthly_cap_usd ?? ''} onChange={(e) => num('ai_monthly_cap_usd', e.target.value, true)} /></span>
        </SettingRow>
      </SettingsSection>

      {admin && (
        <SaveBar dirty={dirty} error={error}>
          <button className="btn" disabled={!dirty || busy} onClick={() => setDraft(pick(state))}>Discard</button>
          <button className="btn primary" disabled={!dirty || busy} onClick={() => void save()}>Save</button>
        </SaveBar>
      )}
      {!admin && error && <div className="error">{error}</div>}
    </SettingsPage>
  );
}
