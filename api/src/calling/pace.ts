import type { ChildProcess } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { availableParallelism } from 'node:os';

// How much of the server's processor a transcript may use (speech.ts). A
// quarter is always its own (the user, 2026-12-27). More when the rest of the
// server leaves it free, up to three quarters together with everything else.
// "nice" yields to this container's own work, but not to the database or other
// apps on the server, so it is held back here.

const LEAST = 0.25;
const MOST = 0.75;
// Two are 1.4 times as fast as one. On a server a third added nothing but work
// (scripts/stress/RESULTS.md, round 10).
const MAX_THREADS = 2;
// A dashboard takes several cores for well under a second, too short to back
// off for (the user, 2026-12-28). So it follows the middle one of the last 5
// looks: more use, or less, counts once it has lasted 1 to 1.5 seconds.
const LOOK_MS = 500;
const LOOKS = 5;
const WHILE_MS = 30_000; // how far back a new transcript looks to pick its threads

// In cores. `others` is what everything else uses, null when unknown.
export function allowance(cores: number, others: number | null): number {
  const least = cores * LEAST;
  return others === null ? least : Math.min(cores * MOST, Math.max(least, cores * MOST - others));
}

export interface Ticks { total: number; busy: number; own: number }
// The first line of /proc/stat, which is the whole server's in a container too
export function readTicks(stat: string): { total: number; busy: number } | null {
  const n = stat.match(/^cpu\s+([\d ]+)/)?.[1]?.trim().split(/\s+/).map(Number).slice(0, 8);
  if (!n || n.length < 5) return null;
  const total = n.reduce((a, b) => a + b, 0);
  return { total, busy: total - n[3]! - n[4]! }; // not idle, nor waiting for the disk
}
// Cores used by everything but us between two looks
export const othersUsed = (a: Ticks, b: Ticks, cores: number): number | null =>
  (b.total <= a.total ? null : Math.max(0, ((b.busy - a.busy - Math.max(0, b.own - a.own)) / (b.total - a.total)) * cores));

const own = new Set<number>();
let changed = false; // one of ours began or ended, so this look cannot tell ours from the rest
let last: Ticks | null = null;
let seen: { at: number; others: number }[] = [];

// A program of ours, so what it uses is not taken for somebody else's
export function mine(p: ChildProcess): void {
  const { pid } = p;
  if (!pid) return;
  own.add(pid);
  changed = true;
  p.once('exit', () => { own.delete(pid); changed = true; });
}

async function look(): Promise<void> {
  const t = readTicks(await readFile('/proc/stat', 'utf8').catch(() => ''));
  if (!t) return;
  let ours = 0;
  for (const pid of own) {
    const s = await readFile(`/proc/${pid}/stat`, 'utf8').catch(() => '');
    // after the name, which can hold spaces: user time and system time
    const f = s.slice(s.lastIndexOf(')') + 2).split(' ');
    ours += (Number(f[11]) || 0) + (Number(f[12]) || 0);
  }
  const now = { ...t, own: ours };
  const others = last && !changed ? othersUsed(last, now, availableParallelism()) : null;
  changed = false;
  last = now;
  const at = Date.now();
  if (others !== null) seen.push({ at, others });
  seen = seen.filter((x) => at - x.at <= WHILE_MS);
}

export function watchCpu(): () => void {
  let looking = false;
  const every = setInterval(() => {
    if (looking) return;
    looking = true;
    void look().finally(() => { looking = false; });
  }, LOOK_MS);
  every.unref();
  return () => clearInterval(every);
}

// What everything else uses, without short peaks and dips. Null until there are enough looks.
export function steady(looks: number[]): number | null {
  const l = looks.slice(-LOOKS).sort((a, b) => a - b);
  return l.length < LOOKS ? null : l[LOOKS >> 1]!;
}
// What a transcript may use now
export const allowedNow = (): number => allowance(availableParallelism(), steady(seen.map((x) => x.others)));

// A transcript keeps the threads it starts with, so they come from the last
// half minute, not from the moment it starts. Two threads held to one core are
// slower than one.
export const threadsFor = (cores: number): number => Math.min(MAX_THREADS, Math.max(1, Math.round(cores)));
export const threadsNow = (): number =>
  threadsFor(allowance(availableParallelism(), seen.length < LOOKS ? null : seen.reduce((n, x) => n + x.others, 0) / seen.length));
