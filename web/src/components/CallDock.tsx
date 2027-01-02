import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { Grid3x3, Mic, MicOff, Phone, PhoneIncoming, PhoneOff, X } from 'lucide-react';
import { api } from '../lib/api';
import { useApp } from '../lib/app-context';
import { useCalling, type ActiveCall, type Dial } from '../lib/calling';
import { displayPhone } from '../lib/phone-display';
import { useNumberCheck } from '../lib/number-check';
import { clock } from './VoiceNote';
import './call-dock.css';

// The card in the corner for the call going on (lib/calling.tsx): answer,
// mute, keypad, hang up, and notes that are saved on the call. Before a call it
// shows who is about to be called, with the Call button that dials. Also the
// box to type a number into.

const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'];

export function CallDock() {
  const { call, ready } = useCalling()!;
  if (!call && !ready) return <Dialer />;
  // one shows at a time; the other stays, hidden, so notes typed in it are kept
  const calling = !!call && (call.state !== 'ended' || !ready);
  return (
    <>
      {call && <div key={call.id} hidden={!calling}><CallCard call={call} /></div>}
      {ready && <div key={`ready-${ready.to}-${ready.id ?? ready.contact_id ?? ''}`} hidden={calling}><ReadyCard to={ready} /></div>}
    </>
  );
}

// Before the call: nothing rings until Call is pressed
function ReadyCard({ to }: { to: Dial }) {
  const c = useCalling()!;
  const [notes, setNotes] = useState('');
  const [name, setName] = useState(to.name ?? null);
  const go = useRef<HTMLButtonElement>(null);
  useEffect(() => go.current?.focus(), []);
  // a number clicked on a contact or company: whose it is
  useEffect(() => {
    if (to.name || !to.id || (to.object !== 'contacts' && to.object !== 'companies')) return;
    let live = true;
    api<{ properties: { name?: unknown } }>('GET', `/v1/objects/${to.object}/${to.id}?properties=name`)
      .then((r) => { if (live && typeof r.properties.name === 'string') setName(r.properties.name); })
      .catch(() => undefined);
    return () => { live = false; };
  }, [to]);
  const number = to.hidden ? 'Hidden number' : displayPhone(to.to);
  const title = name || number;
  return (
    <section className="call-dock" role="dialog" aria-label={`Call ${title}`} onKeyDown={(e) => { if (e.key === 'Escape' && !c.dialing) c.cancel(); }}>
      <header>
        <span className="call-dock-icon"><Phone size={16} aria-hidden /></span>
        <div className="call-dock-who">
          <strong>{title}</strong>
          {title !== number && <span>{number}</span>}
        </div>
        <button type="button" className="call-dock-x" disabled={c.dialing} onClick={c.cancel} aria-label="Close without calling" title="Close"><X size={16} /></button>
      </header>
      <p className="call-dock-status" role="status">{c.dialing ? 'Connecting…' : 'Ready to call'}{c.me?.recording ? ' · Will be recorded' : ''}</p>
      <textarea rows={3} value={notes} placeholder="Call notes…" aria-label="Call notes" onChange={(e) => setNotes(e.target.value)} />
      <div className="call-dock-actions">
        <button ref={go} type="button" className="btn call-answer" disabled={c.dialing} onClick={() => void c.place({ ...to, name }, notes)}><Phone size={15} aria-hidden /> Call</button>
      </div>
    </section>
  );
}

const STATES: Record<ActiveCall['state'], string> = { ringing_you: 'Incoming call', connecting: 'Connecting…', ringing: 'Ringing…', live: 'On the call', ended: 'Call ended' };

function CallCard({ call }: { call: ActiveCall }) {
  const c = useCalling()!;
  const { objectByName } = useApp();
  const [keys, setKeys] = useState(false);
  const [pressed, setPressed] = useState('');
  const [seconds, setSeconds] = useState(0);
  const [notes, setNotes] = useState(call.notes ?? '');
  const saved = useRef('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (call.state !== 'live' || !call.since) return;
    const tick = () => setSeconds(Math.max(0, Math.round((Date.now() - call.since!) / 1000)));
    tick();
    const t = window.setInterval(tick, 1000);
    return () => window.clearInterval(t);
  }, [call.state, call.since]);

  const number = call.number ? displayPhone(call.number) : 'Hidden number';
  const title = call.name || number;
  const ended = call.state === 'ended';
  const status = call.state === 'connecting' && call.via === 'phone' ? 'Ringing your phone. Answer it and press 1.'
    : call.state === 'live' ? clock(seconds) : ended && seconds ? `Call ended, ${clock(seconds)}` : STATES[call.state];
  const dirty = notes.trim() !== saved.current;
  // the call opened on the contact's Activity tab (RecordPage's activitySearch);
  // its own page when it is nobody's
  const code = objectByName.get('calls')?.object_type_id;
  const callUrl = call.contact && code ? `/objects/contacts/${call.contact.id}?tab=activity&${code}=${call.id}` : `/objects/calls/${call.id}`;

  // true: nothing is left unsaved
  async function save(): Promise<boolean> {
    if (!dirty) return true;
    setBusy(true);
    setError(null);
    try {
      await api('PATCH', `/v1/objects/calls/${call.id}`, { properties: { body: notes.trim() || null } });
      saved.current = notes.trim();
      return true;
    } catch (err) {
      setError((err as Error).message);
      return false;
    } finally {
      setBusy(false);
    }
  }
  // once the call is over, saving closes the box too
  const submit = () => {
    if (!dirty || busy) return;
    void save().then((ok) => { if (ok && ended) c.close(); });
  };

  return (
    <section className={`call-dock ${call.state}`} role={call.state === 'ringing_you' ? 'alertdialog' : 'region'} aria-label={call.state === 'ringing_you' ? `Incoming call from ${title}` : `Call with ${title}`}>
      <header>
        <span className="call-dock-icon">{call.direction === 'inbound' ? <PhoneIncoming size={16} aria-hidden /> : <Phone size={16} aria-hidden />}</span>
        <div className="call-dock-who">
          {call.contact ? <Link to={callUrl}>{title}</Link> : <strong>{title}</strong>}
          {title !== number && <span>{number}</span>}
        </div>
        {ended && !dirty && <button type="button" className="call-dock-x" onClick={c.close} aria-label="Close" title="Close"><X size={16} /></button>}
      </header>
      <p className="call-dock-status" role="status">{status}{call.recorded && (call.state === 'ringing' || call.state === 'live') ? ' · Recorded' : ''}</p>
      {call.problem && <p className="error" role="alert">{call.problem}</p>}

      {call.state === 'ringing_you' ? (
        <div className="call-dock-actions">
          <button type="button" className="btn call-end" onClick={c.decline}><PhoneOff size={15} aria-hidden /> Decline</button>
          <button type="button" className="btn call-answer" onClick={c.answer}><Phone size={15} aria-hidden /> Answer</button>
        </div>
      ) : (
        <>
          {!ended && (
            <div className="call-dock-actions">
              {call.via === 'browser' && (
                <>
                  <button type="button" className="btn" aria-pressed={call.muted} onClick={c.mute}>{call.muted ? <MicOff size={15} aria-hidden /> : <Mic size={15} aria-hidden />} {call.muted ? 'Unmute' : 'Mute'}</button>
                  <button type="button" className="btn" aria-expanded={keys} onClick={() => setKeys((k) => !k)}><Grid3x3 size={15} aria-hidden /> Keypad</button>
                </>
              )}
              <button type="button" className="btn call-end" onClick={c.hangUp}><PhoneOff size={15} aria-hidden /> Hang up</button>
            </div>
          )}
          {keys && !ended && (
            <div className="call-keys" role="group" aria-label="Keypad">
              <output aria-label="Keys pressed">{pressed || ' '}</output>
              {KEYS.map((k) => <button key={k} type="button" onClick={() => { c.press(k); setPressed((p) => (p + k).slice(-20)); }}>{k}</button>)}
            </div>
          )}
          <textarea rows={3} value={notes} placeholder="Call notes…" aria-label="Call notes" onChange={(e) => setNotes(e.target.value)}
            onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); submit(); } }} />
          {error && <p className="error" role="alert">{error}</p>}
          <div className="call-dock-foot">
            <Link to={callUrl}>Open the call</Link>
            {ended ? (
              <span>
                {dirty && <button type="button" className="btn small" disabled={busy} onClick={c.close}>Discard</button>}
                <button type="button" className="btn small primary" disabled={!dirty || busy} onClick={submit}>{busy ? 'Saving…' : 'Save notes'}</button>
              </span>
            ) : <button type="button" className="btn small" disabled={!dirty || busy} onClick={submit}>{busy ? 'Saving…' : 'Save notes'}</button>}
          </div>
        </>
      )}
    </section>
  );
}

function Dialer() {
  const c = useCalling()!;
  const [number, setNumber] = useState('');
  const check = useNumberCheck(number, '');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    if (check.display && !c.dialing) void c.place({ to: check.display });
  };
  return (
    <section className="call-dock" role="dialog" aria-label="Call a number" onKeyDown={(e) => { if (e.key === 'Escape') c.setDialer(false); }}>
      <header>
        <span className="call-dock-icon"><Phone size={16} aria-hidden /></span>
        <div className="call-dock-who"><strong>Call a number</strong>{c.me?.from && <span>From {displayPhone(c.me.from)}</span>}</div>
        <button type="button" className="call-dock-x" onClick={() => c.setDialer(false)} aria-label="Close" title="Close"><X size={16} /></button>
      </header>
      <form onSubmit={submit}>
        <input type="tel" autoFocus value={number} maxLength={40} placeholder="+1 555-555-5555" aria-label="Phone number" onFocus={check.onFocus} onBlur={check.onBlur} onChange={(e) => setNumber(e.target.value)} />
        <div className="call-keys" role="group" aria-label="Keypad">
          {KEYS.map((k) => <button key={k} type="button" onClick={() => setNumber((n) => n + k)}>{k}</button>)}
        </div>
        {check.shown && <p className="error" role="alert">{check.shown}</p>}
        <button className="btn call-answer" disabled={!check.display || c.dialing}><Phone size={15} aria-hidden /> Call</button>
      </form>
    </section>
  );
}
