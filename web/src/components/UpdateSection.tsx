import { useCallback, useEffect, useState } from 'react';
import { api, apiOnce } from '../lib/api';
import { useApp } from '../lib/app-context';
import { friendlyDateTime } from '../lib/date-format';
import { confirmDialog } from './confirm';
import { Spinner } from './Loading';
import { ServerNotes } from './ServerNotes';
import { SettingRow, SettingsSection } from './settings';

// Settings > ProfitPad, for Super Admins: the version this CRM runs and a
// button that installs the newest release (api/src/update.ts). The CRM goes
// away for a moment while it restarts, so a failed check here is not an error:
// it keeps asking until the server says how it went.

interface UpdateStatus {
  version: string | null;
  newest: string | null;
  // null: could not tell
  update_available: boolean | null;
  state: 'unavailable' | 'ready' | 'requested' | 'running' | 'ok' | 'error';
  step: string | null;
  finished_at: string | null;
  from: string | null;
  to: string | null;
  error: string | null;
  kind: 'update' | 'maintenance';
  server: string | null;
  maintenance: Maintenance;
}

// Weekly maintenance (api/src/maintenance.ts)
interface Maintenance { supported: boolean; enabled: boolean; time_zone: string | null; last_run_at: string | null; next_run_at: string | null }

const busyState = (s: UpdateStatus | null) => s?.state === 'requested' || s?.state === 'running';

export function UpdateSection() {
  const { toast } = useApp();
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // an update was started or seen running on this page
  const [watched, setWatched] = useState(false);
  const [away, setAway] = useState(false);
  const busy = busyState(status);

  const check = useCallback(async () => {
    try {
      const s = await apiOnce<UpdateStatus>('GET', '/v1/system/update');
      setStatus(s);
      setAway(false);
      if (busyState(s)) setWatched(true);
    } catch {
      setAway(true);
    }
  }, []);
  useEffect(() => { void check(); }, [check]);
  useEffect(() => {
    if (!busy) return;
    const t = setInterval(() => void check(), 5000);
    return () => clearInterval(t);
  }, [busy, check]);

  async function setWeekly(enabled: boolean) {
    setStarting(true);
    setError(null);
    try {
      const maintenance = await api<Maintenance>('PUT', '/v1/system/maintenance', { enabled });
      setStatus((s) => (s ? { ...s, maintenance } : s));
      toast(enabled ? 'Weekly maintenance turned on.' : 'Weekly maintenance turned off.');
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  async function update() {
    const ok = await confirmDialog('The CRM is unavailable to everyone for a minute or so while it restarts. Anything typed and not saved can be lost. The database is backed up first.', {
      title: 'Update the CRM now?', confirmLabel: 'Update now'
    });
    if (!ok) return;
    setStarting(true);
    setError(null);
    try {
      const started = await api<Partial<UpdateStatus>>('POST', '/v1/system/update');
      setStatus((s) => (s ? { ...s, ...started } : s));
      setWatched(true);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  }

  // nothing to say outside an install (local development)
  if (!status || (!status.version && status.state === 'unavailable')) return null;
  const updated = status.state === 'ok' && status.from !== status.to;
  return (
    <SettingsSection title="Version and updates" description="Only Super Admins see this. Updating installs the newest ProfitPad CRM release.">
      <SettingRow label="This CRM" hint={status.finished_at ? `Last ${status.kind === 'maintenance' ? 'weekly maintenance' : 'update'} ${friendlyDateTime(status.finished_at)}` : undefined}>
        <div className="key-row">
          <span>{status.version ? `Version ${status.version}` : 'Version unknown'}{status.update_available === false ? ' (newest)' : status.state !== 'unavailable' && !status.newest ? ' (could not check for a newer one)' : ''}</span>
          {/* only for a newer version; without an answer from GitHub the update could not run either */}
          {status.state !== 'unavailable' && !busy && status.update_available && (
            <button type="button" className="btn" disabled={starting} onClick={() => void update()}>
              Update to {status.newest}
            </button>
          )}
        </div>
      </SettingRow>
      {status.maintenance.supported && (
        <SettingRow
          label="Weekly maintenance"
          hint={<>
            On the night after Sunday, once nobody has used the CRM for 15 minutes, it installs the server's own updates and ProfitPad's newest stable release.
            {' '}The CRM can be away for a few minutes, and nothing happens in a week with nothing to install. Super Admins get an email when something was installed or went wrong.
            {status.maintenance.next_run_at && ` Next: ${friendlyDateTime(status.maintenance.next_run_at)} or later.`}
          </>}
        >
          <label><input type="checkbox" role="switch" checked={status.maintenance.enabled} disabled={busy || starting} onChange={(e) => void setWeekly(e.target.checked)} /> {status.maintenance.enabled ? 'On' : 'Off'}</label>
        </SettingRow>
      )}
      {error && <div className="error">{error}</div>}
      {busy && (
        <div className="update-progress" role="status">
          <Spinner />
          <div>
            <strong>{away ? 'Restarting the CRM' : status.step ?? 'Updating'}</strong>
            <span className="muted">This usually takes a minute or two. The page says when it is done.</span>
          </div>
        </div>
      )}
      {!busy && watched && status.state === 'ok' && (
        <div className="callout success" role="status">
          <span>
            {updated ? `Updated to version ${status.to}. ` : 'This is already the newest version. '}
            {updated && <button type="button" className="link-btn" onClick={() => window.location.reload()}>Reload the page to use it</button>}
          </span>
        </div>
      )}
      {!busy && status.state === 'error' && <div className="callout warn"><span>{status.kind === 'maintenance' ? 'The last weekly maintenance had a problem' : 'The last update did not finish'}: {status.error ?? 'no reason given.'}</span></div>}
      {status.state === 'unavailable' && (
        <ServerNotes>
          <p>To update from here, run the installer on the server once: <code>sudo bash install.sh</code> in the install folder. After that this page can do it.</p>
        </ServerNotes>
      )}
    </SettingsSection>
  );
}
