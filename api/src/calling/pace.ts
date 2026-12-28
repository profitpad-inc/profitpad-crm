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
const MAX_THREADS = 4; // more add little
const CALM_MS = 10_000; // it goes down at once, and up after this long

// In cores. `others` is the most everything else used lately, null when unknown.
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
  seen = seen.filter((x) => at - x.at <= CALM_MS);
}

export function watchCpu(): () => void {
  let looking = false;
  const every = setInterval(() => {
    if (looking) return;
    looking = true;
    void look().finally(() => { looking = false; });
  }, 1000);
  every.unref();
  return () => clearInterval(every);
}

// What a transcript may use now. A few looks are needed to know it is quiet.
export const allowedNow = (): number => allowance(availableParallelism(), seen.length < 5 ? null : Math.max(...seen.map((x) => x.others)));
export const threadsFor = (cores: number): number => Math.min(MAX_THREADS, Math.max(1, Math.ceil(cores)));
