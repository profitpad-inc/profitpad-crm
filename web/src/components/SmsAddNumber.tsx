import { useEffect, useState, type FormEvent } from 'react';
import { api, getSchema, type CrmRecord } from '../lib/api';
import { MAX_LABEL, MULTI_LABELS } from '../lib/multi-values';
import { useNumberCheck } from '../lib/number-check';
import { PhoneInput } from './PhoneInput';
import { Select } from './Select';
import { APP_PHONE } from './ui';

const CUSTOM = '__custom';

// In place of the message box when a contact has no phone number: add it here
// and start texting. Only for people who may edit the contact.
export function SmsAddNumber({ contactId, contactName, onSaved }: { contactId: string; contactName: string; onSaved: (contact: CrmRecord) => void }) {
  const [canEdit, setCanEdit] = useState<boolean | null>(null);
  // with the picked country's code in front
  const [number, setNumber] = useState('');
  // as on the Phone property: a preset, or text of their own. Starts as Cell,
  // since the number is added to send texts
  const [label, setLabel] = useState('cell');
  const [custom, setCustom] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const check = useNumberCheck(number, '');
  const url = `/v1/objects/contacts/${encodeURIComponent(contactId)}`;

  useEffect(() => {
    let live = true;
    Promise.all([getSchema('contacts'), api<CrmRecord>('GET', url)])
      .then(([s, r]) => { if (live) setCanEdit(s.permissions.edit && r.can_edit !== false); })
      .catch(() => { if (live) setCanEdit(false); });
    return () => { live = false; };
  }, [url]);

  async function save(e: FormEvent) {
    e.preventDefault();
    if (busy || !check.display) return;
    setBusy(true);
    setError(null);
    try {
      const named = label.trim();
      const preset = MULTI_LABELS.phone.find((p) => p.key === named || p.label.toLowerCase() === named.toLowerCase());
      onSaved(await api<CrmRecord>('PATCH', url, { properties: { phone: [{ value: check.display, ...(named ? { label: preset?.key ?? named } : {}) }] } }));
    } catch (err) {
      setError((err as Error).message);
      setBusy(false);
    }
  }

  if (canEdit === null) return null;
  if (!canEdit) return <div className="sms-note" role="note">This contact has no phone number to text.</div>;
  const wrong = error ?? check.shown;
  return (
    <form className="sms-add-number" onSubmit={(e) => void save(e)}>
      <p>Add a phone number to {contactName || 'this contact'} to send a text.</p>
      <div className="sms-add-row">
        <div className="sms-add-phone" onFocus={check.onFocus} onBlur={check.onBlur}>
          <PhoneInput value="" source={APP_PHONE} ariaLabel="Phone number" placeholder="888-234-5678" onChange={(v) => { setNumber(v); setError(null); }} />
        </div>
        {custom ? (
          <input className="sms-add-label" value={label} maxLength={MAX_LABEL} placeholder="Label" aria-label="Label" autoFocus
            onChange={(e) => setLabel(e.target.value)} onBlur={() => { if (!label.trim()) { setCustom(false); setLabel(''); } }} />
        ) : (
          <Select className="sms-add-label" value={label} aria-label="Label"
            onChange={(v) => { if (v === CUSTOM) { setCustom(true); setLabel(''); } else setLabel(v); }}
            options={[{ value: '', label: 'No label' }, ...MULTI_LABELS.phone.map((p) => ({ value: p.key, label: p.label })), { value: CUSTOM, label: 'Custom…' }]} />
        )}
        <button type="submit" className="btn small primary" disabled={busy || !check.display}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
      {wrong && <div className="field-error" role="alert">{wrong}</div>}
    </form>
  );
}
