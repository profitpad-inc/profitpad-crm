import { useSyncExternalStore } from 'react';

// Shared state for health information values (property option phi,
// lib/display.tsx PhiValue). On a computer every PHI value on the page shows
// while the pointer is over any one of them, and the Show PHI button
// (components/PhiRevealButton.tsx) shows them all for a minute.

export const REVEAL_MS = 60_000;
// a short grace period when the pointer leaves, so a value that changes width
// as it shows does not flicker under the pointer
const LEAVE_MS = 200;

let hovering = 0;
let until = 0;
let revealTimer: number | null = null;
const listeners = new Set<() => void>();
let snapshot = { hover: false, until: 0 };

function emit() {
  snapshot = { hover: hovering > 0, until };
  for (const l of listeners) l();
}

export function phiHoverStart() {
  hovering += 1;
  emit();
}

// The elements the pointer is over that count as pointing at health
// information: a PHI value, or a whole property row or table cell holding
// one (the value alone is a small target). Kept in a set so a hover is never
// counted twice, and checked on every pointer move: an element the pointer
// has left without a mouseleave (it was re-drawn or removed, an editor opened
// over it) is let go there, so values never stay shown by mistake.
const active = new Set<Element>();

function enter(el: Element) {
  if (active.has(el)) return;
  active.add(el);
  phiHoverStart();
}

function leave(el: Element) {
  if (!active.delete(el)) return;
  phiHoverEnd();
}

export const phiHoverHandlers = {
  onMouseEnter: (e: { currentTarget: Element }) => enter(e.currentTarget),
  onMouseLeave: (e: { currentTarget: Element }) => leave(e.currentTarget)
};

let checking = false;
function checkPointer(e: MouseEvent) {
  if (active.size === 0 || checking) return;
  checking = true;
  const target = e.target as Node | null;
  requestAnimationFrame(() => {
    checking = false;
    for (const el of [...active]) {
      if (!el.isConnected || !target || !el.contains(target)) leave(el);
    }
  });
}

// Every leave takes its own enter back after the grace period. (One shared
// timer, cancelled by the next enter, lost a leave when the pointer moved
// from one value to another quickly, and the values then stayed shown.)
export function phiHoverEnd() {
  window.setTimeout(() => {
    hovering = Math.max(0, hovering - 1);
    emit();
  }, LEAVE_MS);
}

// The pointer can leave the window, or the tab can be switched, without a
// mouseleave on the value: hide everything then.
function resetHover() {
  active.clear();
  if (hovering === 0) return;
  hovering = 0;
  emit();
}
if (typeof window !== 'undefined') {
  document.addEventListener('mousemove', checkPointer, { passive: true });
  window.addEventListener('blur', resetHover);
  document.addEventListener('visibilitychange', () => { if (document.hidden) resetHover(); });
  document.documentElement.addEventListener('mouseleave', resetHover);
}

// Shows every PHI value for a minute (again from now when already on).
export function revealAllPhi() {
  until = Date.now() + REVEAL_MS;
  if (revealTimer !== null) window.clearTimeout(revealTimer);
  revealTimer = window.setTimeout(hideAllPhi, REVEAL_MS);
  emit();
}

export function hideAllPhi() {
  until = 0;
  if (revealTimer !== null) window.clearTimeout(revealTimer);
  revealTimer = null;
  emit();
}

function subscribe(l: () => void) {
  listeners.add(l);
  return () => listeners.delete(l);
}

// { hover: some PHI value is pointed at, until: shown for everyone until then (0: not) }
export function usePhiReveal(): { hover: boolean; until: number } {
  return useSyncExternalStore(subscribe, () => snapshot);
}
