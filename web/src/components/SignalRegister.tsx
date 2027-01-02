import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { api } from '../lib/api';
import { browserLink, chromeLink, iosWithoutChrome } from '../lib/browser-link';
import { displayPhone } from '../lib/phone-display';
import { Loading } from './Loading';
import { SettingRow } from './settings';

// Puts a number on Signal without a phone (api/src/sms/signal-register.ts):
// the number, a captcha when Signal asks for one, then the code it sends. When
// that is texted to this CRM, it is found and used by itself.

type Step = 'number' | 'captcha' | 'code' | 'pin';
interface Answer { step: 'captcha' | 'code' | 'pin' | 'done'; message: string | null; asked_at?: string }

const CAPTCHA_PAGE = 'https://signalcaptchas.org/registration/generate.html';
const LOOK_EVERY_MS = 3000;

// How far it was: the captcha is on another page, and a phone may load this
// one again on the way back. Never the code or the PIN.
interface Saved { at: number; step: Step; number: string; name: string; voice: boolean; askedAt: string | null }
const KEY = 'signal-register';
const KEEP_MS = 30 * 60_000;
function saved(): Saved | null {
  try {
    const s = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Saved | null;
    return s && Date.now() - s.at < KEEP_MS ? s : null;
  } catch {
    return null;
  }
}
function forget() {
  try { localStorage.removeItem(KEY); } catch { /* not kept, then */ }
}
export const registrationOpen = () => !!saved();

export function SignalRegister({ disabled, suggested, onDone, onCancel }: {
  disabled: boolean;
  // the number texts go out from, in the box to begin with
  suggested: string | null;
  onDone: (message: string | null) => void;
  onCancel: () => void;
}) {
  const [before] = useState(saved);
  const [step, setStep] = useState<Step>(before?.step ?? 'number');
  const [number, setNumber] = useState(before?.number ?? (suggested ? displayPhone(suggested) : ''));
  const [name, setName] = useState(before?.name ?? '');
  const [captcha, setCaptcha] = useState('');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  // how the code was asked for, so a captcha in between does not change it
  const [voice, setVoice] = useState(before?.voice ?? false);
  const [askedAt, setAskedAt] = useState<string | null>(before?.askedAt ?? null);
  // whether the number's texts come to this CRM
  const [comesHere, setComesHere] = useState(false);
  const [copied, setCopied] = useState(false);
  // Safari on an iPhone does not offer to copy that page's link, Chrome does
  const [needsChrome] = useState(iosWithoutChrome);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = disabled || busy;
  const working = useRef(false);

  useEffect(() => {
    if (step === 'number') return forget();
    try {
      localStorage.setItem(KEY, JSON.stringify({ at: Date.now(), step, number, name, voice, askedAt } satisfies Saved));
    } catch { /* private browsing: it starts over, then */ }
  }, [step, number, name, voice, askedAt]);

  const ask = useCallback(async (path: 'register' | 'verify', body: object) => {
    if (working.current) return;
    working.current = true;
    setBusy(true);
    setError(null);
    try {
      const r = await api<Answer>('POST', `/v1/sms/channels/signal/${path}`, { number: number.trim(), ...body });
      if (r.step === 'done') {
        forget();
        return onDone(r.message);
      }
      setStep(r.step);
      setCaptcha('');
      if (r.step === 'code') {
        setCode('');
        setAskedAt(r.asked_at ?? null);
      }
      setError(r.message);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      working.current = false;
      setBusy(false);
    }
  }, [number, onDone]);

  const sendCode = (byCall: boolean) => {
    setVoice(byCall);
    return ask('register', { voice: byCall });
  };
  const sendCaptcha = (text: string) => {
    const link = /signalcaptcha:\/\/\S+/.exec(text)?.[0];
    if (!link) return setError('That is not the link from Signal’s page. It starts with signalcaptcha://');
    setCaptcha(link);
    void ask('register', { voice, captcha: link });
  };
  async function pasteCaptcha() {
    try {
      sendCaptcha(await navigator.clipboard.readText());
    } catch {
      setError('The browser did not allow reading what you copied. Paste it into the box instead.');
    }
  }

  async function copyAddress() {
    try {
      await navigator.clipboard.writeText(CAPTCHA_PAGE);
      setCopied(true);
      window.setTimeout(() => setCopied(false), 2000);
    } catch {
      setError(`The address could not be copied. It is ${CAPTCHA_PAGE}`);
    }
  }

  // looks for the text with the code, and goes on with it. Each code once: a
  // refused one stays in the box
  const used = useRef('');
  const latest = useRef({ ask, name });
  latest.current = { ask, name };
  useEffect(() => {
    if (step !== 'code' || !askedAt || voice || disabled) return;
    let live = true;
    const look = () => {
      if (working.current) return;
      api<{ comes_here: boolean; code: string | null }>('GET', `/v1/sms/channels/signal/code?number=${encodeURIComponent(number.trim())}&since=${encodeURIComponent(askedAt)}`)
        .then((r) => {
          if (!live) return;
          setComesHere(r.comes_here);
          if (!r.code || used.current === r.code || working.current) return;
          used.current = r.code;
          setCode(r.code);
          void latest.current.ask('verify', { code: r.code, name: latest.current.name });
        })
        .catch(() => undefined); // the box is there to type it in
    };
    look();
    const t = setInterval(look, LOOK_EVERY_MS);
    return () => { live = false; clearInterval(t); };
  }, [step, askedAt, voice, number, disabled]);

  function submit(e: FormEvent) {
    e.preventDefault();
    if (step === 'number') void sendCode(false);
    else if (step === 'captcha') sendCaptcha(captcha);
    else void ask('verify', { code, name, ...(step === 'pin' ? { pin } : {}) });
  }
  const ready = step === 'number' ? !!number.trim() && !!name.trim() : step === 'captcha' ? !!captcha.trim() : code.replace(/\D/g, '').length === 6 && (step !== 'pin' || !!pin.trim());
  const canPaste = typeof navigator.clipboard?.readText === 'function';
  const looking = step === 'code' && comesHere && !voice && !code && !busy;

  return (
    <form onSubmit={submit}>
      {step === 'number' && <>
        <SettingRow label="Number to register" htmlFor="signal-new-number" hint={`${suggested ? 'Your Twilio number is filled in: it can have texts and Signal at the same time. ' : 'It must be able to get a text or a call. '}If it is on Signal already, Signal stops working on the phone that has it.`}>
          <input id="signal-new-number" type="tel" value={number} disabled={off} maxLength={40} placeholder="+1 555-555-5555" onChange={(e) => setNumber(e.target.value)} />
        </SettingRow>
        <SettingRow label="Name" htmlFor="signal-new-name" hint="What contacts see on Signal, such as your business name.">
          <input id="signal-new-name" value={name} disabled={off} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </SettingRow>
      </>}
      {step === 'captcha' && (
        <SettingRow label="Signal wants to know you are a person" htmlFor="signal-captcha"
          hint={`Solve it on Signal’s page. Then press and hold “Open Signal” there (on a computer, right-click it), copy the link, and come back here right away.${needsChrome ? ' On an iPhone this needs Chrome: Safari does not let you copy that link. Without Chrome, open this page on a computer.' : ''}`}>
          <div className="key-row">
            {needsChrome ? <a className="btn" {...chromeLink(CAPTCHA_PAGE)}>1. Open in Chrome</a> : <a className="btn" {...browserLink(CAPTCHA_PAGE)}>1. Open Signal’s page</a>}
            {canPaste && <button type="button" className="btn primary" disabled={off} onClick={() => void pasteCaptcha()}>{busy ? 'One moment…' : '2. Paste the link'}</button>}
            {needsChrome && <button type="button" className="btn ghost" disabled={off} onClick={() => void copyAddress()}>{copied ? 'Copied' : 'Copy the page’s address'}</button>}
          </div>
          <input id="signal-captcha" value={captcha} disabled={off} spellCheck={false} autoComplete="off" placeholder={canPaste ? 'Or paste it here: signalcaptcha://…' : 'signalcaptcha://…'} onChange={(e) => setCaptcha(e.target.value)}
            onPaste={(e) => {
              const text = e.clipboardData.getData('text');
              if (!text.includes('signalcaptcha://')) return;
              e.preventDefault();
              sendCaptcha(text);
            }} />
        </SettingRow>
      )}
      {(step === 'code' || step === 'pin') && (
        <SettingRow label="Code from Signal" htmlFor="signal-code"
          hint={voice ? `Signal is calling ${number}. Type in the code it says.`
            : comesHere ? `Signal texted it to ${number}, which comes to this CRM. It is filled in by itself.` : `Signal texted it to ${number}. Never give it to anyone.`}>
          <input id="signal-code" value={code} disabled={off} inputMode="numeric" autoComplete="one-time-code" maxLength={9} placeholder="123-456" onChange={(e) => setCode(e.target.value)} />
          {looking && <Loading inline label="Waiting for the text with the code" />}
        </SettingRow>
      )}
      {step === 'pin' && (
        <SettingRow label="Signal PIN" htmlFor="signal-pin" hint="Set earlier in Signal by whoever had this number there.">
          <input id="signal-pin" type="password" value={pin} disabled={off} autoComplete="off" onChange={(e) => setPin(e.target.value)} />
        </SettingRow>
      )}
      {error && <div className="field-error" role="alert">{error}</div>}
      <div className="key-row">
        {(step !== 'captcha' || !canPaste || !!captcha) && (
          <button type="submit" className="btn primary" disabled={off || !ready}>{busy ? 'One moment…' : step === 'number' ? 'Send the code' : step === 'captcha' ? 'Continue' : 'Register'}</button>
        )}
        {step === 'code' && <button type="button" className="btn" disabled={off} onClick={() => void sendCode(false)}>New code</button>}
        {step === 'code' && <button type="button" className="btn" disabled={off} onClick={() => void sendCode(true)}>Call instead</button>}
        {step !== 'number' && <button type="button" className="btn" disabled={off} onClick={() => { setStep('number'); setError(null); setCode(''); setPin(''); }}>Start again</button>}
        <button type="button" className="btn ghost" disabled={busy} onClick={() => { forget(); onCancel(); }}>Cancel</button>
      </div>
    </form>
  );
}
