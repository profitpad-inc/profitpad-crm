import { useEffect, useState } from 'react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { displayPhone } from '../lib/phone-display';
import { SANDBOX_LOCKED } from '../lib/sandbox';
import { confirmDialog } from './confirm';
import { registrationOpen, SignalRegister } from './SignalRegister';
import { SettingRow, SettingsSection, StatusPill } from './settings';

// WhatsApp and Signal in Settings > Text messages (api/src/sms/channel-routes.ts).
// Each change is saved by itself.

interface One { enabled: boolean; number: string | null; ready: boolean; missing: string[]; last_received_at: string | null; last_delivered_at: string | null }
interface State {
  // sender: what Twilio says about the number; null when it could not be asked
  whatsapp: One & { sender: 'ok' | 'missing' | 'not_found' | 'offline' | null; quality: string | null; checked_at: string | null; paused: string | null; paused_reason: string | null };
  signal: One & { account_id: string | null; registered_here: boolean; installed: boolean; connected: boolean; client: { version: string | null; newest: string | null; updates_itself: boolean; refused: boolean }; link: { state: 'none' | 'waiting' | 'failed'; error: string | null } };
}

const when = (iso: string) => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const lastSeen = (o: One) => [o.last_received_at && `Last received ${when(o.last_received_at)}.`, o.last_delivered_at && `Last delivered ${when(o.last_delivered_at)}.`].filter(Boolean).join(' ');
const SENDER = {
  ok: 'Incoming messages come to this CRM.',
  missing: 'Incoming messages do not come to this CRM yet.',
  not_found: 'This number is not a WhatsApp sender on your Twilio account yet. Register it in the Twilio Console first.',
  offline: 'Twilio says this sender is not online yet. Check it in the Twilio Console.'
};

// textNumber: the Twilio number texts go out from
export function ChannelSettings({ locked, hasAccount, textNumber }: { locked: boolean; hasAccount: boolean; textNumber: string | null }) {
  const { toast } = useApp();
  const [state, setState] = useState<State | null>(null);
  const [number, setNumber] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<{ at: 'whatsapp' | 'signal'; message: string } | null>(null);
  const [qr, setQr] = useState<string | null>(null);
  const [registering, setRegistering] = useState(registrationOpen);

  const take = (s: State) => {
    setState(s);
    setNumber(s.whatsapp.number ? displayPhone(s.whatsapp.number) : '');
  };
  useEffect(() => {
    api<State>('GET', '/v1/sms/channels').then(take).catch((err) => setError({ at: 'whatsapp', message: (err as Error).message }));
  }, []);

  // while a code is on screen: whether the phone has scanned it
  useEffect(() => {
    if (!qr) return;
    const t = setInterval(() => {
      api<State>('GET', '/v1/sms/channels').then((s) => {
        if (s.signal.link.state === 'waiting') return;
        setQr(null);
        setState(s);
        if (s.signal.link.state === 'failed') setError({ at: 'signal', message: s.signal.link.error ?? 'The account was not linked.' });
        else toast('Signal account linked.');
      }).catch(() => undefined);
    }, 3000);
    return () => clearInterval(t);
  }, [qr, toast]);

  async function run(at: 'whatsapp' | 'signal', work: () => Promise<State>, done: string) {
    setBusy(true);
    setError(null);
    try {
      take(await work());
      toast(done);
    } catch (err) {
      setError({ at, message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  const put = (channel: 'whatsapp' | 'signal', body: object, done: string) => run(channel, () => api<State>('PUT', `/v1/sms/channels/${channel}`, body), done);

  async function startLink() {
    setBusy(true);
    setError(null);
    try {
      setQr((await api<{ qr: string }>('POST', '/v1/sms/channels/signal/link')).qr);
    } catch (err) {
      setError({ at: 'signal', message: (err as Error).message });
    } finally {
      setBusy(false);
    }
  }
  async function unlink() {
    const here = state?.signal.registered_here;
    const sure = await confirmDialog(here
      ? 'Signal messages stop going out and coming in, and the account\u2019s keys are deleted from this server. To use the number on Signal again, here or on a phone, it needs a new code. Messages already in the CRM stay.'
      : 'Signal messages stop going out and coming in, and the account\u2019s keys are deleted from this server. Also remove the CRM on the phone, in Signal under Linked devices. Messages already in the CRM stay.',
      { title: here ? 'Disconnect this Signal number?' : 'Unlink the Signal account?', confirmLabel: here ? 'Disconnect' : 'Unlink', danger: true });
    if (!sure) return;
    let deleted = true;
    await run('signal', async () => {
      const s = await api<State & { deleted: boolean }>('DELETE', '/v1/sms/channels/signal/link');
      deleted = s.deleted;
      return s;
    }, 'Signal account disconnected.');
    if (!deleted) setError({ at: 'signal', message: 'The CRM no longer uses the account, but signal-cli did not delete its keys. It may not be running.' });
  }

  const problem = (at: 'whatsapp' | 'signal') => error?.at === at && <div className="field-error" role="alert">{error.message}</div>;
  if (!state) return problem('whatsapp') || null;
  const { whatsapp: w, signal: g } = state;
  const off = locked || busy;
  const linked = !!(g.number || g.account_id);
  // what stands in the way besides being off
  const gaps = (o: One) => o.missing.filter((x) => !x.endsWith('to be turned on'));
  const toggle = (channel: 'whatsapp' | 'signal', name: string, o: One) => (
    <SettingRow label={`Send and receive ${name} messages`} htmlFor={`${channel}-enabled`} hint={locked ? SANDBOX_LOCKED : gaps(o).length ? `Still needs ${gaps(o).join(', ')}.` : lastSeen(o) || undefined}>
      <label className="toggle">
        <input id={`${channel}-enabled`} type="checkbox" role="switch" checked={o.enabled} disabled={off || (!o.enabled && gaps(o).length > 0)}
          onChange={(e) => void put(channel, { enabled: e.target.checked }, `${name} is ${e.target.checked ? 'on' : 'off'}.`)} /> {o.enabled ? 'On' : 'Off'}
      </label>
    </SettingRow>
  );

  // Signal does not take a code tapped or opened on the phone itself, only one its camera sees
  async function shareCode() {
    try {
      const img = new Image();
      img.src = qr!;
      await img.decode();
      const canvas = document.createElement('canvas');
      canvas.width = canvas.height = 640;
      const g = canvas.getContext('2d')!;
      g.fillStyle = '#fff';
      g.fillRect(0, 0, 640, 640);
      g.imageSmoothingEnabled = false;
      g.drawImage(img, 40, 40, 560, 560);
      const blob = await new Promise<Blob | null>((done) => canvas.toBlob(done, 'image/png'));
      if (blob) await navigator.share({ files: [new File([blob], 'signal-code.png', { type: 'image/png' })] });
    } catch (err) {
      if ((err as Error).name !== 'AbortError') setError({ at: 'signal', message: 'The code could not be shared. Open this page on a computer instead.' });
    }
  }

  return (
    <>
      <SettingsSection id="whatsapp" title="WhatsApp" actions={<StatusPill tone={w.ready && !w.paused ? 'on' : w.number ? 'pending' : 'off'}>{w.ready && w.paused ? 'Paused' : w.ready ? 'Ready' : w.number ? 'Almost ready' : 'Not set up'}</StatusPill>}
        description="WhatsApp messages with contacts, through the same Twilio account with a number of their own. Until someone writes, and again 24 hours after their last message, WhatsApp only takes templates approved by Meta.">
        <SettingRow label="WhatsApp number" htmlFor="whatsapp-number" hint={hasAccount ? 'Registered as a WhatsApp sender in the Twilio Console.' : 'Save the Twilio account above first.'}>
          <input id="whatsapp-number" type="tel" value={number} disabled={off} maxLength={40} placeholder="+1 555-555-5555" onChange={(e) => setNumber(e.target.value)} />
          <div className="key-row">
            <button type="button" className="btn primary" disabled={off || number.trim() === (w.number ? displayPhone(w.number) : '')} onClick={() => void put('whatsapp', { number: number.trim() }, 'WhatsApp number saved.')}>Save number</button>
          </div>
        </SettingRow>
        {w.number && (
          <SettingRow label="Incoming messages" hint={w.sender ? SENDER[w.sender] : 'Twilio could not be asked whether they come to this CRM.'}>
            <button type="button" className="btn" disabled={off || w.sender === 'not_found'}
              onClick={() => void run('whatsapp', () => api<State>('POST', '/v1/sms/channels/whatsapp/webhook'), 'WhatsApp messages now come to this CRM.')}>Set up on Twilio</button>
          </SettingRow>
        )}
        {toggle('whatsapp', 'WhatsApp', w)}
        {w.ready && (
          <SettingRow label="Standing with Meta" hint="Checked every hour. When the number is offline, rated low or locked, templates and booking reminders on WhatsApp pause and the Super Admins get an email. Messages on WhatsApp are written by people: automations cannot send there.">
            {w.paused ? <div className="callout warn" role="status">Paused. {w.paused_reason}</div>
              : <span>{w.quality ? `Quality rating: ${w.quality.toLowerCase()}.` : w.checked_at ? 'Meta has not rated the number yet.' : 'Not checked yet.'}{w.checked_at ? ` Checked ${when(w.checked_at)}.` : ''}</span>}
            <div className="key-row">
              <button type="button" className="btn" disabled={off} onClick={() => void run('whatsapp', () => api<State>('POST', '/v1/sms/channels/whatsapp/check'), 'Checked with Twilio.')}>Check again</button>
            </div>
          </SettingRow>
        )}
        {problem('whatsapp')}
      </SettingsSection>

      <SettingsSection id="signal" title="Signal" actions={<StatusPill tone={g.ready ? (g.connected ? 'on' : 'pending') : 'off'}>{g.ready ? (g.connected ? 'Ready' : 'Connecting') : 'Not set up'}</StatusPill>}
        description="Signal messages with contacts, sent by hand only. Signal has no official connection for businesses: this uses signal-cli, an unofficial app that can stop working or get the number blocked. Use a number you do not need for anything else.">
        {!g.installed ? (
          <SettingRow label="signal-cli" hint="It runs next to the CRM on your server and is not installed yet. The setup is in docs/sms.md, under Signal." />
        ) : (
          <SettingRow label="Signal account" hint={linked ? (g.registered_here ? 'Registered from this CRM, which is its only device.' : 'Linked to a phone.')
            : qr ? 'On the phone with that Signal account, open Settings > Linked devices and scan the code. It has to be on another screen: open this page on a computer or tablet, or share the code to one.'
              : 'Link a phone that has Signal, or register a number here without one.'}>
            {qr ? <img src={qr} alt="Code to scan in Signal" width={220} height={220} style={{ background: '#fff', padding: 12, borderRadius: 8 }} />
              : linked ? <span>{g.number ? displayPhone(g.number) : g.account_id}</span> : null}
            <div className="key-row">
              {qr && typeof navigator.share === 'function' && <button type="button" className="btn" onClick={() => void shareCode()}>Share the code</button>}
              {linked ? <button type="button" className="btn" disabled={off} onClick={() => void unlink()}>{g.registered_here ? 'Disconnect' : 'Unlink'}</button>
                : !registering && <>
                  <button type="button" className="btn" disabled={off} onClick={() => void startLink()}>{qr ? 'New code' : 'Link a phone'}</button>
                  {!qr && <button type="button" className="btn" disabled={off} onClick={() => { setError(null); setRegistering(true); }}>Register a number</button>}
                </>}
            </div>
          </SettingRow>
        )}
        {g.installed && !linked && registering && (
          <SignalRegister disabled={locked} suggested={textNumber} onCancel={() => setRegistering(false)} onDone={(message) => {
            setRegistering(false);
            toast('The number is on Signal. Turn Signal on below.');
            api<State>('GET', '/v1/sms/channels').then(take).catch(() => undefined);
            if (message) setError({ at: 'signal', message });
          }} />
        )}
        {g.installed && toggle('signal', 'Signal', g)}
        {g.installed && g.client.version && (
          <SettingRow label="signal-cli version" hint={g.client.updates_itself ? 'Kept up to date by itself, since Signal stops taking old versions.' : 'Signal stops taking old versions. Update the CRM in Settings > ProfitPad, and from then on this is kept up to date by itself.'}>
            {g.client.refused ? <div className="callout warn" role="status">Signal no longer takes version {g.client.version}. {g.client.updates_itself ? 'The CRM looks for a newer one.' : 'Update the CRM in Settings > ProfitPad.'}</div>
              : <span>{g.client.version}{g.client.newest && g.client.newest !== g.client.version ? `. ${g.client.updates_itself ? `${g.client.newest} comes within a day.` : `${g.client.newest} is ready.`}` : ''}</span>}
          </SettingRow>
        )}
        {problem('signal')}
      </SettingsSection>
    </>
  );
}
