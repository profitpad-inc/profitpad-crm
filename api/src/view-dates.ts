// A datetime column compared with a date ("sent_at >= :since::date") reads the
// whole table: Postgres does not trust that comparison (timestamptz_ge_date is
// not leakproof) to run before the row-level security of the view_data views,
// so it neither uses the index nor knows how many records it keeps. Between two
// datetimes it does both. One month of 500,000 emails: 19 ms instead of 131,
// of a million contacts 15 instead of 170. A date turned into a datetime is
// its midnight in the session's time zone, which is what the comparison itself
// makes of it, so the answer is the same.

const DAYS = String.raw`(?:\s*[-+]\s*(?:\d+|interval\s*'[^']*'))?`;
const DATE = String.raw`(?::(\w+)(::\s*(?:date|timestamp)\b(?!\s*tz)(?!\s+with))?|current_date\b)${DAYS}`;
const COMPARED = new RegExp(String.raw`\b(\w+)(\s*(?:>=|<=|<|>)\s*)(\(\s*${DATE}\s*\)|${DATE})(?=\s*(?:$|[),]|(?:and|or|then|when|else|end|group|order|limit|union|having|window|offset|as)\b))`, 'gi');

// datetimes: the names of columns that hold a datetime, in any object.
export function compareAsDatetimes(sql: string, params: Record<string, string>, datetimes: ReadonlySet<string>): string {
  const quoted: [number, number][] = [];
  for (const m of sql.matchAll(/'(?:[^']|'')*'|"[^"]*"/g)) quoted.push([m.index, m.index + m[0].length]);
  return sql.replace(COMPARED, (all, column: string, op: string, value: string, p1?: string, cast1?: string, p2?: string, cast2?: string, at?: number) => {
    const param = p1 ?? p2;
    // a param without a cast is what it was declared as
    if (param !== undefined && !(cast1 ?? cast2) && params[param] !== 'date') return all;
    if (!datetimes.has(column.toLowerCase()) || quoted.some(([from, to]) => at! >= from && at! < to)) return all;
    return `${column}${op}(${value})::timestamptz`;
  });
}
