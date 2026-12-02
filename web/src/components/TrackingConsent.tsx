import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { Select } from './Select';
import { SettingRow, SettingsSection, TableSkeleton } from './settings';

// Settings > Embed domains > Tracking consent: whether visitors are asked
// before the tracking code and the CRM's landing pages track them
// (api/src/page-views.ts "consent", ui.settings key "tracking", docs/gdpr.md).

type Mode = 'banner' | 'site' | 'none';
interface Tracking { consent: Mode; message: string | null; privacy_url: string | null }

const MODES: { value: Mode; label: string; hint: string }[] = [
  { value: 'banner', label: "Ask with the CRM's banner", hint: 'The tracking code and landing pages show a small Accept or Decline banner.' },
  { value: 'site', label: "My website's consent tool decides", hint: 'Your website calls window.pcrmConsent(true) once a visitor agrees.' },
  { value: 'none', label: "Don't ask", hint: 'Only if no visitor is in the EU, the UK or anywhere with similar rules.' }
];
const MESSAGE_MAX = 500;
const DEFAULT_MESSAGE = 'We use a cookie to see which pages visitors read, so we can improve this site. It is only set if you accept.';

const same = (a: Tracking, b: Tracking) => a.consent === b.consent && (a.message ?? '') === (b.message ?? '') && (a.privacy_url ?? '') === (b.privacy_url ?? '');

export function TrackingConsent() {
  const [saved, setSaved] = useState<Tracking | null>(null);
  const [draft, setDraft] = useState<Tracking | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [note, setNote] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ tracking?: Partial<Tracking> }>('GET', '/v1/ui/settings')
      .then((s) => {
        const t: Tracking = {
          consent: s.tracking?.consent === 'site' || s.tracking?.consent === 'none' ? s.tracking.consent : 'banner',
          message: s.tracking?.message ?? null,
          privacy_url: s.tracking?.privacy_url ?? null
        };
        setSaved(t);
        setDraft(t);
      })
      .catch((err) => setError((err as Error).message));
  }, []);

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      const res = await api<Tracking>('PUT', '/v1/ui/settings/tracking', draft);
      setSaved(res);
      setDraft(res);
      setNote('Saved. Websites pick it up within 5 minutes.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const dirty = !!saved && !!draft && !same(saved, draft);
  const mode = MODES.find((m) => m.value === draft?.consent);

  return (
    <SettingsSection
      title="Tracking consent"
      description={<>
        Laws such as the GDPR say a visitor must agree before a website sets a tracking cookie. Until a visitor
        accepts, the CRM sets no cookie and records no page views for them, and its forms don&apos;t tie earlier visits
        to the contact.
      </>}
    >
      {!draft && !error && <TableSkeleton rows={2} />}
      {draft && (
        <>
          <SettingRow label="Asking visitors" hint={mode?.hint} htmlFor="tracking-consent">
            <Select id="tracking-consent" value={draft.consent} onChange={(v) => setDraft({ ...draft, consent: v as Mode })}
              options={MODES.map((m) => ({ value: m.value, label: m.label }))} aria-label="Asking visitors" />
          </SettingRow>
          {draft.consent !== 'none' && (
            <>
              <SettingRow label="Banner text" hint={draft.consent === 'site' ? "Shown on the CRM's landing pages, which your website's tool can't reach." : undefined} htmlFor="tracking-message">
                <textarea id="tracking-message" rows={3} maxLength={MESSAGE_MAX} placeholder={DEFAULT_MESSAGE}
                  value={draft.message ?? ''} onChange={(e) => setDraft({ ...draft, message: e.target.value || null })} />
              </SettingRow>
              <SettingRow label="Privacy policy link" hint="Shown at the end of the banner text." htmlFor="tracking-privacy">
                <input id="tracking-privacy" type="url" placeholder="https://www.example.com/privacy"
                  value={draft.privacy_url ?? ''} onChange={(e) => setDraft({ ...draft, privacy_url: e.target.value || null })} />
              </SettingRow>
            </>
          )}
          {draft.consent === 'site' && (
            <p className="muted small">
              Call <code>window.pcrmConsent(true)</code> when a visitor agrees and <code>window.pcrmConsent(false)</code> when
              they take it back, or set <code>window.pcrmConsentGranted = true</code> before the tracking code loads.
            </p>
          )}
          {draft.consent === 'banner' && (
            <p className="muted small">
              For a &quot;Cookie settings&quot; link on your website, call <code>window.pcrmShowConsent()</code>. In a landing
              page, use <code>parent.postMessage({'{'} pcrmConsent: &apos;show&apos; {'}'}, &apos;*&apos;)</code>.
            </p>
          )}
          <div className="row-actions-inner">
            <button className="btn primary" onClick={save} disabled={!dirty || busy}>{busy ? 'Saving…' : 'Save'}</button>
          </div>
        </>
      )}
      {error && <div className="error">{error}</div>}
      {note && !dirty && <div className="muted small" role="status">{note}</div>}
    </SettingsSection>
  );
}
