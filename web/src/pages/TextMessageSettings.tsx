import { useEffect, useRef, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { displayPhone } from '../lib/phone-display';
import { useNumberCheck } from '../lib/number-check';
import { useDirty } from '../lib/use-dirty';
import { SANDBOX_LOCKED, useSandbox } from '../lib/sandbox';
import { confirmDialog } from '../components/confirm';
import { ChannelSettings } from '../components/ChannelSettings';
import { SetupSteps, type SetupStep } from '../components/SetupSteps';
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
  // asked fresh from Twilio (null: not set up yet, or Twilio could not be asked)
  inbound: 'ok' | 'missing' | 'number_missing' | 'service' | 'unknown' | null;
  us_registration: 'verified' | 'in_review' | 'failed' | 'none' | null;
  last_received_at: string | null;
  last_delivered_at: string | null;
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

  // back from Twilio's tab or from texting someone: check the setup steps
  // again (only those, so nothing being edited changes)
  useEffect(() => {
    const again = () => {
      api<State>('GET', '/v1/sms/settings')
        .then((s) => setState((cur) => (cur ? { ...cur, inbound: s.inbound, us_registration: s.us_registration, last_received_at: s.last_received_at, last_delivered_at: s.last_delivered_at } : cur)))
        .catch(() => {});
    };
    window.addEventListener('focus', again);
    return () => window.removeEventListener('focus', again);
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

  const number = useNumberCheck(draft.from_number, state?.from_number ? displayPhone(state.from_number) : '');
  // a checked number is shown formatted once the box is left, not under the cursor
  const inNumber = useRef(false);
  useEffect(() => {
    if (!inNumber.current && number.display && number.display !== draft.from_number) setDraft((d) => ({ ...d, from_number: number.display! }));
  }, [number.display, draft.from_number]);

  // what texting still needs, counting what is typed but not saved yet, so it
  // can all be saved at once. Until then the switch is off and cannot be used
  const needs = !state ? [] : [
    ...(draft.account_sid.trim() ? [] : ['the Account SID']),
    ...(draft.token.trim() || (state.has_token && !state.token_unreadable) ? [] : ['the Auth Token']),
    ...(number.wrong ? ['a valid phone number'] : draft.from_number.trim() || draft.messaging_service_sid.trim() ? [] : ['the phone number'])
  ];
  const enabled = draft.enabled && needs.length === 0;

  function save() {
    if (!state) return;
    const was = draftOf(state);
    const orNull = (v: string) => v.trim() || null;
    void put({
      ...(enabled !== was.enabled ? { enabled } : {}),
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
      const s = await api<State>('POST', '/v1/sms/settings/webhook');
      setState(s);
      if (s.inbound === 'service') toast('The number is set, but its Messaging Service still sends texts elsewhere. See the setup steps.');
      else toast('Incoming texts now come to this CRM.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const description = 'Text contacts from their Texts tab, and get their replies there, through your own Twilio account. For numbers in the US and Canada.';
  if (!state) {
    return <SettingsPage title="Text messages" description={description}>{error ? <div className="error">{error}</div> : <TableSkeleton rows={4} />}</SettingsPage>;
  }
  // straight to this account's page once its SID is in the box
  const sid = draft.account_sid.trim();
  const consoleUrl = /^AC[0-9a-f]{32}$/.test(sid) ? `https://1console.twilio.com/account/${sid}` : 'https://console.twilio.com';
  const tokenShown = state.has_token && !replacing;
  const connectWhy = locked ? SANDBOX_LOCKED : dirty ? 'Save your changes first.'
    : !state.account_sid || !state.has_token || !state.from_number ? 'Save the Account SID, Auth Token and phone number first.' : null;

  return (
    <SettingsPage title="Text messages" description={description}
      actions={state.ready ? <StatusPill tone="on">Ready</StatusPill>
        : <StatusPill tone={state.has_token ? 'pending' : 'off'}>{state.has_token ? 'Almost ready' : 'Not set up'}</StatusPill>}>
      {locked ? <div className="callout">{SANDBOX_LOCKED}</div> : <TextSetup state={state} />}
      <SettingsSection title="Texting">
        <SettingRow label="Send and receive texts" htmlFor="sms-enabled"
          hint={needs.length ? `First add ${listOf(needs)} below.` : undefined}>
          <label className="toggle">
            <input id="sms-enabled" type="checkbox" role="switch" checked={enabled} disabled={locked || busy || needs.length > 0} onChange={(e) => set({ enabled: e.target.checked })} /> {enabled ? 'On' : 'Off'}
          </label>
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Twilio account" description={<>Copy the Account SID and Auth Token from the <a href={consoleUrl} target="_blank" rel="noreferrer">Twilio Console</a>.</>}>
        <SettingRow label="Account SID" htmlFor="sms-sid" hint="Starts with AC.">
          <input id="sms-sid" value={draft.account_sid} disabled={locked || busy} maxLength={64} spellCheck={false} placeholder="AC…" onChange={(e) => set({ account_sid: e.target.value })} />
        </SettingRow>
        <SettingRow label="Auth Token" id="sms-token-row" htmlFor={tokenShown ? undefined : 'sms-token'}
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
          <input id="sms-from" type="tel" value={draft.from_number} disabled={locked || busy} maxLength={40} placeholder="+1 555-555-5555"
            aria-invalid={number.shown ? true : undefined} aria-describedby={number.shown ? 'sms-from-error' : undefined}
            onFocus={() => { inNumber.current = true; number.onFocus(); }}
            onBlur={() => {
              inNumber.current = false;
              number.onBlur();
              if (number.display) set({ from_number: number.display });
            }}
            onChange={(e) => set({ from_number: e.target.value })} />
          {number.shown && <div id="sms-from-error" className="field-error" role="alert">{number.shown}</div>}
        </SettingRow>
        <SettingRow label="Messaging Service SID" htmlFor="sms-service" hint="Optional. Starts with MG. Texts then go out through that Messaging Service.">
          <input id="sms-service" value={draft.messaging_service_sid} disabled={locked || busy} maxLength={64} spellCheck={false} placeholder="MG…" onChange={(e) => set({ messaging_service_sid: e.target.value })} />
        </SettingRow>
      </SettingsSection>

      <SettingsSection title="Incoming texts" description="Twilio sends replies to this address. Set up on Twilio puts it on your number for you, or paste it there yourself.">
        <SettingRow label="Incoming message address" id="sms-inbound-row" hint="If you use a Messaging Service with its own incoming message address, put this address there instead.">
          {state.inbound_url ? <CopyField value={state.inbound_url} label="Incoming message address" /> : <span className="muted">Not available: this server has no public address set.</span>}
          <div className="key-row">
            <button type="button" className="btn" disabled={busy || !!connectWhy || !state.inbound_url} title={connectWhy ?? undefined} onClick={() => void connectNumber()}>Set up on Twilio</button>
          </div>
        </SettingRow>
      </SettingsSection>

      <ChannelSettings locked={locked} hasAccount={!!state.account_sid && state.has_token && !state.token_unreadable} textNumber={state.from_number} />

      <FormConsent locked={locked} />

      <SaveBar dirty={dirty} error={error}>
        <button className="btn" disabled={!dirty || busy} onClick={() => { setDraft(draftOf(state)); setReplacing(false); setError(null); }}>Discard</button>
        <button className="btn primary" disabled={!dirty || busy || locked || number.wrong} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
      </SaveBar>
    </SettingsPage>
  );
}

// The consent box every form with a phone number shows (api/src/sms/consent.ts).
interface Consent { business_name: string; terms_url: string; privacy_url: string }
const consentOf = (v?: { [K in keyof Consent]?: string | null }): Consent => ({ business_name: v?.business_name ?? '', terms_url: v?.terms_url ?? '', privacy_url: v?.privacy_url ?? '' });

function FormConsent({ locked }: { locked: boolean }) {
  const { toast } = useApp();
  const [draft, setDraft] = useState<Consent>(consentOf());
  const [loaded, setLoaded] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const { dirty, markSaved } = useDirty(draft);

  function take(v?: Parameters<typeof consentOf>[0]) {
    setDraft(consentOf(v));
    markSaved(consentOf(v));
    setLoaded(true);
  }
  useEffect(() => {
    api<{ sms_consent?: Parameters<typeof consentOf>[0] }>('GET', '/v1/ui/settings').then((s) => take(s.sms_consent)).catch((err) => setError((err as Error).message));
    // once, on opening
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      take(await api<Consent>('PUT', '/v1/ui/settings/sms_consent', draft));
      toast('Consent on forms saved.');
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const off = locked || busy || !loaded;
  const set = (key: keyof Consent) => (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [key]: e.target.value }));

  return (
    <SettingsSection title="Consent on forms" description="Every form that asks for a phone number also asks, with an optional switch that starts off, whether you may text it. A yes is saved on the contact and in the form submission. With a terms or privacy policy link below, visitors must also agree to those to send the form.">
      <SettingRow label="Business name" htmlFor="sms-consent-name" hint={locked ? SANDBOX_LOCKED : 'Your legal name, as registered with Twilio. Named in the consent text.'}>
        <input id="sms-consent-name" value={draft.business_name} disabled={off} maxLength={100} onChange={set('business_name')} />
      </SettingRow>
      <SettingRow label="Terms of Service link" htmlFor="sms-consent-terms" hint={locked ? SANDBOX_LOCKED : undefined}>
        <input id="sms-consent-terms" value={draft.terms_url} disabled={off} placeholder="https://example.com/terms" onChange={set('terms_url')} />
      </SettingRow>
      <SettingRow label="Privacy Policy link" htmlFor="sms-consent-privacy" hint={locked ? SANDBOX_LOCKED : undefined}>
        <input id="sms-consent-privacy" value={draft.privacy_url} disabled={off} placeholder="https://example.com/privacy" onChange={set('privacy_url')} />
        <div className="key-row">
          <button type="button" className="btn primary" disabled={off || !dirty} onClick={() => void save()}>{busy ? 'Saving…' : 'Save consent text'}</button>
        </div>
        {error && <div className="field-error" role="alert">{error}</div>}
      </SettingRow>
    </SettingsSection>
  );
}

const listOf = (l: string[]) => (l.length < 2 ? l.join('') : `${l.slice(0, -1).join(', ')} and ${l[l.length - 1]}`);
const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });

// The checklist at the top, until everything but the US registration is done.
// That one is only for US numbers, so it keeps the list open only while
// Twilio is reviewing it or has refused it.
function TextSetup({ state: s }: { state: State }) {
  const account = !!s.account_sid && s.has_token && !s.token_unreadable;
  const steps: SetupStep[] = [
    {
      done: account, label: 'Twilio account', target: s.account_sid ? 'sms-token' : 'sms-sid',
      hint: account ? `Connected, token ending in ${s.token_hint}.` : s.token_unreadable ? 'Save the Auth Token again.'
        : 'Paste the Account SID and Auth Token below. Use a paid account: a trial cannot send your own words.'
    },
    {
      done: !!s.from_number || !!s.messaging_service_sid, label: 'Phone number', target: 'sms-from',
      hint: s.from_number ? displayPhone(s.from_number) : s.messaging_service_sid ? 'Texts go out through the Messaging Service.' : 'Buy a US or Canada number with SMS in Twilio, then enter it below.'
    },
    { done: s.enabled, label: 'Texting turned on', target: 'sms-enabled', hint: s.enabled ? 'On.' : 'After the account and number: the Send and receive texts switch, then Save.' },
    { done: s.inbound === 'ok', label: 'Incoming texts connected', target: 'sms-inbound', hint: inboundHint(s, account) },
    { done: !!s.last_delivered_at && !!s.last_received_at, label: 'Tested both ways', target: 'sms-inbound', hint: testHint(s) },
    { done: s.us_registration === 'verified', label: 'US registration (A2P 10DLC)', target: 'sms-service', tag: 'US numbers only', hint: registrationHint(s) }
  ];
  const open = steps.slice(0, -1).some((x) => !x.done) || s.us_registration === 'in_review' || s.us_registration === 'failed';
  return open ? <SetupSteps steps={steps} /> : null;
}

function inboundHint(s: State, account: boolean): string {
  if (s.inbound === 'ok') return 'Replies come to this CRM.';
  if (s.inbound === 'missing') return 'Click Set up on Twilio below, or replies never reach the CRM.';
  if (s.inbound === 'number_missing') return `${s.from_number ? displayPhone(s.from_number) : 'The number'} is not on this Twilio account. Check the number and the Account SID.`;
  if (s.inbound === 'service') return "Your Messaging Service handles incoming texts itself. In Twilio, have the service use its number's webhook, or give it the address below.";
  if (s.inbound === 'unknown') return "Enter the phone number too, so the CRM can check where its texts go.";
  if (!account || !(s.from_number || s.messaging_service_sid)) return 'After the account and number: click Set up on Twilio below, so replies reach the CRM.';
  return 'Twilio could not be asked whether this is set. See Incoming texts below.';
}

function testHint(s: State): string {
  if (s.last_delivered_at && s.last_received_at) return `Last delivered ${when(s.last_delivered_at)}, last received ${when(s.last_received_at)}.`;
  if (s.last_delivered_at) return 'A text was delivered. Now reply to it from that phone.';
  if (s.last_received_at) return "A text came in. Now send one from a contact's Texts tab.";
  return "Text your own phone from a contact's Texts tab, then reply to it.";
}

function registrationHint(s: State): string {
  if (s.us_registration === 'verified') return 'Approved.';
  if (s.us_registration === 'in_review') return 'Twilio is reviewing it. Texts to US numbers are refused until it is approved.';
  if (s.us_registration === 'failed') return 'It was not approved. Twilio shows why in its Console.';
  if (s.us_registration === 'none') return 'The Messaging Service has no registration yet. Twilio needs one before you text US numbers from a 10-digit number.';
  if (s.messaging_service_sid) return 'Twilio could not be asked about it.';
  return 'Twilio needs this before you text US numbers from a 10-digit number. Register in Twilio, then enter the Messaging Service SID below.';
}
