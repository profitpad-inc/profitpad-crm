import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { displayPhone } from '../lib/phone-display';
import { useDirty } from '../lib/use-dirty';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import { confirmDialog } from '../components/confirm';
import { CopyField, SaveBar, SavedSecret, SettingRow, SettingsPage, SettingsSection, StatusPill, TableSkeleton } from '../components/settings';

// Settings > Text messages (api/src/sms/settings.ts): the Twilio account texts
// go through. The Auth Token is stored sealed and never shown again, only its
// last four characters; it also proves that incoming texts come from Twilio.

interface State {
  enabled: boolean;
  account_sid: string | null;
  has_token: boolean;
  token_hint: string | null;
  token_unreadable: boolean;
  from_number: string | null;
  messaging_service_sid: string | null;
  can_store_secrets: boolean;
  inbound_url: string | null;
  ready: boolean;
  missing: string[];
}
interface Draft { enabled: boolean; account_sid: string; from_number: string; messaging_service_sid: string; token: string }

const draftOf = (s: State): Draft => ({
  enabled: s.enabled, account_sid: s.account_sid ?? '', from_number: s.from_number ? displayPhone(s.from_number) : '', messaging_service_sid: s.messaging_service_sid ?? '', token: ''
});
const EMPTY: Draft = { enabled: false, account_sid: '', from_number: '', messaging_service_sid: '', token: '' };

export function TextMessageSettings() {
  const { toast } = useApp();
  const locked = useSandbox();
  const [state, setState] = useState<State | null>(null);
  const [draft, setDraft] = useState<Draft>(EMPTY);
  const [replacing, setReplacing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { dirty, markSaved } = useDirty(draft);
  const set = (patch: Partial<Draft>) => setDraft((d) => ({ ...d, ...patch }));

  function take(s: State) {
    const d = draftOf(s);
    setState(s);
    setDraft(d);
    setReplacing(false);
    markSaved(d);
  }

  useEffect(() => {
    api<State>('GET', '/v1/sms/settings').then(take).catch((err) => setError((err as Error).message));
    // once, on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function put(body: Record<string, unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      take(await api<State>('PUT', '/v1/sms/settings', body));
      toast(done);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  function save() {
    if (!state) return;
    const was = draftOf(state);
    const orNull = (v: string) => v.trim() || null;
    void put({
      ...(draft.enabled !== was.enabled ? { enabled: draft.enabled } : {}),
      ...(draft.account_sid !== was.account_sid ? { account_sid: orNull(draft.account_sid) } : {}),
      ...(draft.token.trim() ? { auth_token: draft.token.trim() } : {}),
      ...(draft.from_number !== was.from_number ? { from_number: orNull(draft.from_number) } : {}),
      ...(draft.messaging_service_sid !== was.messaging_service_sid ? { messaging_service_sid: orNull(draft.messaging_service_sid) } : {})
    }, 'Text message settings saved.');
  }

  async function removeToken() {
    if (await confirmDialog('Texts stop going out and coming in until a new token is saved.', { title: 'Remove the Auth Token?', confirmLabel: 'Remove token', danger: true })) {
      await put({ auth_token: null }, 'Auth Token removed.');
    }
  }

  async function connectNumber() {
    if (!state?.from_number) return;
    const ok = await confirmDialog(
      `Incoming texts to ${displayPhone(state.from_number)} will come to this CRM. This replaces the number's current incoming message address on Twilio, so anything using it now stops getting those texts.`,
      { title: 'Set up incoming texts on Twilio?', confirmLabel: 'Set up' }
    );
    if (!ok) return;
    setBusy(true);
    setError(null);
    try {
      await api('POST', '/v1/sms/settings/webhook');
      toast('Incoming texts now come to this CRM.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const description = 'Text contacts from their SMS tab, and get their replies there, through your own Twilio account. For numbers in the US and Canada.';
  if (!state) {
    return <SettingsPage title="Text messages" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={4} />}</SettingsPage>;
  }
  const tokenShown = state.has_token && !replacing;
  const connectWhy = locked ? SANDBOX_LOCKED : dirty ? 'Save your changes first.'
    : !state.account_sid || !state.has_token || !state.from_number ? 'Save the Account SID, Auth Token and phone number first.' : null;

  return (
    <SettingsPage title="Text messages" description={description}>
      {locked && <div className="callout">{SANDBOX_LOCKED}</div>}
      <SettingsSection title="Texting">
        <SettingRow label="Send and receive texts" htmlFor="sms-enabled"
          hint={state.ready ? undefined : state.missing.length ? `Still needed: ${state.missing.join(', ')}.` : undefined}>
          <label className="toggle">
            <input id="sms-enabled" type="checkbox" role="switch" checked={draft.enabled} disabled={locked || busy} onChange={(e) => set({ enabled: e.target.checked })} /> {draft.enabled ? 'On' : 'Off'}
          </label>
        </SettingRow>
        <SettingRow label="Status">
          {state.ready ? <StatusPill tone="on">Ready to send</StatusPill> : <StatusPill tone="off">Not set up</StatusPill>}
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Twilio account" description={<>Copy the Account SID and Auth Token from the <a href="https://console.twilio.com" target="_blank" rel="noreferrer">Twilio Console</a>.</>}>
        <SettingRow label="Account SID" htmlFor="sms-sid" hint="Starts with AC.">
          <input id="sms-sid" value={draft.account_sid} disabled={locked || busy} maxLength={64} spellCheck={false} placeholder="AC…" onChange={(e) => set({ account_sid: e.target.value })} />
        </SettingRow>
        <SettingRow label="Auth Token" htmlFor={tokenShown ? undefined : 'sms-token'}
          hint={state.has_token ? 'Stored encrypted. It is never shown again, only its last four characters.' : 'Checked with Twilio when you save, then stored encrypted.'}>
          {state.token_unreadable && <div className="error">The saved token can't be opened on this server (its encryption key changed). Save the Auth Token again.</div>}
          {!state.can_store_secrets ? (
            <div className="callout warn">This server can't store secrets yet (MASTER_ENCRYPTION_KEY is not set).</div>
          ) : tokenShown ? (
            <SavedSecret noun="Token" last={state.token_hint} busy={busy} locked={locked} onReplace={() => setReplacing(true)} onRemove={() => void removeToken()} />
          ) : (
            <div className="key-row">
              <input id="sms-token" type="password" autoComplete="off" autoFocus={replacing} disabled={locked || busy} placeholder={state.has_token ? 'Paste the new token' : 'Paste the Auth Token'}
                value={draft.token} onChange={(e) => set({ token: e.target.value })} />
              {replacing && <button type="button" className="btn ghost" disabled={busy} onClick={() => { setReplacing(false); set({ token: '' }); }}>Cancel</button>}
            </div>
          )}
        </SettingRow>
        <SettingRow label="Phone number" htmlFor="sms-from" hint="The US or Canada number on this Twilio account that texts come from.">
          <input id="sms-from" type="tel" value={draft.from_number} disabled={locked || busy} maxLength={40} placeholder="+1 555-555-5555" onChange={(e) => set({ from_number: e.target.value })} />
        </SettingRow>
        <SettingRow label="Messaging Service SID" htmlFor="sms-service" hint="Optional. Starts with MG. Texts then go out through that Messaging Service.">
          <input id="sms-service" value={draft.messaging_service_sid} disabled={locked || busy} maxLength={64} spellCheck={false} placeholder="MG…" onChange={(e) => set({ messaging_service_sid: e.target.value })} />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Incoming texts" description="Twilio sends replies to this address. Set up on Twilio puts it on your number for you, or paste it there yourself.">
        <SettingRow label="Incoming message address" hint="If you use a Messaging Service with its own incoming message address, put this address there instead.">
          {state.inbound_url ? <CopyField value={state.inbound_url} label="Incoming message address" /> : <span className="muted">Not available: this server has no public address set.</span>}
          <div className="key-row">
            <button type="button" className="btn" disabled={busy || !!connectWhy || !state.inbound_url} title={connectWhy ?? undefined} onClick={() => void connectNumber()}>Set up on Twilio</button>
          </div>
        </SettingRow>
      </SettingsSection>

      <SaveBar dirty={dirty} error={error}>
        <button className="btn" disabled={!dirty || busy} onClick={() => { setDraft(draftOf(state)); setReplacing(false); setError(null); }}>Discard</button>
        <button className="btn primary" disabled={!dirty || busy || locked} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </SaveBar>
    </SettingsPage>
  );
}
