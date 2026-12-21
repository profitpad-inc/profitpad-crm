import { useEffect, useState, type ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';
import { api } from '../lib/api';

// The public sandbox (PCRM_SANDBOX_MODE, api/src/sandbox-mode.ts): a banner
// fixed above every page, the sign-in page included, that cannot be closed.
// Other installs get no sandbox key from /v1/auth/config and show nothing.

let loaded: Promise<string | null> | null = null;
const nextWipe = () => {
  loaded ??= api<{ sandbox?: { next_wipe_at?: string } }>('GET', '/v1/auth/config', undefined, null)
    .then((c) => c.sandbox?.next_wipe_at ?? null)
    .catch(() => null);
  return loaded;
};

function wipeText(iso: string): string {
  const at = new Date(iso);
  const utc = at.toLocaleString(undefined, { weekday: 'long', month: 'long', day: 'numeric', hour: 'numeric', minute: '2-digit', timeZone: 'UTC' });
  const local = at.toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
  return `${utc} UTC (${local} your time)`;
}

function SandboxBanner({ at }: { at: string }) {
  return (
    <div className="sandbox-banner" role="status">
      <FlaskConical size={16} aria-hidden />
      <span>
        <strong>This is a sandbox: do whatever you want.</strong> It is public, so anyone can see the data here,
        including the name and email you sign in with. Everything is wiped every Sunday at midnight UTC. Next wipe: {wipeText(at)}.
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
      {at && <SandboxBanner at={at} />}
      <div className="sandbox-page">{children}</div>
    </div>
  );
}
