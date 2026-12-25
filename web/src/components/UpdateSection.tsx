import { useCallback, useEffect, useState } from 'react';
import { api } from '../lib/api';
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
  state: 'unavailable' | 'ready' | 'requested' | 'running' | 'ok' | 'error';
  step: string | null;
  finished_at: string | null;
  from: string | null;
  to: string | null;
  error: string | null;
}

const busyState = (s: UpdateStatus | null) => s?.state === 'requested' || s?.state === 'running';

export function UpdateSection() {
  const [status, setStatus] = useState<UpdateStatus | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [starting, setStarting] = useState(false);
  // an update was started or seen running on this page
  const [watched, setWatched] = useState(false);
  const [away, setAway] = useState(false);
  const busy = busyState(status);

  const check = useCallback(async () => {
    try {
      const s = await api<UpdateStatus>('GET', '/v1/system/update');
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

  async function update() {
    const ok = await confirmDialog('The CRM is unavailable to everyone for a minute or so while it restarts. Anything typed and not saved can be lost. The database is backed up first.', {
      title: 'Update the CRM now?', confirmLabel: 'Update now'
    });
    if (!ok) return;
    setStarting(true);
    setError(null);
    try {
      setStatus(await api<UpdateStatus>('POST', '/v1/system/update'));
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
      <SettingRow label="This CRM" hint={status.finished_at ? `Last update ${friendlyDateTime(status.finished_at)}` : undefined}>
        <div className="key-row">
          <span>{status.version ? `Version ${status.version}` : 'Version unknown'}</span>
          {status.state !== 'unavailable' && (
            <button type="button" className="btn" disabled={busy || starting} onClick={() => void update()}>
              {busy ? 'Updating…' : 'Update to the newest version'}
            </button>
          )}
        </div>
      </SettingRow>
      {error && <div className="error">{error}</div>}
      {busy && (
        <div className="callout" role="status">
          <span><Spinner /> {away ? 'The CRM is restarting. This page keeps checking and says when it is back.' : `${status.step ?? 'Updating'}…`}</span>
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
      {!busy && status.state === 'error' && <div className="callout warn"><span>The last update did not finish: {status.error ?? 'no reason given.'}</span></div>}
      {status.state === 'unavailable' && (
        <ServerNotes>
          <p>To update from here, run the installer on the server once: <code>sudo bash install.sh</code> in the install folder. After that this page can do it.</p>
        </ServerNotes>
      )}
    </SettingsSection>
  );
}
