import { WEEKDAYS, type Trigger } from './model.js';

// When a schedule trigger fires next. Times are wall-clock times in the
// trigger's timezone (UTC when none), so 09:00 stays 09:00 across daylight
// saving changes.

type Schedule = Extract<Trigger, { type: 'schedule' }>;

function partsIn(tz: string, d: Date) {
  const f = new Intl.DateTimeFormat('en-US', { timeZone: tz, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit', hourCycle: 'h23', weekday: 'short' });
  const p = Object.fromEntries(f.formatToParts(d).map((x) => [x.type, x.value]));
  return { y: Number(p.year), m: Number(p.month), d: Number(p.day), h: Number(p.hour), mi: Number(p.minute), s: Number(p.second), wd: String(p.weekday).toLowerCase().slice(0, 3) };
}

// The UTC instant of a wall-clock time in tz.
export function zonedToUtc(tz: string, y: number, m: number, d: number, h: number, mi: number): Date {
  let guess = Date.UTC(y, m - 1, d, h, mi);
  for (let i = 0; i < 3; i++) {
    const p = partsIn(tz, new Date(guess));
    const shown = Date.UTC(p.y, p.m - 1, p.d, p.h, p.mi);
    const want = Date.UTC(y, m - 1, d, h, mi);
    if (shown === want) break;
    guess += want - shown;
  }
  return new Date(guess);
}

export function nextRun(t: Schedule, after: Date): Date {
  if (t.every_minutes) {
    const step = t.every_minutes * 60_000;
    return new Date(Math.floor(after.getTime() / step) * step + step);
  }
  const tz = t.timezone ?? 'UTC';
  const [hh, mm] = (t.at ?? '00:00').split(':').map(Number);
  const today = partsIn(tz, after);
  for (let add = 0; add < 9; add++) {
    const base = new Date(Date.UTC(today.y, today.m - 1, today.d + add));
    const at = zonedToUtc(tz, base.getUTCFullYear(), base.getUTCMonth() + 1, base.getUTCDate(), hh, mm);
    if (at.getTime() <= after.getTime()) continue;
    const wd = partsIn(tz, at).wd as (typeof WEEKDAYS)[number];
    if (t.days && !t.days.includes(wd)) continue;
    return at;
  }
  return new Date(after.getTime() + 86_400_000);
}
