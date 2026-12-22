import { useEffect, useState } from 'react';
import { api } from './api';

// The public sandbox (PCRM_SANDBOX_MODE, api/src/sandbox-mode.ts). The API
// refuses some settings there (keys, Suggest addresses off, payments, mailbox,
// calendar and Zoom connections, new connections, Strict mode, "Sign in as");
// the UI greys those controls out with useSandbox().
// /v1/auth/config carries sandbox.next_wipe_at only on the sandbox.

let loaded: Promise<boolean> | null = null;
export const loadSandbox = (): Promise<boolean> => {
  loaded ??= api<{ sandbox?: { next_wipe_at?: string } }>('GET', '/v1/auth/config', undefined, null)
    .then((c) => Boolean(c.sandbox))
    .catch(() => false);
  return loaded;
};

// null until it is known, for places that would otherwise flash the wrong thing
export function useSandboxKnown(): boolean | null {
  const [on, setOn] = useState<boolean | null>(null);
  useEffect(() => {
    let live = true;
    loadSandbox().then((v) => live && setOn(v));
    return () => { live = false; };
  }, []);
  return on;
}

export const useSandbox = (): boolean => useSandboxKnown() === true;

// The form behind every "Request a demo" button on the ProfitPad CRM landing page
export const DEMO_FORM_URL = 'https://crm.profitpad.com/p/form/#request-a-demo';

// Shown beside a control that is greyed out in the sandbox
export const SANDBOX_LOCKED = 'Locked in the sandbox.';
