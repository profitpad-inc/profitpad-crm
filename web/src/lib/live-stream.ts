import { afterAnswer, retryWait } from './retry';

// The stream behind live updates (lib/live.ts). The browser reconnects by
// itself when a stream that was open is cut, but gives up for good on any
// answer that is not a stream, such as the proxy's 502 while the CRM restarts.
// Then this asks again, waiting longer each time and at random, so that all
// the open tabs do not come back at once. It stops when the API itself says no
// (signed out, no access, nothing to watch). EventSource does not say which of
// these it was, so a plain request asks first.

const MAX_WAIT_MS = 60_000;
// a stream that lasted this long was a good one: the next wait starts short again
const GOOD_MS = 30_000;
const CLOSED = 2;

export interface LiveStream { close: () => void }

// setUp adds the listeners to each stream opened; onCut: something may have been missed
export function openLiveStream(url: string, setUp: (source: EventSource) => void, onCut: () => void): LiveStream {
  let source: EventSource | null = null;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let asking: AbortController | null = null;
  let tries = 0;
  let closed = false;
  let waiting = false;

  const later = () => {
    waiting = true;
    timer = setTimeout(() => void ask(), retryWait(tries++, MAX_WAIT_MS));
  };
  const open = () => {
    const s = new EventSource(url, { withCredentials: true });
    source = s;
    let since = 0;
    s.addEventListener('ready', () => { since = Date.now(); });
    setUp(s);
    s.onerror = () => {
      if (closed || source !== s) return;
      onCut();
      if (since && Date.now() - since > GOOD_MS) tries = 0;
      since = 0;
      if (s.readyState !== CLOSED) return; // the browser is reconnecting
      source = null;
      later();
    };
  };
  const ask = async () => {
    if (closed || asking) return;
    clearTimeout(timer);
    waiting = false;
    const ctl = asking = new AbortController();
    let next: ReturnType<typeof afterAnswer> = 'later';
    try {
      const res = await fetch(url, { credentials: 'include', headers: { accept: 'text/event-stream' }, cache: 'no-store', signal: ctl.signal });
      next = afterAnswer(res.status);
    } catch {
      // no connection
    }
    ctl.abort(); // only the answer's status was wanted
    asking = null;
    if (closed) return;
    if (next === 'open') open();
    else if (next === 'later') later();
  };
  // the connection is back: soon, not all at once
  const onOnline = () => {
    if (!waiting) return;
    clearTimeout(timer);
    timer = setTimeout(() => void ask(), Math.random() * 1_000);
  };
  window.addEventListener('online', onOnline);
  open();
  return {
    close: () => {
      closed = true;
      clearTimeout(timer);
      asking?.abort();
      source?.close();
      window.removeEventListener('online', onOnline);
    }
  };
}
