import { useEffect, useState } from 'react';
import { api, API_BASE, ApiError, failureMessage } from '../lib/api';
import { Modal } from './ui';
import { Loading } from './Loading';

// A person's GDPR requests from a contact's actions menu (Super Admins only;
// api/src/routes/personal-data.ts, docs/gdpr.md): download everything the CRM
// holds about them as a ZIP, and erase them.

interface PlanGroup { object: string; label: string; count: number }
interface ErasePreview {
  contact: { id: string; name: string | null };
  erase: PlanGroup[];
  keep_shared: PlanGroup[];
  unassociate: PlanGroup[];
  addresses: number;
  page_views: number;
  campaign_sends: number;
  email_events: number;
}

const plural = (n: number, one: string, many: string) => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const groupText = (g: PlanGroup) => `${g.count.toLocaleString()} ${g.label.toLowerCase()}`;

// Downloads the ZIP (GET /v1/objects/contacts/{id}/personal-data).
export async function downloadPersonalData(id: string): Promise<void> {
  const res = await fetch(`${API_BASE}/v1/objects/contacts/${id}/personal-data`, { credentials: 'include' });
  if (!res.ok) {
    const data = await res.json().catch(() => null) as { message?: string; error?: string } | null;
    throw new ApiError(res.status, failureMessage(res.status, data?.message), data?.error);
  }
  const blob = await res.blob();
  const name = /filename="([^"]+)"/.exec(res.headers.get('content-disposition') ?? '')?.[1] ?? `personal-data-contact-${id}.zip`;
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  URL.revokeObjectURL(url);
}

const CONFIRM_WORD = 'ERASE';

export function EraseContactModal({ id, onClose, onErased }: { id: string; onClose: () => void; onErased: () => void }) {
  const [preview, setPreview] = useState<ErasePreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [typed, setTyped] = useState('');
  const [busy, setBusy] = useState(false);
  const [downloading, setDownloading] = useState(false);

  useEffect(() => {
    api<ErasePreview>('GET', `/v1/objects/contacts/${id}/erase-preview`).then(setPreview).catch((err) => setError((err as Error).message));
  }, [id]);

  async function erase() {
    setBusy(true);
    setError(null);
    try {
      await api('POST', `/v1/objects/contacts/${id}/erase`, { confirm: id });
      onErased();
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  async function download() {
    setDownloading(true);
    setError(null);
    try {
      await downloadPersonalData(id);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDownloading(false);
    }
  }

  const name = preview?.contact.name || 'this person';
  const tracking = preview && [
    preview.page_views > 0 && plural(preview.page_views, 'page view', 'page views'),
    preview.campaign_sends > 0 && plural(preview.campaign_sends, 'campaign email sent', 'campaign emails sent'),
    preview.email_events > 0 && plural(preview.email_events, 'email event', 'email events')
  ].filter(Boolean) as string[];

  return (
    <Modal
      title={`Erase ${name}?`}
      onClose={busy ? () => undefined : onClose}
      locked={busy}
      footer={<>
        <button className="btn" onClick={onClose} disabled={busy}>Cancel</button>
        <button className="btn danger" onClick={erase} disabled={!preview || busy || typed.trim().toUpperCase() !== CONFIRM_WORD}>
          {busy ? 'Erasing…' : 'Erase for good'}
        </button>
      </>}
    >
      {!preview && !error && <Loading />}
      {preview && (
        <div className="erase-preview">
          <p>
            For a request to be forgotten (GDPR right to erasure). Everything below is wiped and cannot be brought back.
            If the person also asked for a copy of their data, download it first.
          </p>
          <button className="btn small" onClick={download} disabled={downloading}>
            {downloading ? 'Preparing…' : 'Download their data first'}
          </button>
          <h3>Erased</h3>
          <ul>
            <li>The contact{preview.addresses > 0 ? ` and ${plural(preview.addresses, 'email address', 'email addresses')}` : ''}, with its change history</li>
            {preview.erase.map((g) => <li key={g.object}>{groupText(g)}</li>)}
            {tracking && tracking.length > 0 && <li>{tracking.join(', ')}</li>}
          </ul>
          {preview.keep_shared.length > 0 && (
            <>
              <h3>Kept, because another contact is on them</h3>
              <ul>{preview.keep_shared.map((g) => <li key={g.object}>{groupText(g)}</li>)}</ul>
            </>
          )}
          {preview.unassociate.length > 0 && (
            <>
              <h3>Kept, no longer associated with {name}</h3>
              <ul>{preview.unassociate.map((g) => <li key={g.object}>{groupText(g)}</li>)}</ul>
            </>
          )}
          <p className="muted small">
            A one-way hash of each email address is kept, so that if the address is imported or added again later, that
            contact is opted out of marketing email. The same happens if the address comes in through a form or a booking.
            You can opt the person back in with a reason. The erase is recorded in the security log without any of their data. Backups keep their data until
            they expire.
          </p>
          <label className="field">
            <span>Type {CONFIRM_WORD} to confirm</span>
            <input value={typed} onChange={(e) => setTyped(e.target.value)} autoComplete="off" disabled={busy} aria-label={`Type ${CONFIRM_WORD} to confirm`} />
          </label>
        </div>
      )}
      {error && <div className="error">{error}</div>}
    </Modal>
  );
}
