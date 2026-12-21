import { useEffect, useRef, type ReactNode } from 'react';
import { FlaskConical } from 'lucide-react';
import { useSandbox } from '../lib/sandbox';

// The public sandbox (PCRM_SANDBOX_MODE, api/src/sandbox-mode.ts): a banner
// fixed above every page, the sign-in page included, that cannot be closed.
// Other installs show nothing (lib/sandbox.ts).

// Its height goes in --sandbox-banner-h, so layouts sized to the window
// (100vh, 100dvh) can leave room for it: calc(100vh - var(--sandbox-banner-h, 0px))
function SandboxBanner() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const root = document.documentElement.style;
    const set = () => root.setProperty('--sandbox-banner-h', `${el.offsetHeight}px`);
    set();
    const watch = new ResizeObserver(set);
    watch.observe(el);
    return () => { watch.disconnect(); root.removeProperty('--sandbox-banner-h'); };
  }, []);
  return (
    <div className="sandbox-banner" role="status" ref={ref}>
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
  const on = useSandbox();
  return (
    <div className={`sandbox-frame${on ? ' on' : ''}`}>
      {on && <SandboxBanner />}
      <div className="sandbox-page">{children}</div>
    </div>
  );
}
