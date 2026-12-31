import { useState, type FormEvent } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../lib/api';
import { SettingRow } from './settings';

// Puts a number on Signal without a phone (api/src/sms/signal-register.ts):
// the number, a captcha when Signal asks for one, then the code it sends.

type Step = 'number' | 'captcha' | 'code' | 'pin';
interface Answer { step: 'captcha' | 'code' | 'pin' | 'done'; message: string | null }

const CAPTCHA_PAGE = 'https://signalcaptchas.org/registration/generate.html';

export function SignalRegister({ disabled, onDone, onCancel }: { disabled: boolean; onDone: (message: string | null) => void; onCancel: () => void }) {
  const [step, setStep] = useState<Step>('number');
  const [number, setNumber] = useState('');
  const [name, setName] = useState('');
  const [captcha, setCaptcha] = useState('');
  const [code, setCode] = useState('');
  const [pin, setPin] = useState('');
  // how the code was asked for, so a captcha in between does not change it
  const [voice, setVoice] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const off = disabled || busy;

  async function ask(path: 'register' | 'verify', body: object) {
    setBusy(true);
    setError(null);
    try {
      const r = await api<Answer>('POST', `/v1/sms/channels/signal/${path}`, { number: number.trim(), ...body });
      if (r.step === 'done') return onDone(r.message);
      setStep(r.step);
      setCaptcha('');
      if (r.step === 'code') setCode('');
      setError(r.message);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }
  const sendCode = (byCall: boolean) => {
    setVoice(byCall);
    return ask('register', { voice: byCall });
  };
  function submit(e: FormEvent) {
    e.preventDefault();
    if (step === 'number') void sendCode(false);
    else if (step === 'captcha') void ask('register', { voice, captcha: captcha.trim() });
    else void ask('verify', { code, name, ...(step === 'pin' ? { pin } : {}) });
  }
  const ready = step === 'number' ? !!number.trim() && !!name.trim() : step === 'captcha' ? !!captcha.trim() : code.replace(/\D/g, '').length === 6 && (step !== 'pin' || !!pin.trim());

  return (
    <form onSubmit={submit}>
      {step === 'number' && <>
        <SettingRow label="Number to register" htmlFor="signal-new-number" hint="It must be able to get a text or a call. If it is on Signal already, Signal stops working on the phone that has it.">
          <input id="signal-new-number" type="tel" value={number} disabled={off} maxLength={40} placeholder="+1 555-555-5555" onChange={(e) => setNumber(e.target.value)} />
        </SettingRow>
        <SettingRow label="Name" htmlFor="signal-new-name" hint="What contacts see on Signal, such as your business name.">
          <input id="signal-new-name" value={name} disabled={off} maxLength={100} onChange={(e) => setName(e.target.value)} />
        </SettingRow>
      </>}
      {step === 'captcha' && (
        <SettingRow label="Signal wants to know you are a person" htmlFor="signal-captcha"
          hint={<>Open <a href={CAPTCHA_PAGE} target="_blank" rel="noopener noreferrer">Signal’s page</a> and solve it. Then right-click “Open Signal” there (on a phone, press and hold it), copy the link, and paste it here right away.</>}>
          <input id="signal-captcha" value={captcha} disabled={off} spellCheck={false} autoComplete="off" placeholder="signalcaptcha://…" onChange={(e) => setCaptcha(e.target.value)} />
        </SettingRow>
      )}
      {(step === 'code' || step === 'pin') && (
        <SettingRow label="Code from Signal" htmlFor="signal-code"
          hint={<>{voice ? 'Signal is calling' : 'Signal texted a code to'} {number}. If that number’s texts come to this CRM, the code is in <Link to="/objects/sms_messages" target="_blank">Text messages</Link>. Never give it to anyone.</>}>
          <input id="signal-code" value={code} disabled={off} inputMode="numeric" autoComplete="one-time-code" maxLength={9} placeholder="123-456" onChange={(e) => setCode(e.target.value)} />
        </SettingRow>
      )}
      {step === 'pin' && (
        <SettingRow label="Signal PIN" htmlFor="signal-pin" hint="Set earlier in Signal by whoever had this number there.">
          <input id="signal-pin" type="password" value={pin} disabled={off} autoComplete="off" onChange={(e) => setPin(e.target.value)} />
        </SettingRow>
      )}
      {error && <div className="field-error" role="alert">{error}</div>}
      <div className="key-row">
        <button type="submit" className="btn primary" disabled={off || !ready}>{busy ? 'One moment…' : step === 'number' ? 'Send the code' : step === 'captcha' ? 'Continue' : 'Register'}</button>
        {step === 'code' && <button type="button" className="btn" disabled={off} onClick={() => void sendCode(true)}>Call instead</button>}
        {step !== 'number' && <button type="button" className="btn" disabled={off} onClick={() => { setStep('number'); setError(null); }}>Start again</button>}
        <button type="button" className="btn ghost" disabled={busy} onClick={onCancel}>Cancel</button>
      </div>
    </form>
  );
}
