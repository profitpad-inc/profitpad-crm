import { createContext, lazy, Suspense, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import type { Call, Device } from '@twilio/voice-sdk';
import { api } from './api';
import { useApp } from './app-context';

// Calling from the CRM (api/src/calling/*, docs/calling.md). While someone is
// signed in and takes calls in the browser, each open tab is signed in to
// Twilio and rings. The card in the corner (components/CallDock.tsx) shows the
// call. Calls through the person's own phone show there too, followed by asking
// the API how they are doing.

export interface CallPrefs { ring_browser: boolean; ring_phone: boolean; own_phone: string | null; call_with: 'browser' | 'phone'; number: string | null }
export interface CallsMe { ready: boolean; can_call: boolean; recording: boolean; from: string | null; own_numbers: string[]; prefs: CallPrefs }
export interface Dial {
  to: string; name?: string | null; contact_id?: string; object?: string; id?: string;
  // health information: the box before the call does not show the number
  hidden?: boolean;
}

export interface ActiveCall {
  id: string;
  direction: 'inbound' | 'outbound';
  via: 'browser' | 'phone';
  // ringing_you: an incoming call to answer
  state: 'ringing_you' | 'connecting' | 'ringing' | 'live' | 'ended';
  number: string | null;
  contact: { id: string; name: string | null } | null;
  name: string | null;
  recorded: boolean;
  since: number | null;
  muted: boolean;
  problem: string | null;
  // typed before the call, not saved yet
  notes?: string;
}

interface Calling {
  me: CallsMe | null;
  // calling is set up and this person may use it
  on: boolean;
  call: ActiveCall | null;
  dialing: boolean;
  dialer: boolean;
  setDialer: (open: boolean) => void;
  // opens the box in the corner for a call; its Call button places it
  start: (d: Dial) => void;
  ready: Dial | null;
  cancel: () => void;
  place: (d: Dial, notes?: string) => Promise<void>;
  answer: () => void;
  decline: () => void;
  hangUp: () => void;
  mute: () => void;
  press: (digit: string) => void;
  close: () => void;
  setPrefs: (p: CallPrefs) => void;
}
const Ctx = createContext<Calling | null>(null);
export const useCalling = (): Calling | null => useContext(Ctx);

interface Live {
  direction: 'inbound' | 'outbound'; state: 'starting' | 'ringing' | 'live' | 'ended'; their_number: string | null; recorded: boolean;
  contact: { id: string; name: string | null } | null; answered_at: string | null;
}
const readLive = (id: string) => api<Live>('GET', `/v1/calls/${id}/live`);

// What went wrong, in words for the person calling
function problemOf(err: unknown): string {
  const e = err as { code?: number; message?: string; name?: string };
  if (e?.code === 31401 || e?.code === 31402 || e?.name === 'NotAllowedError') return 'The browser may not use your microphone. Allow it for this site, then try again.';
  if (e?.code === 31005 || e?.code === 53000 || e?.code === 31009) return 'The connection to Twilio was lost. Check your internet connection.';
  return e?.message || 'The call did not go through.';
}

const CallDock = lazy(() => import('../components/CallDock').then((m) => ({ default: m.CallDock })));

export function CallingProvider({ children }: { children: ReactNode }) {
  const { me: user, toast } = useApp();
  const [me, setMe] = useState<CallsMe | null>(null);
  const [call, setCall] = useState<ActiveCall | null>(null);
  const [dialing, setDialing] = useState(false);
  const [dialer, showDialer] = useState(false);
  const [ready, setReady] = useState<Dial | null>(null);
  const setDialer = useCallback((open: boolean) => {
    if (open) setReady(null);
    showDialer(open);
  }, []);
  const device = useRef<Device | null>(null);
  const line = useRef<Call | null>(null);
  const starting = useRef(false);
  const now = useRef<ActiveCall | null>(null);
  now.current = call;
  const change = useCallback((id: string, patch: Partial<ActiveCall>) => setCall((c) => (c?.id === id && c.state !== 'ended' ? { ...c, ...patch } : c)), []);

  useEffect(() => {
    if (!user.user) return;
    api<CallsMe>('GET', '/v1/calls/me').then(setMe).catch(() => setMe(null));
  }, [user.user]);
  const on = !!me?.ready && me.can_call;
  const listen = !!me?.ready && me.prefs.ring_browser;

  // ---- one line, browser calls ----
  const follow = useCallback((c: Call, id: string) => {
    line.current = c;
    const over = (patch: Partial<ActiveCall> = {}) => {
      if (line.current !== c) return;
      line.current = null;
      change(id, { ...patch, state: 'ended' });
    };
    c.on('mute', (muted: boolean) => change(id, { muted }));
    c.on('ringing', () => change(id, { state: 'ringing' }));
    c.on('disconnect', () => over());
    // the caller gave up, or it was answered in another tab or by someone else
    c.on('cancel', () => {
      if (line.current !== c) return;
      line.current = null;
      setCall((x) => (x?.id === id ? null : x));
    });
    c.on('reject', () => { if (line.current === c) line.current = null; });
    c.on('error', (err: unknown) => {
      change(id, { problem: problemOf(err) });
      if (c.status() === 'closed') over();
    });
  }, [change]);

  const incoming = useCallback((c: Call) => {
    const id = c.customParameters.get('call_id');
    if (!id || now.current && now.current.state !== 'ended' || starting.current) return c.ignore();
    const number = /^\+\d/.test(c.parameters.From ?? '') ? c.parameters.From! : null;
    follow(c, id);
    setCall({ id, direction: 'inbound', via: 'browser', state: 'ringing_you', number, contact: null, name: null, recorded: false, since: null, muted: false, problem: null });
    readLive(id).then((l) => {
      change(id, { contact: l.contact, name: l.contact?.name ?? null, number: l.their_number, recorded: l.recorded });
      if (document.visibilityState === 'hidden' && 'Notification' in window && Notification.permission === 'granted') {
        const n = new Notification('Incoming call', { body: l.contact?.name ?? l.their_number ?? 'Hidden number', tag: `call-${id}` });
        n.onclick = () => { window.focus(); n.close(); };
        c.once('cancel', () => n.close());
        c.once('accept', () => n.close());
      }
    }).catch(() => undefined);
  }, [follow, change]);

  // Signs this tab in to Twilio (once), for calls either way
  const getDevice = useRef<Promise<Device> | null>(null);
  const connect = useCallback((): Promise<Device> => {
    getDevice.current ??= (async () => {
      const [{ Device: Twilio }, first] = await Promise.all([import('@twilio/voice-sdk'), api<{ token: string }>('POST', '/v1/calls/token')]);
      // closeProtection: closing the tab during a call asks first
      const d = new Twilio(first.token, { closeProtection: true, appName: 'crm', codecPreferences: ['opus', 'pcmu'] as never });
      const renew = () => api<{ token: string }>('POST', '/v1/calls/token').then((r) => d.updateToken(r.token));
      d.on('tokenWillExpire', () => void renew().catch(() => undefined));
      // a laptop that slept past the token's hour wakes up with an old one. Once
      // a minute at most, and never for a token Twilio refuses for another
      // reason (the key was deleted, say): asking again at once would go on for ever
      let renewed = 0;
      d.on('error', (err: { code?: number }) => {
        if (err.code !== 20104 || Date.now() - renewed < 60_000) return;
        renewed = Date.now();
        void renew().then(() => (d.state === 'unregistered' && wantRing.current ? d.register() : undefined)).catch(() => undefined);
      });
      device.current = d;
      return d;
    })().catch((err) => {
      getDevice.current = null; // tried again next time
      throw err;
    });
    return getDevice.current;
  }, []);

  const wantRing = useRef(false);
  wantRing.current = listen;
  useEffect(() => {
    if (!listen) return;
    let live = true;
    let letGo: (() => void) | undefined;
    const register = async () => {
      const d = await connect();
      if (!live) return;
      d.on('incoming', incoming);
      if (d.state === 'unregistered') await d.register();
      // every tab shows the call; only one of them plays the ring
      if (!navigator.locks || !d.audio) return;
      d.audio.incoming(false);
      void navigator.locks.request('pcrm-ringing-tab', () => {
        if (!live) return;
        d.audio?.incoming(true);
        return new Promise<void>((done) => { letGo = done; });
      });
    };
    void register().catch(() => undefined);
    // back online or awake: signed out by then
    const again = () => {
      const d = device.current;
      if (!d) void register().catch(() => undefined);
      else if (document.visibilityState === 'visible' && d.state === 'unregistered') {
        void api<{ token: string }>('POST', '/v1/calls/token').then((r) => { d.updateToken(r.token); return d.register(); }).catch(() => undefined);
      }
    };
    window.addEventListener('online', again);
    document.addEventListener('visibilitychange', again);
    return () => {
      live = false;
      letGo?.();
      window.removeEventListener('online', again);
      document.removeEventListener('visibilitychange', again);
      const d = device.current;
      d?.off('incoming', incoming);
      if (d?.state === 'registered') void d.unregister().catch(() => undefined);
    };
  }, [listen, connect, incoming]);
  // signing out of the CRM signs out of Twilio
  useEffect(() => () => {
    device.current?.destroy();
    device.current = null;
    getDevice.current = null;
  }, []);

  // ---- how the call is doing, for what the browser cannot tell ----
  const id = call?.id;
  const watching = !!call && call.state !== 'ended' && call.state !== 'ringing_you' && !(call.via === 'browser' && call.state === 'live');
  useEffect(() => {
    if (!id || !watching) return;
    const look = () => readLive(id).then((l) => {
      if (l.state === 'live') change(id, { state: 'live', since: l.answered_at ? Date.parse(l.answered_at) : Date.now() });
      else if (l.state === 'ended' && !line.current) change(id, { state: 'ended' });
      else if (l.state === 'ringing') change(id, { state: 'ringing' });
    }).catch(() => undefined);
    const t = window.setInterval(look, 1500);
    return () => window.clearInterval(t);
  }, [id, watching, change]);

  const start = useCallback((d: Dial) => {
    if (starting.current) return;
    if (now.current && now.current.state !== 'ended') return toast('Finish the call you are on first.');
    showDialer(false);
    setReady(d);
  }, [toast]);

  const place = useCallback(async (d: Dial, notes?: string) => {
    if (starting.current) return;
    if (now.current && now.current.state !== 'ended') return toast('Finish the call you are on first.');
    starting.current = true;
    setDialing(true);
    showDialer(false);
    let callId: string | null = null;
    try {
      // the microphone first, so nobody is rung by someone who cannot talk
      if (me?.prefs.call_with !== 'phone') {
        const mic = await navigator.mediaDevices.getUserMedia({ audio: true });
        mic.getTracks().forEach((t) => t.stop());
        await connect();
      }
      const r = await api<{ call_id: string; via: 'browser' | 'phone'; to: string; recorded: boolean; contact: ActiveCall['contact']; name: string | null }>(
        'POST', '/v1/calls/dial', { to: d.to, contact_id: d.contact_id, object: d.object, id: d.id, via: me?.prefs.call_with });
      callId = r.call_id;
      setCall({
        id: r.call_id, direction: 'outbound', via: r.via, state: 'connecting', number: r.to, contact: r.contact, name: r.contact?.name ?? r.name ?? d.name ?? null,
        recorded: r.recorded, since: null, muted: false, problem: null, notes
      });
      setReady(null);
      if (r.via === 'browser') follow(await (await connect()).connect({ params: { call_id: r.call_id } }), r.call_id);
    } catch (err) {
      if (callId) {
        change(callId, { state: 'ended', problem: problemOf(err) });
        void api('POST', `/v1/calls/${callId}/hangup`).catch(() => undefined);
      } else toast(problemOf(err));
    } finally {
      starting.current = false;
      setDialing(false);
    }
  }, [me, connect, follow, change, toast]);

  // any phone number shown as a link, in a table or a property, calls from here
  // too. Caught on the way down: some links keep their clicks to themselves
  useEffect(() => {
    if (!on) return;
    const onClick = (e: MouseEvent) => {
      if (e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
      const link = (e.target as Element | null)?.closest?.('a[href^="tel:"]');
      const to = link && /^tel:(\+?[\d-]+)/.exec(link.getAttribute('href')!)?.[1];
      if (!to) return;
      e.preventDefault();
      e.stopPropagation();
      // the record it is on, so the call is saved there too
      const at = /^\/objects\/([^/]+)\/([0-9a-f]{10})$/.exec(window.location.pathname);
      start({ to, ...(at ? { object: at[1], id: at[2] } : {}) });
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [on, start]);

  const answer = () => {
    const c = line.current;
    if (!c || !call) return;
    c.once('accept', () => change(call.id, { state: 'live', since: Date.now() }));
    change(call.id, { state: 'connecting' });
    c.accept();
  };
  const decline = () => {
    line.current?.reject();
    line.current = null;
    setCall(null);
  };
  const hangUp = () => {
    if (!call) return;
    if (line.current) return line.current.disconnect();
    void api('POST', `/v1/calls/${call.id}/hangup`).then(() => change(call.id, { state: 'ended' })).catch((err) => change(call.id, { problem: (err as Error).message }));
  };

  return (
    <Ctx.Provider value={{
      me, on, call, dialing, dialer, setDialer, start, ready, cancel: () => setReady(null), place, answer, decline, hangUp, close: () => setCall((c) => (c?.state === 'ended' ? null : c)),
      mute: () => line.current?.mute(!line.current.isMuted()), press: (digit) => line.current?.sendDigits(digit),
      setPrefs: (prefs) => setMe((m) => (m ? { ...m, prefs } : m))
    }}>
      {children}
      {(call || dialer || ready) && <Suspense fallback={null}><CallDock /></Suspense>}
    </Ctx.Provider>
  );
}
