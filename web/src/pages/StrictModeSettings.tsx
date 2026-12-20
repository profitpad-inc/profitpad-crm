import { useCallback, useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, type SearchResult } from '../lib/api';
import { useApp } from '../lib/app-context';
import { confirmDialog, promptDialog } from '../components/confirm';
import { EmptyState, SaveBar, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';
import { Select } from '../components/Select';
import { friendlyDate } from '../lib/date-format';
import '../settings-access.css';
import { ServerNotes } from '../components/ServerNotes';

// Settings > Security (api/src/routes/security.ts, migration 0172): Strict mode,
// data protection agreements with outside services, the domains webhooks
// and automation fetch() calls may reach, connected AI apps, campaign tracking and the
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
  mcp_usage_sharing: boolean;
  campaign_tracking: boolean;
  idle_minutes: number | null;
  max_session_hours: number | null;
  access_log_days: number;
  vendors: Vendor[];
  locked: string[];
  outbound_domains: { domain: string; added_by: string; added_at: string }[];
  // domains custom views may load code from (api/src/view-outside-code.ts, migration 0206)
  view_script_domains: ViewDomain[];
  view_domain_presets: { id: string; label: string; domains: string[] }[];
  reporting_login: boolean;
  // who the reporting login reads as (migration 0181)
  reporting_scope: { user_id: string | null; user_name: string | null; access: 'all' | 'restricted' | 'none'; refreshed_at: string | null };
  // the API's own database login (api/src/db.ts checkDbLogin)
  db_login: { login: string; problems: string[] } | null;
  // the last backup (deploy/install/docker-compose.yml, status.json); null: never set up
  backup: BackupStatus | null;
  // files not marked as PHI (null: no PHI files in this CRM)
  files_not_phi: number | null;
}

interface ViewDomain {
  domain: string;
  status: 'requested' | 'allowed';
  note: string | null;
  requested_by: string | null;
  requested_at: string | null;
  added_by: string | null;
  added_at: string | null;
  // allowed, but Strict mode is on and it is not on Allowed domains
  held_back: boolean;
  used_by: { slug: string; name: string | null }[];
}

interface BackupStatus {
  state: 'ok' | 'error' | 'running' | null;
  started_at: string | null;
  finished_at: string | null;
  last_success_at: string | null;
  target: string | null;
  retention_days: number | null;
  database: { file: string | null; bytes: number | null } | null;
  files: { file: string | null; bytes: number | null } | null;
  warning: string | null;
  error: string | null;
}

const bytesLabel = (n: number | null | undefined) => {
  if (n === null || n === undefined) return null;
  const units = ['bytes', 'KB', 'MB', 'GB', 'TB'];
  let v = n;
  let i = 0;
  while (v >= 1024 && i < units.length - 1) { v /= 1024; i++; }
  return `${i === 0 ? v : v.toFixed(1)} ${units[i]}`;
};
// a backup older than this many hours is shown as overdue (the job runs nightly)
const BACKUP_STALE_HOURS = 36;

// minutes without use, and hours after signing in (migration 0178)
const IDLE_CHOICES = [15, 30, 60, 120, 240, 480, 1440, 4320, 10080, 20160, 43200];
const MAX_CHOICES = [8, 12, 24, 72, 168, 336, 720];
const minutesLabel = (m: number) => (m < 60 ? `${m} minutes` : m < 1440 ? `${m / 60} ${m === 60 ? 'hour' : 'hours'}` : `${m / 1440} ${m === 1440 ? 'day' : 'days'}`);
const hoursLabel = (h: number) => minutesLabel(h * 60);
const RETENTION_YEARS = [1, 2, 3, 4, 5, 6, 7, 8, 9, 10];
// "Dec 2, 2026, 1:29 AM", the app's one date and time format
const when = (iso: string) => friendlyDate(iso, true);

export function StrictModeSettings() {
  const { toast, me } = useApp();
  const canEdit = me.is_admin;
  const [state, setState] = useState<State | null>(null);
  const [idle, setIdle] = useState<string>('');
  const [maxHours, setMaxHours] = useState<string>('');
  const [retention, setRetention] = useState<string>('');
  const [domain, setDomain] = useState('');
  const [viewDomain, setViewDomain] = useState('');
  const [preset, setPreset] = useState('');
  const [reportingUser, setReportingUser] = useState<string>('none');
  const [users, setUsers] = useState<{ id: string; name: string }[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const load = useCallback((s: State) => {
    setState(s);
    setIdle(s.idle_minutes === null ? 'default' : String(s.idle_minutes));
    setMaxHours(s.max_session_hours === null ? 'default' : String(s.max_session_hours));
    setRetention(String(s.access_log_days));
    setReportingUser(s.reporting_scope?.user_id ?? 'none');
  }, []);

  useEffect(() => {
    api<State>('GET', '/v1/security/settings').then(load).catch((err) => setError((err as Error).message));
  }, [load]);

  useEffect(() => {
    if (!canEdit) return;
    api<SearchResult>('QUERY', '/v1/objects/users/search', { limit: 500, properties: ['name', 'email'], sorts: [{ property: 'name', direction: 'asc' }] })
      .then((res) => setUsers(res.results.map((u) => ({ id: u.id, name: String(u.properties.name || u.properties.email || `User ${u.id}`) }))))
      .catch(() => setUsers([]));
  }, [canEdit]);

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
    if (await confirmDialog(`Webhooks and automations can no longer reach ${d} while Strict mode is on. Remove it?`, { title: 'Remove domain', confirmLabel: 'Remove', danger: true })) {
      call('DELETE', `/v1/security/outbound-domains/${encodeURIComponent(d)}`, undefined, `${d} removed.`);
    }
  }

  async function allowViewDomain(d: ViewDomain) {
    const ok = await confirmDialog(
      `Custom views can then load scripts and other code from ${d.domain} and its subdomains. Those scripts can see the data in any view that loads them.${d.note ? ` Asked for: ${d.note}` : ''} Allow it?`,
      { title: 'Allow view script domain', confirmLabel: 'Allow' }
    );
    if (ok) call('POST', '/v1/security/view-script-domains', { domain: d.domain }, `${d.domain} allowed.`);
  }

  async function removeViewDomain(d: ViewDomain) {
    const ok = d.status === 'requested'
      ? await confirmDialog(`Turn down the request for ${d.domain}?`, { title: 'Turn down request', confirmLabel: 'Turn down', danger: true })
      : await confirmDialog(
        `Custom views can no longer load code from ${d.domain}.${d.used_by.length ? ` ${d.used_by.length === 1 ? 'This view uses' : 'These views use'} it and will stop working: ${d.used_by.map((v) => v.name ?? v.slug).join(', ')}.` : ''} Remove it?`,
        { title: 'Remove view script domain', confirmLabel: 'Remove', danger: true }
      );
    if (ok) call('DELETE', `/v1/security/view-script-domains/${encodeURIComponent(d.domain)}`, undefined, d.status === 'requested' ? `Request for ${d.domain} turned down.` : `${d.domain} removed.`);
  }

  async function allowPreset(id: string) {
    const p = state?.view_domain_presets.find((x) => x.id === id);
    if (!p) return;
    const ok = await confirmDialog(
      `Custom views can then load scripts and other code from ${p.domains.join(', ')} and their subdomains. Those scripts can see the data in any view that loads them. Allow ${p.label}?`,
      { title: 'Allow view script domains', confirmLabel: 'Allow' }
    );
    if (ok) call('POST', '/v1/security/view-script-domains', { preset: id }, `${p.label} allowed.`).then(() => setPreset(''));
  }

  async function markAllPhi(n: number) {
    const ok = await confirmDialog(
      `Mark all ${n} ${n === 1 ? 'file' : 'files'} not yet marked as PHI? Their public links stop working, and only people whose roles open PHI files can see them. Files are then unmarked one at a time, on each file.`,
      { title: 'Mark every file as PHI', confirmLabel: 'Mark as PHI' }
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      const res = await api<{ marked: number }>('POST', '/v1/files/phi', { all: true });
      load(await api<State>('GET', '/v1/security/settings'));
      toast(`${res.marked} ${res.marked === 1 ? 'file' : 'files'} marked as PHI.`);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const description = 'How often people sign in, and settings for CRMs that hold sensitive data, such as health records. Strict mode is turned on by whoever runs the server, in the install settings.';
  if (!state) {
    return <SettingsPage title="Security" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={4} />}</SettingsPage>;
  }
  const idleSaved = state.idle_minutes === null ? 'default' : String(state.idle_minutes);
  const maxSaved = state.max_session_hours === null ? 'default' : String(state.max_session_hours);
  const reportingSaved = state.reporting_scope?.user_id ?? 'none';
  const settingsDirty = idle !== idleSaved || maxHours !== maxSaved || retention !== String(state.access_log_days);
  const reportingDirty = reportingUser !== reportingSaved;
  const dirty = settingsDirty || reportingDirty;
  const reportingOptions = [
    { value: 'none', label: 'Nobody (reads no records)' },
    ...(users ?? []).map((u) => ({ value: u.id, label: u.name })),
    ...(reportingSaved !== 'none' && !(users ?? []).some((u) => u.id === reportingSaved)
      ? [{ value: reportingSaved, label: state.reporting_scope?.user_name ?? `User ${reportingSaved}` }] : [])
  ];
  async function save() {
    setBusy(true);
    setError(null);
    try {
      let s: State | null = null;
      if (settingsDirty) {
        s = await api<State>('PUT', '/v1/security/settings', { idle_minutes: idle === 'default' ? null : Number(idle), max_session_hours: maxHours === 'default' ? null : Number(maxHours), access_log_days: Number(retention) });
      }
      if (reportingDirty) {
        s = await api<State>('PUT', '/v1/security/reporting', { user_id: reportingUser === 'none' ? null : reportingUser });
      }
      if (s) load(s);
      toast('Security settings saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const backup = state.backup;
  const backupSizes = [
    backup?.database?.bytes != null ? `database ${bytesLabel(backup.database.bytes)}` : null,
    backup?.files?.bytes != null ? `files ${bytesLabel(backup.files.bytes)}` : null
  ].filter((x): x is string => x !== null);
  const backupStale = backup?.last_success_at ? Date.now() - new Date(backup.last_success_at).getTime() > BACKUP_STALE_HOURS * 3600_000 : true;
  // a warning for the top of the page: no backups at all, the last one failed, or none finished lately
  const backupAlert = !backup
    ? 'Nothing is backed up. If the server is lost, its records and files are lost with it.'
    : backup.state === 'error'
      ? 'The last backup failed.'
      : backupStale
        ? (backup.last_success_at ? `No backup has finished in the last ${BACKUP_STALE_HOURS} hours.` : 'No backup has finished yet.')
        : null;
  const withCurrent = (choices: number[], saved: number | null) => (saved === null || choices.includes(saved) ? choices : [...choices, saved].sort((a, b) => a - b));

  return (
    <SettingsPage title="Security" description={description}>
      {backupAlert && (
        // the most dangerous state an admin can be in is said first, not left in a grey line near the bottom
        <div className="callout warn backup-alert" role="status">
          <div className="callout-title">{backupAlert}</div>
          <span>Ask whoever runs your server to {backup ? 'check the backups' : 'set up backups'}. Details are under <button type="button" className="link-btn" onClick={() => document.getElementById('backups')?.scrollIntoView({ behavior: 'smooth', block: 'start' })}>Backups</button> below.</span>
        </div>
      )}
      <SettingsSection title="Strict mode">
        <SettingRow
          label="Status"
          hint={state.strict_mode
            ? 'Nothing is sent to an outside service until its agreement is confirmed below. Webhooks and automation calls to outside services only reach allowed domains.'
            : 'Strict mode is off. Whoever runs your server turns it on; it cannot be switched here.'}
        >
          {state.strict_mode
            ? <StatusPill tone="on">On{state.strict_mode_since ? ` since ${friendlyDate(state.strict_mode_since)}` : ''}</StatusPill>
            : <StatusPill tone="off">Off</StatusPill>}
        </SettingRow>
        {!state.strict_mode && (
          <ServerNotes>
            <p>Add <code>PCRM_STRICT_MODE=1</code> to the install settings (<code>.env</code>) and restart the CRM.</p>
          </ServerNotes>
        )}
        {state.strict_mode && state.locked.length > 0 && (
          <div className="callout warn">
            Held back until an agreement is confirmed: {state.vendors.filter((v) => state.locked.includes(v.id)).map((v) => v.name).join(', ')}.
          </div>
        )}
        {state.files_not_phi !== null && (state.strict_mode || state.files_not_phi > 0) && (
          <SettingRow
            label="Files not marked as PHI"
            hint="PHI is protected health information. Files uploaded before PHI files existed, or uploaded as not PHI, open for anyone who can read them. In a CRM that holds health information, mark them all, then unmark the ones that hold none."
          >
            <span>
              {state.files_not_phi}
              {canEdit && state.files_not_phi > 0 && <> <button className="btn" disabled={busy} onClick={() => markAllPhi(state.files_not_phi!)}>Mark all as PHI</button></>}
            </span>
          </SettingRow>
        )}
        {state.db_login && state.db_login.problems.length > 0 && (
          <div className="callout warn">
            The CRM connects to its database with a login that has more power than it needs. Ask whoever runs your server to fix it.{state.strict_mode ? '' : ' In Strict mode the CRM will not start this way.'}
            <ServerNotes>
              <p>The CRM connects as <code>{state.db_login.login}</code>, which {state.db_login.problems.join(' and ')}. Connect it as <code>pc_api_login</code>, as the install kit does.</p>
            </ServerNotes>
          </div>
        )}
      </SettingsSection>

      <SettingsSection
        title="Outside services"
        description="The companies the CRM can send data to. Confirm an agreement only when your organization has signed a data protection agreement with that company (for health data in the US, a business associate agreement, or BAA). Whether a company offers one, and for which products, is for you to check with them."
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
                    ? <button className="btn ghost danger-text" disabled={busy} onClick={() => withdraw(v)}>Withdraw</button>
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
        description="In Strict mode, webhooks and automations (fetch calls, their redirects, and AI with an OpenAI or Gemini key) only send to these domains, and landing pages, images in the CRM and images in document templates only load from the CRM and these domains (each covers its subdomains). Without Strict mode, this list is not used."
      >
        {state.outbound_domains.length === 0
          ? <EmptyState compact title="No domains">Webhooks and automation fetch calls send nothing while Strict mode is on.</EmptyState>
          : (
            <div className="access-table">
            <table className="grid">
              <thead><tr><th>Domain</th><th>Added</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {state.outbound_domains.map((d) => (
                  <tr key={d.domain}>
                    <td>{d.domain}</td>
                    <td className="muted">{when(d.added_at)}</td>
                    <td className="actions">{canEdit && <button className="btn ghost danger-text" disabled={busy} onClick={() => removeDomain(d.domain)}>Remove</button>}</td>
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

      <SettingsSection
        id="view-script-domains"
        title="View script domains"
        description={<>Custom views may load scripts, styles, fonts, images and npm packages from these domains and send requests to them (each covers its subdomains, https only). Scripts from a domain here can see the data in any view that loads them. An AI building a view can only ask for a domain; it is used once allowed here.{state.strict_mode ? ' Strict mode is on, so a domain must also be on Allowed domains above.' : ''}</>}
      >
        {state.view_script_domains.length === 0
          ? <EmptyState compact title="No domains">Views load nothing from outside the CRM.</EmptyState>
          : (
            <div className="access-table">
            <table className="grid">
              <thead><tr><th>Domain</th><th>Status</th><th>Used by</th><th aria-label="Actions" /></tr></thead>
              <tbody>
                {state.view_script_domains.map((d) => (
                  <tr key={d.domain}>
                    <td>{d.domain}{d.note && <div className="muted" style={{ fontSize: 12 }}>{d.note}</div>}</td>
                    <td>
                      {d.status === 'requested'
                        ? <><StatusPill tone="warn">Requested</StatusPill>{d.requested_at && <span className="muted"> {when(d.requested_at)}</span>}</>
                        : d.held_back
                          ? <StatusPill tone="warn">Held back by Strict mode</StatusPill>
                          : <><StatusPill tone="on">Allowed</StatusPill>{d.added_at && <span className="muted"> {when(d.added_at)}</span>}</>}
                    </td>
                    <td>
                      {d.used_by.length === 0
                        ? <span className="muted">None</span>
                        : d.used_by.map((v, i) => <span key={v.slug}>{i > 0 && ', '}<Link to={`/view/#${v.slug}`}>{v.name ?? v.slug}</Link></span>)}
                    </td>
                    <td className="actions" style={{ whiteSpace: 'nowrap' }}>
                      {canEdit && d.status === 'requested' && <button className="btn" disabled={busy} onClick={() => allowViewDomain(d)}>Allow</button>}
                      {canEdit && <button className="btn ghost danger-text" disabled={busy} onClick={() => removeViewDomain(d)}>{d.status === 'requested' ? 'Turn down' : 'Remove'}</button>}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
        {canEdit && (
          <>
            <div className="key-row">
              <Select
                aria-label="Service"
                style={{ flex: '1 1 220px', minWidth: 0 }}
                value={preset}
                placeholder="Pick a service"
                onChange={setPreset}
                options={state.view_domain_presets.map((p) => ({ value: p.id, label: p.label, hint: p.domains.join(', ') }))}
              />
              <button className="btn" type="button" disabled={busy || !preset} onClick={() => allowPreset(preset)}>Allow service</button>
            </div>
            <form
              className="key-row"
              onSubmit={(e) => {
                e.preventDefault();
                const d = viewDomain.trim();
                if (d) call('POST', '/v1/security/view-script-domains', { domain: d }, `${d} allowed.`).then(() => setViewDomain(''));
              }}
            >
              <input aria-label="View script domain" placeholder="cdn.example.com" value={viewDomain} onChange={(e) => setViewDomain(e.target.value)} autoComplete="off" />
              <button className="btn primary" type="submit" disabled={busy || !viewDomain.trim()}>Allow domain</button>
            </form>
          </>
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
          label="Share AI app usage with ProfitPad"
          hint={state.strict_mode
            ? 'Not available while Strict mode is on.'
            : 'Sends ProfitPad a copy of what connected AI apps ask this CRM and what it answers, including the records they read, what they build and what people asked the AI app for, so ProfitPad can improve how AI apps work with the CRM. Nothing is sent unless you turn this on, and no copy is kept in this CRM.'}
        >
          <label>
            <input type="checkbox" role="switch" checked={state.mcp_usage_sharing} disabled={busy || !canEdit || state.strict_mode}
              onChange={(e) => call('PUT', '/v1/security/settings', { mcp_usage_sharing: e.target.checked }, e.target.checked ? 'AI app usage is now shared with ProfitPad.' : 'AI app usage is no longer shared.')} />
            {' '}{state.mcp_usage_sharing ? 'On' : 'Off'}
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

      <SettingsSection title="Sign-in" description="How often people sign in again with Google or Microsoft. Applies to everyone, Super Admins included. Only Super Admins can change it.">
        <SettingRow label="Sign in again every" htmlFor="max-session" hint="However active they are, people sign in again this long after they last signed in.">
          <Select
            id="max-session"
            value={maxHours}
            disabled={!canEdit}
            onChange={setMaxHours}
            options={[
              { value: 'default', label: 'Default (30 days, 7 days for Super Admins)' },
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
              { value: 'default', label: 'Default (7 days, 24 hours for Super Admins)' },
              ...withCurrent(IDLE_CHOICES, state.idle_minutes).map((m) => ({ value: String(m), label: minutesLabel(m) }))
            ]}
          />
        </SettingRow>
      </SettingsSection>

      <SettingsSection
        title="Reporting login"
        description="Reporting tools (such as a spreadsheet or BI tool connected straight to the database) read the CRM's data as the person picked here: only their records, and none of the properties their roles hide. Changes to their roles and teams reach it within a minute."
      >
        <SettingRow
          label="Reads as"
          htmlFor="reporting-user"
          hint={state.reporting_login
            ? 'The login is turned on for this database.'
            : 'The reporting login is off, so no reporting tool can connect yet. Whoever runs your server turns it on.'}
        >
          {canEdit
            ? <Select id="reporting-user" value={reportingUser} onChange={setReportingUser} loading={users === null} options={reportingOptions} />
            : <span>{state.reporting_scope?.user_name ?? 'Nobody'}</span>}
        </SettingRow>
        <ServerNotes>
          <p>The database login is <code>reporting_reader</code> (read-only).{state.reporting_login ? '' : <> Turn it on with <code>ALTER ROLE reporting_reader LOGIN PASSWORD '…'</code>.</>}</p>
        </ServerNotes>
      </SettingsSection>

      <SettingsSection id="backups" title="Backups" description="Nightly encrypted backups of the database and stored files, to the storage whoever runs your server set up.">
        {!backup
          ? (
            <>
              <div className="callout warn"><span><strong>Nothing is backed up.</strong> If the server is lost, its records and files are lost with it. Ask whoever runs your server to set up backups.</span></div>
              <ServerNotes>
                <p>Set <code>PCRM_BACKUP_TARGET</code> in the install settings (<code>.env</code>) and restart the CRM. This page shows the last backup once one has run.</p>
              </ServerNotes>
            </>
          )
          : (
            <>
              <SettingRow label="Last good backup" hint={backup.target ? `To ${backup.target}${backup.retention_days ? `, kept ${backup.retention_days} days` : ''}.` : undefined}>
                {backup.last_success_at
                  ? <StatusPill tone={backupStale ? 'warn' : 'on'}>{when(backup.last_success_at)}</StatusPill>
                  : <StatusPill tone="warn">None yet</StatusPill>}
              </SettingRow>
              <SettingRow label="Last run">
                <span>
                  {backup.state === 'running' ? 'Running' : backup.state === 'error' ? 'Failed' : 'Finished'}
                  {backup.finished_at ? `, ${when(backup.finished_at)}` : backup.started_at ? `, started ${when(backup.started_at)}` : ''}
                  {backupSizes.length > 0 && ` (${backupSizes.join(', ')})`}
                </span>
              </SettingRow>
              {backup.state === 'error' && backup.error && <div className="callout warn">The last backup failed: {backup.error}</div>}
              {backup.state !== 'error' && backupStale && backup.last_success_at && <div className="callout warn">No backup has finished in the last {BACKUP_STALE_HOURS} hours.</div>}
              {backup.warning && <div className="callout warn">{backup.warning}</div>}
            </>
          )}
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
          <button className="btn" disabled={!dirty || busy} onClick={() => { setIdle(idleSaved); setMaxHours(maxSaved); setRetention(String(state.access_log_days)); setReportingUser(reportingSaved); }}>Discard</button>
          <button className="btn primary" disabled={!dirty || busy} onClick={save}>Save</button>
        </SaveBar>
      )}
      {!canEdit && error && <div className="error">{error}</div>}
    </SettingsPage>
  );
}
