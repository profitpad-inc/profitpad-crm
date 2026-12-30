import type { Principal } from './auth.js';
import { renderView, type Box, type CheckSize } from './render.js';
import { OPEN_MS, opensAfter, ranQueries, type RanQuery } from './view-speed.js';

// A view looked at after every save, in one short answer: how fast it opens,
// what failed, and what does not fit at each screen size. An AI that has to ask
// for each size on its own makes four calls or more, and reads every element
// of the page each time (scripts/stress/VIEW_SPEED_AUDIT.md).

const SIZES: CheckSize[] = [
  { name: 'tablet', width: 768, height: 1024 },
  { name: 'phone', width: 390, height: 844, screenshot: true },
  { name: 'small phone', width: 360, height: 800 }
];
const MAX_PROBLEMS = 12;
const PHONE_CARDS = /(^|\s)v-(cards-outer|card-title|card-label|card-value)(\s|$)/;

export interface Problem { issue: string; where: string; text?: string; x: number; y: number; w: number; h: number; more?: number }

// The boxes that look wrong, one line for each kind of element: a column whose
// text is cut in 40 rows is one problem, not 40.
export function problems(boxes: Box[]): Problem[] {
  const by = new Map<string, Problem>();
  for (const b of boxes) {
    // a wide table scrolls sideways by itself, as the CRM's own do
    // and the kit's phone cards shorten a long name with dots, on purpose
    const issues = (b.issues ?? []).filter((i) => (!b.in_wide_table || i === 'text_cut') && (i === 'off_right' || !PHONE_CARDS.test(b.class ?? '')));
    if (!issues.length) continue;
    const issue = issues.join(', ');
    const where = b.class ? `${b.tag}.${b.class.split(' ')[0]}` : b.tag;
    const seen = by.get(`${issue} ${where}`);
    if (seen) seen.more = (seen.more ?? 0) + 1;
    else by.set(`${issue} ${where}`, { issue, where, ...(b.text ? { text: b.text } : {}), x: b.x, y: b.y, w: b.w, h: b.h });
  }
  return [...by.values()].slice(0, MAX_PROBLEMS);
}

const times = (queries: RanQuery[]) => Object.fromEntries(queries.map((q) => [q.query, `${q.ms} ms, ${q.rows} rows${q.holds ? '' : ', the page does not wait for it'}`]));

// The first run after a change reads cold data, and is no measure of what people
// wait for: a page with a slow one is opened once more, and the faster time counts.
export function better(first: RanQuery[], again: RanQuery[]): RanQuery[] {
  return first.map((q) => {
    const a = again.find((x) => x.query === q.query);
    return a && !a.from_cache && a.ms < q.ms ? { ...q, ms: a.ms } : q;
  });
}
async function timed(p: Principal, slug: string, params: Record<string, string> | undefined, first: RanQuery[]): Promise<RanQuery[]> {
  if (!first.some((q) => q.ms > OPEN_MS && !q.from_cache)) return first;
  return better(first, (await renderView(p, slug, { params, screenshot: false })).report.queries);
}

function speed(queries: RanQuery[]) {
  const { slow_queries } = ranQueries(queries);
  return { opens_after: opensAfter(queries) ?? 'no query', queries: times(queries), ...(slow_queries ? { slow_queries } : {}) };
}

export interface ViewCheck { images: string[]; report: Record<string, unknown> }

// also: other address params to open it with (the longest period, everyone).
// Those are drawn at desktop size without a picture, one after the other so
// their queries do not slow each other down.
export async function checkView(p: Principal, slug: string, also: Record<string, string>[] = [], params?: Record<string, string>): Promise<ViewCheck> {
  const { image, sizes, report } = await renderView(p, slug, { params, sizes: SIZES });
  const opened = speed(await timed(p, slug, params, report.queries));
  const fits = (boxes: Box[]) => {
    const found = problems(boxes);
    return found.length ? found : boxes.some((b) => b.in_wide_table) ? 'ok, the table scrolls sideways' : 'ok';
  };
  const others: Record<string, unknown>[] = [];
  for (const other of also) {
    try {
      const r = (await renderView(p, slug, { params: other, screenshot: false })).report;
      const found = problems(r.boxes);
      others.push({
        params: other, ...speed(await timed(p, slug, other, r.queries)),
        ...(r.failed_queries.length ? { failed_queries: r.failed_queries } : {}), ...(r.console.length ? { console: r.console } : {}), ...(found.length ? { problems: found } : {})
      });
    } catch (err) {
      others.push({ params: other, error: (err as Error).message });
    }
  }
  return {
    images: [image, ...sizes.map((s) => s.image)].filter((i): i is string => i !== null),
    report: {
      ...opened,
      failed_queries: report.failed_queries,
      console: report.console,
      ...(report.warning ? { warning: report.warning } : {}),
      layout: { 'desktop 1280x800': fits(report.boxes), ...Object.fromEntries(sizes.map((s) => [`${s.name} ${s.width}x${s.height}`, fits(s.boxes)])) },
      ...(others.length ? { also: others } : {})
    }
  };
}
