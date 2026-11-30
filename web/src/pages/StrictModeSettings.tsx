import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog, promptDialog } from '../components/confirm';
import { EmptyState, SaveBar, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';

// Settings > Security (api/src/routes/security.ts, migration 0172): Strict mode,
// data protection agreements with outside services, the domains webhooks and
// view integrations may reach, connected AI apps, campaign tracking and the
// how often people sign in (Super Admins). Strict mode itself is turned on in the install's .env, so it
// is shown here but not switched.

interface Vendor {
  id: string;
  name: string;
  used_for: string;
  in_use: boolean;
  agreement: { confirmed_by: string; confirmed_at: string; note: string | null } | null;
  locked: boolean;
}

interface State {
  strict_mode: boolean;
  strict_mode_since: string | null;
  mcp_enabled: boolean;
  campaign_tracking: boolean;
  idle_minutes: number | null;
  max_session_hours: number | null;
  access_log_days: number;
  vendors: Vendor[];
  locked: string[];
  outbound_domains: { domain: string; added_by: string; added_at: string }[];
  reporting_login: boolean;
}

// minutes without use, and hours after signing in (migration 0178)
const IDLE_CHOICES = [15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 20160, 43200];
const MAX_CHOICES = [8, 12, 24, 72, 168, 336, 720];
const minutesLabel = (m: number) => (m < 60 ? `${m} minutes` : m < 1440 ? `${m / 60} ${m === 60 ? 'hour' : 'hours'}` : `${m / 1440} ${m === 1440 ? 'day' : 'days'}`);
const hoursLabel = (h: number) => minutesLabel(h * 60);
const RETENTION_YEARS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
const when = (iso: string) => new Date(iso).toLocaleString();

export function StrictModeSettings() {
  const { toast, me } = useApp();
  const canEdit = me.is_admin;
  const [state, setState] = useState<State | null>(null);
  const [idle, setIdle] = useState<string>('');
  const [maxHours, setMaxHours] = useState<string>('');
  const [retention, setRetention] = useState<string>('');
  const [domain, setDomain] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback((s: State) => {
    setState(s);
    setIdle(s.idle_minutes === null ? 'default' : String(s.idle_minutes));
    setMaxHours(s.max_session_hours === null ? 'default' : String(s.max_session_hours));
    setRetention(String(s.access_log_days));
  }, []);

  useEffect(() => {
    api<State>('GET', '/v1/security/settings').then(load).catch((err) => setError((err as Error).message));
  }, [load]);

  async function call(method: string, path: string, body: unknown, done: string) {
    setBusy(true);
    setError(null);
    try {
      load(await api<State>(method, path, body));
      toast(done);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function confirmAgreement(v: Vendor) {
    const note = await promptDialog(
      `Confirm that your organization has a signed data protection agreement (such as a BAA) with ${v.name} that covers the data the CRM sends it. This is recorded in the security log with your name.`,
      { title: `Agreement with ${v.name}`, label: 'Where the agreement is kept', placeholder: 'Signed BAA, 2026-11-30, in the legal drive', confirmLabel: 'Confirm agreement', maxLength: 500 }
    );
    if (note) call('PUT', `/v1/security/vendor-agreements/${v.id}`, { note }, `Agreement with ${v.name} confirmed.`);
  }

  async function withdraw(v: Vendor) {
    const ok = await confirmDialog(
      state?.strict_mode
        ? `The CRM stops sending anything to ${v.name} right away. Withdraw the agreement?`
        : `Withdraw the agreement with ${v.name}? It matters once Strict mode is on.`,
      { title: 'Withdraw agreement', confirmLabel: 'Withdraw', danger: true }
    );
    if (ok) call('DELETE', `/v1/security/vendor-agreements/${v.id}`, undefined, `Agreement with ${v.name} withdrawn.`);
  }

  async function removeDomain(d: string) {
    if (await confirmDialog(`Webhooks and view integrations can no longer reach ${d} while Strict mode is on. Remove it?`, { title: 'Remove domain', confirmLabel: 'Remove', danger: true })) {
      call('DELETE', `/v1/security/outbound-domains/${encodeURIComponent(d)}`, undefined, `${d} removed.`);
    }
  }

  const description = 'How often people sign in, and settings for CRMs that hold sensitive data, such as health records. Strict mode is turned on by whoever runs the server, in the install settings.';
  if (!state) {
    return <SettingsPage title="Security" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={4} />}</SettingsPage>;
  }
  const idleSaved = state.idle_minutes === null ? 'default' : String(state.idle_minutes);
  const maxSaved = state.max_session_hours === null ? 'default' : String(state.max_session_hours);
  const dirty = idle !== idleSaved || maxHours !== maxSaved || retention !== String(state.access_log_days);
  const withCurrent = (choices: number[], saved: number | null) => (saved === null || choices.includes(saved) ? choices : [...choices, saved].sort((a, b) => a - b));

  return (
    <SettingsPage title="Security" description={description}>
      <SettingsSection title="Strict mode">
        <SettingRow
          label="Status"
          hint={state.strict_mode
            ? 'Nothing is sent to an outside service until its agreement is confirmed below. Webhooks and view integrations only reach allowed domains.'
            : 'To turn it on, the server admin adds PCRM_STRICT_MODE=1 to the install settings (.env) and restarts the CRM.'}
        >
          {state.strict_mode
            ? <StatusPill tone="on">On{state.strict_mode_since ? ` since ${new Date(state.strict_mode_since).toLocaleDateString()}` : ''}</StatusPill>
            : <StatusPill tone="off">Off</StatusPill>}
        </SettingRow>
        {state.strict_mode && state.locked.length > 0 && (
          <div className="callout warn">
            Held back until an agreement is confirmed: {state.vendors.filter((v) => state.locked.includes(v.id)).map((v) => v.name).join(', ')}.
          </div>
        )}
        {state.strict_mode && state.reporting_login && (
          <div className="callout warn">
            The read-only reporting login (reporting_reader) can sign in to the database. It reads every record, whatever the roles and hidden properties allow. The server admin can turn it off with ALTER ROLE reporting_reader NOLOGIN.
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        title="Outside services"
        description="Confirm an agreement only when your organization has signed one with that company. Whether a company offers one, and for which products, is for you to check with them."
      >
        <div className="access-table">
        <table className="grid">
          <thead>
            <tr><th>Service</th><th>Used for</th><th>Agreement</th><th aria-label="Actions" /></tr>
          </thead>
          <tbody>
            {state.vendors.map((v) => (
              <tr key={v.id}>
                <td>
                  {v.name}
                  {v.in_use && <> <StatusPill tone="info">Set up</StatusPill></>}
                </td>
                <td>{v.used_for}</td>
                <td>
                  {v.agreement
                    ? <><StatusPill tone="on">Confirmed</StatusPill> <span className="muted">{when(v.agreement.confirmed_at)}{v.agreement.note ? `, ${v.agreement.note}` : ''}</span></>
                    : v.locked ? <StatusPill tone={v.in_use ? 'warn' : 'off'}>Held back</StatusPill> : <span className="muted">None</span>}
                </td>
                <td className="actions">
                  {canEdit && (v.agreement
                    ? <button className="btn ghost" disabled={busy} onClick={() => withdraw(v)}>Withdraw</button>
                    : <button className="btn" disabled={busy} onClick={() => confirmAgreement(v)}>Confirm agreement</button>)}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        </div>
      </SettingsSection>

      <SettingsSection
        title="Allowed domains"
        description="In Strict mode, webhooks and view integrations only send to these domains (each covers its subdomains). Without Strict mode, this list is not used."
      >
        {state.outbound_domains.length === 0
          ? <EmptyState compact title="No domains">Webhooks and view integrations send nothing while Strict mode is on.</EmptyState>
          : (
            <div className="access-table">
            <table className="grid">
              <thead><tr><th>Domain</th><th>Added</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {state.outbound_domains.map((d) => (
                  <tr key={d.domain}>
                    <td>{d.domain}</td>
                    <td className="muted">{when(d.added_at)}</td>
                    <td className="actions">{canEdit && <button className="btn ghost" disabled={busy} onClick={() => removeDomain(d.domain)}>Remove</button>}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        {canEdit && (
          <form
            className="key-row"
            onSubmit={(e) => {
              e.preventDefault();
              const d = domain.trim();
              if (d) call('POST', '/v1/security/outbound-domains', { domain: d }, `${d} added.`).then(() => setDomain(''));
            }}
          >
            <input aria-label="Domain" placeholder="hooks.example.com" value={domain} onChange={(e) => setDomain(e.target.value)} autoComplete="off" />
            <button className="btn primary" type="submit" disabled={busy || !domain.trim()}>Add domain</button>
          </form>
        )}
      </SettingsSection>

      <SettingsSection title="Apps and tracking">
        <SettingRow
          label="Connected AI apps (MCP)"
          hint="Lets people connect AI apps such as Claude or ChatGPT, which then read and change what those people can see. Turning it off stops every connected app right away."
        >
          <label>
            <input type="checkbox" role="switch" checked={state.mcp_enabled} disabled={busy || !canEdit}
              onChange={(e) => call('PUT', '/v1/security/settings', { mcp_enabled: e.target.checked }, e.target.checked ? 'Connected AI apps turned on.' : 'Connected AI apps turned off.')} />
            {' '}{state.mcp_enabled ? 'On' : 'Off'}
          </label>
        </SettingRow>
        <SettingRow
          label="Campaign open and click tracking"
          hint="Postmark records when campaign emails are opened and their links clicked. Off sends campaigns without it."
        >
          <label>
            <input type="checkbox" role="switch" checked={state.campaign_tracking} disabled={busy || !canEdit}
              onChange={(e) => call('PUT', '/v1/security/settings', { campaign_tracking: e.target.checked }, e.target.checked ? 'Campaign tracking turned on.' : 'Campaign tracking turned off.')} />
            {' '}{state.campaign_tracking ? 'On' : 'Off'}
          </label>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Sign-in" description="How often people sign in again with Google or Microsoft. Applies to everyone, admins included. Only Super Admins can change it.">
        <SettingRow label="Sign in again every" htmlFor="max-session" hint="However active they are, people sign in again this long after they last signed in.">
          <Select
            id="max-session"
            value={maxHours}
            disabled={!canEdit}
            onChange={setMaxHours}
            options={[
              { value: 'default', label: 'Default (30 days, 7 days for admins)' },
              ...withCurrent(MAX_CHOICES, state.max_session_hours).map((h) => ({ value: String(h), label: hoursLabel(h) }))
            ]}
          />
        </SettingRow>
        <SettingRow label="Sign out after no use for" htmlFor="idle-minutes" hint="Applies to everyone signed in with a browser. Two minutes before, they are asked whether to stay signed in.">
          <Select
            id="idle-minutes"
            value={idle}
            disabled={!canEdit}
            onChange={setIdle}
            options={[
              { value: 'default', label: 'Default (7 days, 24 hours for admins)' },
              ...withCurrent(IDLE_CHOICES, state.idle_minutes).map((m) => ({ value: String(m), label: minutesLabel(m) }))
            ]}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Record views">
        <SettingRow
          label="Keep the log of who opened records for"
          htmlFor="access-log-days"
          hint="In Strict mode the CRM notes who opened each record, once an hour per person, shown under Changes on the record. Older entries are removed each day."
        >
          <Select
            id="access-log-days"
            value={retention}
            disabled={!canEdit}
            onChange={setRetention}
            options={RETENTION_YEARS.map((y) => ({ value: String(y * 365), label: `${y} ${y === 1 ? 'year' : 'years'}` }))
              .concat(RETENTION_YEARS.some((y) => y * 365 === state.access_log_days) ? [] : [{ value: String(state.access_log_days), label: `${state.access_log_days} days` }])}
          />
        </SettingRow>
      </SettingsSection>

      {canEdit && (
        <SaveBar dirty={dirty} error={error}>
          <button className="btn" disabled={!dirty || busy} onClick={() => { setIdle(idleSaved); setMaxHours(maxSaved); setRetention(String(state.access_log_days)); }}>Discard</button>
          <button className="btn primary" disabled={!dirty || busy}
            onClick={() => call('PUT', '/v1/security/settings', { idle_minutes: idle === 'default' ? null : Number(idle), max_session_hours: maxHours === 'default' ? null : Number(maxHours), access_log_days: Number(retention) }, 'Security settings saved.')}>Save</button>
        </SaveBar>
      )}
      {!canEdit && error && <div className="error">{error}</div>}
    </SettingsPage>
  );
}
