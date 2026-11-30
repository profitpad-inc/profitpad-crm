import { useSyncExternalStore } from 'react';

// Shared state for health information values (property option phi,
// lib/display.tsx PhiValue). On a computer every PHI value on the page shows
// while the pointer is anywhere over a PHI property (its whole row on a
// record page, its cell in a table, or the value itself), and the Show PHI
// button (components/PhiRevealButton.tsx) shows them all for a minute.
//
// Hovering is worked out from where the pointer is, not from enter and leave
// events: on every pointer move (and scroll) the element under the pointer is
// checked for a [data-phi-hover] ancestor. Enter and leave events depended on
// which way the pointer came in and could be missed when an element was
// redrawn, so values either did not show or stayed shown.

export const REVEAL_MS = 60_000;
// a short grace period when the pointer leaves, so moving between two PHI rows
// (or a value that changes width as it shows) does not flicker
const LEAVE_MS = 200;

// Spread on anything that counts as pointing at health information.
export const PHI_HOVER = { 'data-phi-hover': '' } as const;

let hover = false;
let until = 0;
let revealTimer: number | null = null;
let leaveTimer: number | null = null;
const listeners = new Set<() => void>();
let snapshot = { hover: false, until: 0 };

function emit() {
  snapshot = { hover, until };
  for (const l of listeners) l();
}

function setHover(on: boolean) {
  if (on) {
    if (leaveTimer !== null) {
      window.clearTimeout(leaveTimer);
      leaveTimer = null;
    }
    if (!hover) {
      hover = true;
      emit();
    }
    return;
  }
  if (!hover || leaveTimer !== null) return;
  leaveTimer = window.setTimeout(() => {
    leaveTimer = null;
    hover = false;
    emit();
  }, LEAVE_MS);
}

const overPhi = (el: Element | null) => !!el?.closest('[data-phi-hover]');

let lastX = -1;
let lastY = -1;
let queued = false;

function check() {
  queued = false;
  if (lastX < 0) return;
  setHover(overPhi(document.elementFromPoint(lastX, lastY)));
}

function queueCheck() {
  if (queued) return;
  queued = true;
  requestAnimationFrame(check);
}

function onMove(e: MouseEvent) {
  lastX = e.clientX;
  lastY = e.clientY;
  queueCheck();
}

// The pointer left the window, or the tab was switched: hide at once.
function reset() {
  lastX = lastY = -1;
  if (leaveTimer !== null) window.clearTimeout(leaveTimer);
  leaveTimer = null;
  if (!hover) return;
  hover = false;
  emit();
}

if (typeof window !== 'undefined') {
  document.addEventListener('mousemove', onMove, { passive: true });
  // the page moves under a still pointer
  document.addEventListener('scroll', queueCheck, { passive: true, capture: true });
  document.documentElement.addEventListener('mouseleave', reset);
  window.addEventListener('blur', reset);
  document.addEventListener('visibilitychange', () => { if (document.hidden) reset(); });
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

// { hover: the pointer is over a PHI property, until: all shown until then (0: not) }
export function usePhiReveal(): { hover: boolean; until: number } {
  return useSyncExternalStore(subscribe, () => snapshot);
}
