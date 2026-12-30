import { ApiError } from './errors.js';
import type { Queries, QueryResult } from './views.js';

// How long view queries take, said to whoever builds a view. An AI cannot feel
// that a query is slow: without this a 3 second one looks like a 30 ms one.

// Over this a query is worth making faster: people wait it out each time they
// open the view.
export const SLOW_MS = 500;
const ADVICE = 'view_guide topic sql, "Fast queries", says how to make it faster (never by dropping an order by before a limit: that shows the wrong records)';

export const seconds = (ms: number): string => `${(ms / 1000).toFixed(ms < 9950 ? 1 : 0)} s`;

// What in this SQL is known to take long, said by name: the general advice was
// read and still missed.
export function slowCauses(sql: string): string {
  const causes: string[] = [];
  if (/\b(?:array|string|json|jsonb)_agg\s*\((?:[^()]|\((?:[^()]|\([^()]*\))*\))*\border\s+by\b/i.test(sql) || /\bdistinct\s+on\b/i.test(sql)) {
    causes.push('An order by inside an aggregate (array_agg(x order by ...)) and distinct on sort every record. When there are thousands, take only max(date) with the id for all of them, sort and limit, and then look up the type, subject or name for just the rows you show');
  }
  if (/\bover\s*\(\s*\)/i.test(sql)) causes.push('count(*) over () counts every record before the first row shows. Make the total a query of its own');
  if (/\bcoalesce\s*\([^()]*\)\s*(?:=|<>|!=|(?:not\s+)?in\s*\()/i.test(sql)) causes.push("A filter with coalesce() around the column hides from Postgres how many records it keeps, and it then looks up associations one by one. Write (status is null or status = 'completed') instead of coalesce(status, 'completed') = 'completed'");
  if (/\brow_number\s*\(\s*\)\s*over\s*\(\s*order\s+by\b/i.test(sql)) causes.push('row_number() over (order by ...) before the limit sorts and numbers every record. Use order by with the limit, and repeat the order by at the end');
  return causes.length ? ` Likely cause here: ${causes.join('. ')}.` : '';
}

export function slowWarning(ms: number, sql = ''): string | null {
  if (ms <= SLOW_MS) return null;
  return `Slow: ${seconds(ms)}, and people wait that long each time the view opens. Aim for under ${SLOW_MS / 1000} s. Run it once more (the first run can be slower); if it stays slow, change the query before going on: ${ADVICE}.${slowCauses(sql)}`;
}

// ---- the last time each query took ------------------------------------------------

// By its SQL, so what was tried before saving counts for the saved query. In
// memory only: empty again after the CRM restarts.
const MAX_KEPT = 3000;
const lastRuns = new Map<string, number>();

export function noteRun(sql: string, ms: number): void {
  lastRuns.delete(sql);
  lastRuns.set(sql, ms);
  if (lastRuns.size > MAX_KEPT) lastRuns.delete(lastRuns.keys().next().value!);
}

// What to say about a view's queries when it is saved or published.
export function speedNotes(queries: Queries): string[] {
  const names = Object.keys(queries);
  const slow = names.filter((n) => (lastRuns.get(queries[n].sql) ?? 0) > SLOW_MS)
    .sort((a, b) => lastRuns.get(queries[b].sql)! - lastRuns.get(queries[a].sql)!);
  const never = names.filter((n) => !lastRuns.has(queries[n].sql));
  return [
    ...(slow.length ? [`Slow queries: ${slow.map((n) => `${n} (${seconds(lastRuns.get(queries[n].sql)!)})`).join(', ')}. Aim for under ${SLOW_MS / 1000} s; ${ADVICE}.${slowCauses(slow.map((n) => queries[n].sql).join(';\n'))}`] : []),
    ...(never.length ? [`Not run since the CRM last started, so nobody knows how fast they are: ${never.join(', ')}. Run them with run_view_query or render_view, with the longest period and the busiest person.`] : [])
  ];
}

export const isSpeedNote = (note: string): boolean => /^(?:Slow queries:|Not run since) /.test(note);

// ---- answers of the MCP's query tools ---------------------------------------------

// The time and the warning come first, before rows that may be long.
export function queryAnswer(r: QueryResult, sql = '', limit = 10) {
  const { ms, from_cache, columns, rows, truncated } = r;
  const warning = ms === undefined || from_cache ? null : slowWarning(ms, sql);
  return {
    ...(ms === undefined ? {} : { ms }),
    ...(from_cache ? { from_cache: 'an earlier result was reused (cache_minutes); ms is how long that run took' } : {}),
    ...(warning ? { warning } : {}),
    // the rows name them already
    ...(rows.length ? {} : { columns }),
    rows: rows.slice(0, limit),
    truncated: truncated || rows.length > limit,
    ...(rows.length > limit ? { row_count: truncated ? `more than ${rows.length}` : rows.length } : {})
  };
}

// A query that ran out of time, with what to do about it.
export function withSpeedAdvice(err: unknown, sql = ''): unknown {
  if (!(err instanceof ApiError) || err.code !== 'timeout') return err;
  return new ApiError(err.status, `${err.message}. Do not try it again as it is; ${ADVICE}.${slowCauses(sql)}`, err.code, err.details);
}

// The queries a page ran, slowest first, for render_view's report.
// holds: the page waits for it before it shows (useQuery without hold: false).
export interface RanQuery { query: string; ms: number; rows: number; runs: number; truncated?: true; from_cache?: true; holds?: true }
export function addRun(list: RanQuery[], query: string, r: QueryResult, holds = false): void {
  const ms = r.ms ?? 0;
  const seen = list.find((q) => q.query === query);
  if (!seen) list.push({ query, ms, rows: r.rows.length, runs: 1, ...(r.truncated ? { truncated: true as const } : {}), ...(r.from_cache ? { from_cache: true as const } : {}), ...(holds ? { holds: true as const } : {}) });
  else {
    seen.runs++;
    if (holds) seen.holds = true;
    if (r.truncated) seen.truncated = true;
    if (ms > seen.ms) Object.assign(seen, { ms, rows: r.rows.length });
  }
}
// How long the page stays behind its spinner: until the slowest query it waits
// for has answered. Ask right after the page opened, before any click.
export const OPEN_MS = 200;
export function opensAfter(list: RanQuery[]): { ms: number; query: string; advice?: string } | null {
  const first = list.filter((q) => q.holds && !q.from_cache).sort((a, b) => b.ms - a.ms)[0];
  if (!first) return null;
  return {
    ms: first.ms, query: first.query,
    ...(first.ms > OPEN_MS ? { advice: `The page stays blank until "${first.query}" has answered. Aim for under ${OPEN_MS / 1000} s: show the rows first and let counts and totals follow in a query of their own with { hold: false }, or open on a shorter period (view_guide overview, "Opening fast")` } : {})
  };
}
export function ranQueries(list: RanQuery[]): { queries: RanQuery[]; slow_queries?: string } {
  const queries = [...list].sort((a, b) => b.ms - a.ms);
  // a result given again was slow for someone else, earlier: no news
  const slow = queries.filter((q) => q.ms > SLOW_MS && !q.from_cache);
  return {
    queries,
    ...(slow.length ? { slow_queries: `${slow.map((q) => `${q.query} took ${seconds(q.ms)}`).join(', ')}. Aim for under ${SLOW_MS / 1000} s: ${ADVICE}. Fix this before handing the view over.` } : {})
  };
}
