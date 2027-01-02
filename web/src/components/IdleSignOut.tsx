import { useEffect, useRef } from 'react';
import { useApp } from '../lib/app-context';
import { api } from '../lib/api';
import { confirmDialog } from './confirm';

// Signs the browser out after the idle time set in Settings > Security
// by a Super Admin (Settings > Security > Sign-in). Activity in any tab of the CRM
// counts: the last one is shared through localStorage. Two minutes before the
// end it asks whether to stay signed in. The server ends the session on its
// own as well (auth.ts sessionEndsAt), this just does it on screen.

const KEY = 'pcrm.last_activity';
const WARN_MS = 2 * 60_000;
// The question can still be open after the sign-out, over the login page: its
// answer goes there (Login.tsx), true to sign back in.
export const IDLE_ANSWER = 'pcrm-idle-answer';
const EVENTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'] as const;

const readLast = (): number => {
  try {
    return Number(localStorage.getItem(KEY)) || 0;
  } catch {
    return 0;
  }
};

export function IdleSignOut() {
  const { me, signOut, signOutIdle } = useApp();
  const minutes = me.security?.idle_minutes ?? null;
  const local = useRef(Date.now());
  const warning = useRef(false);

  useEffect(() => {
    if (!minutes) return;
    const limit = minutes * 60_000;
    const touch = () => {
      local.current = Date.now();
      // at most one write a few seconds, typing fires many keydowns
      if (Date.now() - readLast() > 5_000) {
        try {
          localStorage.setItem(KEY, String(local.current));
        } catch {
          // private mode: this tab's own activity still counts
        }
      }
    };
    touch();
    let ended = false;
    for (const e of EVENTS) window.addEventListener(e, touch, { passive: true });
    const timer = window.setInterval(async () => {
      const last = Math.max(local.current, readLast());
      const idle = Date.now() - last;
      if (idle >= limit) {
        window.clearInterval(timer);
        ended = true;
        signOutIdle();
        return;
      }
      if (idle >= limit - WARN_MS && !warning.current) {
        warning.current = true;
        const stay = await confirmDialog(
          `You have not used the CRM for a while. For security you will be signed out in ${Math.ceil((limit - idle) / 60_000)} minutes.`,
          { title: 'Still there?', confirmLabel: 'Stay signed in', cancelLabel: 'Sign out' }
        );
        warning.current = false;
        if (ended) {
          // also forgets the account, as Sign out does
          if (!stay) void api('POST', '/v1/auth/logout').catch(() => undefined);
          window.dispatchEvent(new CustomEvent(IDLE_ANSWER, { detail: stay }));
          return;
        }
        if (!stay) return signOut();
        if (Date.now() - Math.max(local.current, readLast()) < limit) touch();
      }
    }, 15_000);
    return () => {
      window.clearInterval(timer);
      for (const e of EVENTS) window.removeEventListener(e, touch);
    };
  }, [minutes, signOut, signOutIdle]);

  return null;
}
