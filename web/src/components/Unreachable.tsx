import { useCallback, useEffect, useRef, useState } from 'react';
import { WifiOff } from 'lucide-react';
import { isWaitingForCrm, onWaitingForCrm } from '../lib/api';
import { waitToRetry } from '../lib/retry';

// In place of the app (or the sign-in buttons) while the CRM cannot be
// reached: no connection, or it is restarting for an update. Asks again by
// itself, waiting longer each time and at once when the connection is back
// (lib/retry.ts), and with a button. onTry answers whether it was reached; the
// caller then draws something else.
export function Unreachable({ onTry, inline }: { onTry: () => Promise<boolean>; inline?: boolean }) {
  const [trying, setTrying] = useState(false);
  const latest = useRef(onTry);
  latest.current = onTry;
  const running = useRef<Promise<boolean> | null>(null);
  const attempt = useCallback(() => (running.current ??= latest.current().finally(() => { running.current = null; })), []);

  useEffect(() => {
    const stop = new AbortController();
    void (async () => {
      for (let tries = 0; ; tries++) {
        await waitToRetry(tries, stop.signal);
        if (stop.signal.aborted || await attempt()) return;
      }
    })();
    return () => stop.abort();
  }, [attempt]);

  async function tryNow() {
    setTrying(true);
    // long enough to see that something happened
    await Promise.all([attempt(), new Promise((r) => setTimeout(r, 400))]);
    setTrying(false);
  }

  const content = (
    <>
      <p className="muted" role="status">
        The CRM is not answering. It may be restarting for an update, or your connection may be down. This page keeps trying and opens by itself.
      </p>
      <div className="login-actions">
        <button type="button" className="btn primary login-retry" onClick={() => void tryNow()} disabled={trying}>{trying ? 'Trying…' : 'Try again'}</button>
      </div>
    </>
  );
  if (inline) return content;
  return (
    <div className="login">
      <div className="login-card">
        <h1>Can’t reach the CRM</h1>
        {content}
      </div>
    </div>
  );
}

// Over the page while something on it waits for the CRM (lib/api.ts): it fills
// in by itself, and this says why it has not. Not for a blink.
const SHOW_AFTER_MS = 1_000;
export function ConnectionNotice() {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const look = () => {
      clearTimeout(timer);
      if (!isWaitingForCrm()) return setShown(false);
      timer = setTimeout(() => setShown(isWaitingForCrm()), SHOW_AFTER_MS);
    };
    look();
    const off = onWaitingForCrm(look);
    return () => { off(); clearTimeout(timer); };
  }, []);
  if (!shown) return null;
  return <div className="connection-notice" role="status"><WifiOff size={16} aria-hidden /> Can’t reach the CRM. Trying again…</div>;
}
