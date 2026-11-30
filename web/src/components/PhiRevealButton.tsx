import { useEffect, useState } from 'react';
import { Eye, EyeOff } from 'lucide-react';
import { hideAllPhi, revealAllPhi, usePhiReveal } from '../lib/phi-reveal';

// Shows every health information (PHI) value on the page for a minute, with
// the seconds left; clicking again hides them at once. Only on computers:
// phones show PHI values as usual (lib/display.tsx).
const NO_HOVER = typeof window !== 'undefined' && typeof window.matchMedia === 'function' && window.matchMedia('(hover: none)').matches;

export function PhiRevealButton({ className }: { className?: string }) {
  const { until } = usePhiReveal();
  const [now, setNow] = useState(() => Date.now());
  const on = until > now;
  useEffect(() => {
    if (!until) return;
    setNow(Date.now());
    const t = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(t);
  }, [until]);
  if (NO_HOVER) return null;
  const left = Math.max(0, Math.ceil((until - now) / 1000));
  return (
    <button
      type="button"
      className={`btn small ghost phi-reveal-btn${on ? ' on' : ''}${className ? ` ${className}` : ''}`}
      onClick={() => (on ? hideAllPhi() : revealAllPhi())}
      aria-pressed={on}
      title={on ? 'Hide health information now' : 'Show all health information (PHI) for 60 seconds'}
    >
      {on ? <EyeOff size={14} aria-hidden /> : <Eye size={14} aria-hidden />}
      {on ? ` Hide PHI (${left}s)` : ' Show PHI'}
    </button>
  );
}
