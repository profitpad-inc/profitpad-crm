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
let leaveTimer: number | null = null;
const listeners = new Set<() => void>();
let snapshot = { hover: false, until: 0 };

function emit() {
  snapshot = { hover: hovering > 0, until };
  for (const l of listeners) l();
}

export function phiHoverStart() {
  if (leaveTimer !== null) {
    window.clearTimeout(leaveTimer);
    leaveTimer = null;
  }
  hovering += 1;
  emit();
}

export function phiHoverEnd() {
  if (leaveTimer !== null) window.clearTimeout(leaveTimer);
  leaveTimer = window.setTimeout(() => {
    leaveTimer = null;
    hovering = Math.max(0, hovering - 1);
    emit();
  }, LEAVE_MS);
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
