// How the CRM shows dates and datetimes ("Oct 30, 2026" and "Oct 30, 2026,
// 2:13 PM" in the viewer's locale). Shared by record values (display.tsx) and
// the date picker's box when it is not being edited (DatePicker.tsx), which
// also runs in the custom view frame, so this file imports nothing.
// Every page should show dates through these helpers, never raw ISO text or
// toLocaleString() defaults:
//   friendlyDate(v)          "Dec 2, 2026" (a stored date, or the date of a datetime)
//   friendlyDate(v, true)    "Dec 2, 2026, 1:29 AM"
//   friendlyDateTime(v)      the same, and it also takes a Date or a timestamp
//   friendlyMonth(v)         "Jul 2026" (chart ticks, month groups; takes "2026-07" too)
//   relativeTime(v)          "just now", "5 minutes ago", "in 3 days", "Dec 2, 2026" past a week
//   formatNumber(n)          "1,234.5" (up to 2 decimals unless given)
//   formatCompactNumber(n)   "1.5K", "38K", "1.23M" (chart axes)
export const dateFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', timeZone: 'UTC' });
export const dateTimeFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
// a month as a date in UTC (from "2026-07" or "2026-07-01"), so it never shifts a month
export const monthFmt = new Intl.DateTimeFormat(undefined, { year: 'numeric', month: 'short', timeZone: 'UTC' });

// "2026-10-30" (a date, read as UTC so it never shifts a day) or
// "2026-10-30T14:13" (local time) as shown; anything unreadable as it is.
export function friendlyDate(value: string, withTime = false): string {
  if (!value) return '';
  const d = withTime ? new Date(value) : new Date(`${value.slice(0, 10)}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? value : (withTime ? dateTimeFmt : dateFmt).format(d);
}

// A datetime ("2026-12-02T06:29:00Z", a Date or a timestamp) in local time;
// empty for nothing, the text itself when it is not a date.
export function friendlyDateTime(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  const d = value instanceof Date ? value : new Date(value);
  return Number.isNaN(d.getTime()) ? String(value) : dateTimeFmt.format(d);
}

// "2026-07" or "2026-07-15" as "Jul 2026"; a datetime gives its local month.
export function friendlyMonth(value: string | number | Date | null | undefined): string {
  if (value === null || value === undefined || value === '') return '';
  if (typeof value === 'string') {
    const m = /^(\d{4})-(\d{2})(?:-\d{2})?$/.exec(value.trim());
    if (m) return monthFmt.format(new Date(Date.UTC(+m[1], +m[2] - 1, 1)));
  }
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  return monthFmt.format(new Date(Date.UTC(d.getFullYear(), d.getMonth(), 1)));
}

const relFmt = typeof Intl.RelativeTimeFormat === 'function' ? new Intl.RelativeTimeFormat(undefined, { numeric: 'auto' }) : null;

// How long ago (or how far ahead) a datetime is, for activity and "updated"
// lines. Past a week either way it is the date itself.
export function relativeTime(value: string | number | Date | null | undefined, now: Date = new Date()): string {
  if (value === null || value === undefined || value === '') return '';
  const d = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(d.getTime())) return String(value);
  const secs = Math.round((d.getTime() - now.getTime()) / 1000);
  const abs = Math.abs(secs);
  if (abs < 45) return 'just now';
  if (!relFmt || abs >= 7 * 86400) return dateFmt.format(new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate())));
  if (abs < 3600) return relFmt.format(Math.round(secs / 60), 'minute');
  if (abs < 86400) return relFmt.format(Math.round(secs / 3600), 'hour');
  return relFmt.format(Math.round(secs / 86400), 'day');
}

// n.toLocaleString(undefined, options), with the formatter kept: making one for
// each value was most of the time a board or table of amounts took to draw.
// An unknown currency code throws, as toLocaleString does.
const numberFormats = new Map<string, Intl.NumberFormat>();
export function localeNumber(n: number, options: Intl.NumberFormatOptions): string {
  const key = JSON.stringify(options);
  let f = numberFormats.get(key);
  if (!f) numberFormats.set(key, f = new Intl.NumberFormat(undefined, options));
  return f.format(n);
}

// A number with the viewer's grouping: up to 2 decimals, or exactly `decimals`.
export function formatNumber(value: unknown, decimals?: number): string {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  if (!Number.isFinite(n)) return '';
  return localeNumber(n, decimals === undefined ? { maximumFractionDigits: 2 } : { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
}

const compactFmt = new Intl.NumberFormat(undefined, { notation: 'compact', maximumSignificantDigits: 3 });

// A short number for a chart axis: 1500 as "1.5K", 38000 as "38K". Three
// significant digits, so neighbouring ticks (1.5K, 2K, 2.5K) never read the same.
export function formatCompactNumber(value: unknown): string {
  if (value === null || value === undefined || value === '') return '';
  const n = Number(value);
  return Number.isFinite(n) ? compactFmt.format(n) : '';
}
