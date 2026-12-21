import { useEffect, useState, type ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';
import { api } from '../lib/api';

// The public sandbox (PCRM_SANDBOX_MODE, api/src/sandbox-mode.ts): a banner
// fixed above every page, the sign-in page included, that cannot be closed.
// /v1/auth/config says whether this is the sandbox (sandbox.next_wipe_at,
// not shown since 2026-12-21); other installs get no sandbox key and show
// nothing.

let loaded: Promise<string | null> | null = null;
const nextWipe = () => {
  loaded ??= api<{ sandbox?: { next_wipe_at?: string } }>('GET', '/v1/auth/config', undefined, null)
    .then((c) => c.sandbox?.next_wipe_at ?? null)
    .catch(() => null);
  return loaded;
};

function SandboxBanner() {
  return (
    <div className="sandbox-banner" role="status">
      <FlaskConical size={16} aria-hidden />
      <span className="sandbox-banner-long">
        <strong>This is a sandbox: do whatever you want.</strong> It is public, so anyone can see the data here,
        including the name and email you sign in with. Everything is wiped every Sunday at midnight UTC.
      </span>
      {/* phones: at most two lines on a 360px screen */}
      <span className="sandbox-banner-short">
        <strong>Sandbox:</strong> public, including your name and email. Wiped Sundays at midnight UTC.
      </span>
    </div>
  );
}

// Wraps the whole app: the banner on top, the page below it
export function SandboxFrame({ children }: { children: ReactNode }) {
  const [at, setAt] = useState<string | null>(null);
  useEffect(() => {
    let live = true;
    nextWipe().then((v) => live && setAt(v));
    return () => { live = false; };
  }, []);
  return (
    <div className={`sandbox-frame${at ? ' on' : ''}`}>
      {at && <SandboxBanner />}
      <div className="sandbox-page">{children}</div>
    </div>
  );
}
