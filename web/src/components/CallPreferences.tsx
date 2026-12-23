import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { useCalling, type CallPrefs } from '../lib/calling';
import { useNumberCheck } from '../lib/number-check';
import { displayPhone } from '../lib/phone-display';
import { useDirty } from '../lib/use-dirty';
import { SettingRow, SettingsSection } from './settings';

// Settings > Account > Calls: how you make and take calls (/v1/calls/me)
type Draft = Pick<CallPrefs, 'ring_browser' | 'ring_phone' | 'call_with'> & { own_phone: string };
const draftOf = (p: CallPrefs): Draft => ({ ring_browser: p.ring_browser, ring_phone: p.ring_phone, call_with: p.call_with, own_phone: p.own_phone ? displayPhone(p.own_phone) : '' });

export function CallPreferences() {
  const { toast } = useApp();
  const calling = useCalling()!;
  const prefs = calling.me!.prefs;
  const [draft, setDraft] = useState<Draft>(() => draftOf(prefs));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState(() => ('Notification' in window ? Notification.permission : 'denied'));
  const { dirty, markSaved } = useDirty(draft);
  const check = useNumberCheck(draft.own_phone, draftOf(prefs).own_phone);
  const set = (p: Partial<Draft>) => setDraft((d) => ({ ...d, ...p }));
  const hasPhone = !!draft.own_phone.trim() && !check.wrong;
  // without a phone, nothing can go through it
  useEffect(() => {
    if (!draft.own_phone.trim() && (draft.ring_phone || draft.call_with === 'phone')) set({ ring_phone: false, call_with: 'browser' });
  }, [draft.own_phone, draft.ring_phone, draft.call_with]);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ prefs: CallPrefs }>('PUT', '/v1/calls/me', { ...draft, own_phone: draft.own_phone.trim() || null });
      calling.setPrefs(r.prefs);
      setDraft(draftOf(r.prefs));
      markSaved(draftOf(r.prefs));
      toast('Call settings saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <SettingsSection className="account-calls" id="calls" title="Calls"
      description={`How you make and take calls.${calling.me!.from ? ` Contacts see ${displayPhone(calling.me!.from)}.` : ''}`}>
      <div className="setting-rows">
        <SettingRow label="Your phone" htmlFor="calls-own-phone" hint="A US or Canada number, only used to connect your calls. Contacts never see it.">
          <input id="calls-own-phone" type="tel" value={draft.own_phone} maxLength={40} disabled={busy} placeholder="+1 555-555-5555" onFocus={check.onFocus} onBlur={check.onBlur} onChange={(e) => set({ own_phone: e.target.value })} />
          {check.shown && <div className="field-error" role="alert">{check.shown}</div>}
        </SettingRow>
        <SettingRow label="Make calls with" hint="With your phone, the CRM rings you first, then the contact.">
          <div className="segmented" role="group" aria-label="Make calls with">
            <button type="button" aria-pressed={draft.call_with === 'browser'} disabled={busy} onClick={() => set({ call_with: 'browser' })}>This browser</button>
            <button type="button" aria-pressed={draft.call_with === 'phone'} disabled={busy || !hasPhone} title={hasPhone ? undefined : 'Add your phone first'} onClick={() => set({ call_with: 'phone' })}>Your phone</button>
          </div>
        </SettingRow>
        <SettingRow label="Ring the CRM" htmlFor="calls-ring-browser" hint="Incoming calls ring here while the CRM is open.">
          <label className="toggle"><input id="calls-ring-browser" type="checkbox" role="switch" checked={draft.ring_browser} disabled={busy} onChange={(e) => set({ ring_browser: e.target.checked })} /> {draft.ring_browser ? 'On' : 'Off'}</label>
          {draft.ring_browser && alerts === 'default' && (
            <button type="button" className="btn small" onClick={() => void Notification.requestPermission().then(setAlerts)}>Show a notification when the CRM is in the background</button>
          )}
        </SettingRow>
        <SettingRow label="Ring your phone" htmlFor="calls-ring-phone" hint={hasPhone ? 'You press 1 to answer, so your own voicemail never takes a call.' : 'Add your phone first.'}>
          <label className="toggle"><input id="calls-ring-phone" type="checkbox" role="switch" checked={draft.ring_phone} disabled={busy || !hasPhone} onChange={(e) => set({ ring_phone: e.target.checked })} /> {draft.ring_phone ? 'On' : 'Off'}</label>
        </SettingRow>
      </div>
      {error && <div className="error">{error}</div>}
      <div>
        <button type="button" className="btn primary" disabled={!dirty || busy || check.wrong} onClick={() => void save()}>{busy ? 'Saving…' : 'Save'}</button>
      </div>
    </SettingsSection>
  );
}
