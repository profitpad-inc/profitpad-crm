import { useEffect, useState } from 'react';
import { Copy, ExternalLink, Globe, ShieldCheck } from 'lucide-react';
import { api, type CrmRecord } from '../lib/api';
import { useApp } from '../lib/app-context';
import { StatusPill } from './settings';
import { fileInfo, type FileInfo } from '../lib/files';
import { confirmDialog } from './confirm';

// Record page card for a file: the public link (on, copy, off). The file
// itself, with Open and Download, is in the middle column (FileViewer.tsx).
export function FileCard({ record }: { record: CrmRecord }) {
  const { toast } = useApp();
  const [file, setFile] = useState<FileInfo | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    let live = true;
    fileInfo([record.id]).then(([f]) => {
      if (live) setFile(f ?? null);
    }).catch((err) => live && setError((err as Error).message));
    return () => {
      live = false;
    };
  }, [record.id]);

  async function setPublic(on: boolean) {
    if (!on && !(await confirmDialog('Anyone who has it can no longer open the file.', { title: 'Turn off the public link?', confirmLabel: 'Turn off', danger: true }))) return;
    setBusy(true);
    setError(null);
    try {
      setFile(await api<FileInfo>(on ? 'POST' : 'DELETE', `/v1/files/${record.id}/public`));
      toast(on ? 'Public link on' : 'Public link off');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function setPhi(on: boolean) {
    if (!on && !(await confirmDialog('People who can see this file in the CRM, without permission to open PHI files, will be able to open it. This is recorded in the security log.', { title: 'Mark as not containing PHI?', confirmLabel: 'Not PHI', danger: true }))) return;
    if (on && file?.public_url && !(await confirmDialog('Files with PHI cannot have a public link, so the public link is turned off.', { title: 'Mark as containing PHI?', confirmLabel: 'Contains PHI' }))) return;
    setBusy(true);
    setError(null);
    try {
      setFile(await api<FileInfo>('PUT', `/v1/files/${record.id}/phi`, { contains_phi: on }));
      toast(on ? 'Marked as containing PHI' : 'Marked as not containing PHI');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast('Link copied');
    } catch {
      setError('Could not copy; select the link and copy it instead.');
    }
  }

  if (file && file.status !== 'ready') return null;

  return (
    <>
    <div className="card file-card">
      <div className="card-head">
        <span className="card-icon"><ShieldCheck size={15} strokeWidth={1.75} /></span>
        <h3>Health information</h3>
      </div>
      {file && (
        <label className="check">
          <input type="checkbox" checked={!!file.contains_phi} disabled={busy} onChange={(e) => setPhi(e.target.checked)} />
          Contains PHI
        </label>
      )}
      {file && (
        <div className="muted small">
          {file.contains_phi
            ? 'Opens only for roles allowed to open PHI files, who can read every contact it is associated with. Each opening is logged.'
            : 'Opens for anyone who can see it in the CRM.'}
        </div>
      )}
    </div>
    {!file?.contains_phi && (
    <div className="card file-card">
      <div className="card-head">
        <span className="card-icon"><Globe size={15} strokeWidth={1.75} /></span>
        <h3>Public link</h3>
        <span className="push-right">{file && <StatusPill tone={file.public_url ? 'on' : 'off'}>{file.public_url ? 'On' : 'Off'}</StatusPill>}</span>
      </div>
      {!file && !error && <div className="file-preview-skeleton short" aria-busy="true" aria-label="Loading public link" />}
      {file && (
        <>
          {file.public_url ? (
            <>
              <div className="public-link-row url">
                <input readOnly value={file.public_url} onFocus={(e) => e.target.select()} aria-label="Public link" />
                <button className="icon-btn" onClick={() => copy(file.public_url!)} aria-label="Copy link"><Copy size={15} /></button>
                <a className="icon-btn" href={file.public_url} target="_blank" rel="noreferrer" aria-label="Open public link"><ExternalLink size={15} /></a>
              </div>
              <div className="public-link-actions">
                <button className="btn small ghost danger-text" disabled={busy} onClick={() => setPublic(false)}>Turn off</button>
              </div>
            </>
          ) : (
            <>
              <div className="muted small">Only people who can see this file in the CRM can open it.</div>
              <div className="public-link-actions">
                <button className="btn small" disabled={busy} onClick={() => setPublic(true)}>Create public link</button>
              </div>
            </>
          )}
        </>
      )}
      {error && <div className="error">{error}</div>}
    </div>
    )}
    {file?.contains_phi && error && <div className="error">{error}</div>}
    </>
  );
}
