import { startEarly } from './api';
import { mePath, SIGNED_IN_KEY, startPaths, wasSignedIn } from './start-list';

// The requests a page needs as the app starts, sent together instead of one
// round trip after another: who is signed in, what the menu shows, and the
// open page's own first reads (lib/start-list.ts). Each answer waits for the
// code that asks for it (startEarly in lib/api.ts). Nothing is drawn before
// /v1/me has answered, and every request goes through the API's own permission checks.
// In a built app a script inside index.html has sent them already, before this
// file arrived (lib/start-inline.ts); those answers are taken over here.

export const ME_PATH = mePath();

export function rememberSignedIn(on: boolean): void {
  try {
    if (on) localStorage.setItem(SIGNED_IN_KEY, '1');
    else localStorage.removeItem(SIGNED_IN_KEY);
  } catch {
    // blocked storage: the requests go one after another
  }
}

export function startRequests(): void {
  const sent = window.__pcrmEarly;
  delete window.__pcrmEarly;
  for (const path of startPaths(window.location, import.meta.env.BASE_URL, wasSignedIn())) startEarly(path, sent?.[path]);
}
