import { Children, createContext, isValidElement, useContext, useMemo, type ComponentType, type ReactNode } from 'react';
import * as Recharts from 'recharts';
import { formatCompactNumber, friendlyDate, friendlyMonth } from '../lib/date-format';

// The recharts module views get from require('recharts') (view-runtime/main.tsx):
// recharts itself, with a few pieces wrapped so every view's charts read the
// same way without the view having to ask:
// - XAxis and YAxis: with no tickFormatter of their own, months read "Jul 2026",
//   dates "Jul 6, 2026" and numbers on a number axis "1.5K"; x ticks thin out
//   (preserveStartEnd, 16px apart at least) instead of running together; a
//   tick that would repeat the label just before it (a formatter rounding 1500
//   and 2000 both to "2K") is left blank.
// - Line and Area: always straight segments. A smoothed curve through sparse
//   points draws values where there were none.
// - LineChart and AreaChart: when the x axis is dates at a steady step (days,
//   weeks or months, "2026-07-06" or "2026-07"), the missing steps are added
//   with empty values, so the line breaks there instead of joining the points
//   on either side; lone points then get a dot so they still show.
// A view that sets these props itself keeps its own, except the curve type.

/* eslint-disable @typescript-eslint/no-explicit-any */
type AnyProps = Record<string, any>;
const R = Recharts as unknown as Record<string, ComponentType<AnyProps>>;

// ---- dates on the x axis --------------------------------------------------------

const MONTH = /^(\d{4})-(\d{2})$/;
// a date, or a datetime at midnight (how a weekly or daily bucket often comes back from SQL)
const DAY = /^(\d{4})-(\d{2})-(\d{2})(T00:00:00(?:\.0+)?(?:Z|[+-]\d{2}:?\d{2})?)?$/;
const MAX_ROWS = 1000;
const MAX_FILLED = 400;

const dayNumber = (s: string) => {
  const m = DAY.exec(s)!;
  return Math.round(Date.UTC(+m[1], +m[2] - 1, +m[3]) / 86400000);
};
const dayText = (n: number, suffix = '') => new Date(n * 86400000).toISOString().slice(0, 10) + suffix;
const monthNumber = (y: number, m: number) => y * 12 + (m - 1);
const monthText = (n: number, withDay: boolean) => `${Math.floor(n / 12)}-${String((n % 12) + 1).padStart(2, '0')}${withDay ? '-01' : ''}`;

// Rows with the missing steps of a date axis added (their other values null),
// or the rows as they were when the axis is not steady dates. Exported to
// views as fillDateGaps.
export function fillDateGaps<Row extends AnyProps>(rows: Row[], key: string): Row[] {
  if (!Array.isArray(rows) || rows.length < 2 || rows.length > MAX_ROWS || !key) return rows;
  const xs = rows.map((r) => r?.[key]);
  if (!xs.every((x) => typeof x === 'string')) return rows;
  const vals = xs as string[];
  // the keys whose values are numbers somewhere: those get null in an added row
  const valueKeys = new Set<string>();
  for (const r of rows) for (const [k, v] of Object.entries(r)) if (k !== key && typeof v === 'number') valueKeys.add(k);
  const blank = (x: string) => {
    const row: AnyProps = { [key]: x };
    for (const k of valueKeys) row[k] = null;
    return row as Row;
  };
  let seq: number[];
  let text: (n: number) => string;
  // months: "2026-07", or the first of each month when there are a few of them
  if (vals.every((x) => MONTH.test(x)) || (rows.length > 2 && vals.every((x) => DAY.test(x) && x.endsWith('-01')))) {
    const withDay = DAY.test(vals[0]);
    seq = vals.map((x) => monthNumber(+x.slice(0, 4), +x.slice(5, 7)));
    text = (n) => monthText(n, withDay);
    return fill(rows, seq, 1, text, blank);
  }
  if (!vals.every((x) => DAY.test(x))) return rows;
  seq = vals.map(dayNumber);
  const gaps = seq.slice(1).map((n, i) => n - seq[i]);
  if (gaps.some((g) => g <= 0)) return rows;
  // weeks when every gap is whole weeks (all the same weekday, as weekly
  // buckets are), else days, but only when two neighbours are a day apart:
  // dates a month apart are not days with gaps
  const step = gaps.every((g) => g % 7 === 0) ? 7 : 1;
  if (step === 1 && !gaps.includes(1)) return rows;
  // added rows are written like the first one ("2026-07-13" or "2026-07-13T00:00:00.000Z")
  const suffix = vals[0].slice(10);
  text = (n) => dayText(n, suffix);
  return fill(rows, seq, step, text, blank);
}

function fill<Row>(rows: Row[], seq: number[], step: number, text: (n: number) => string, blank: (x: string) => Row): Row[] {
  if (seq.some((n, i) => i > 0 && (n <= seq[i - 1] || (n - seq[i - 1]) % step !== 0))) return rows;
  const total = (seq[seq.length - 1] - seq[0]) / step + 1;
  if (total === rows.length || total > rows.length + MAX_FILLED) return rows;
  const out: Row[] = [];
  let j = 0;
  for (let n = seq[0]; n <= seq[seq.length - 1]; n += step) {
    if (seq[j] === n) out.push(rows[j++]);
    else out.push(blank(text(n)));
  }
  return out;
}

// the chart filled gaps, so lone points need dots
const GapsFilled = createContext(false);

function xAxisKey(children: ReactNode): string | null {
  let key: string | null = null;
  Children.forEach(children, (c) => {
    if (key || !isValidElement(c)) return;
    if (c.type === XAxis || c.type === Recharts.XAxis) {
      const k = (c.props as AnyProps).dataKey;
      if (typeof k === 'string') key = k;
    }
  });
  return key;
}

function withGaps(Chart: ComponentType<AnyProps>, name: string) {
  function Wrapped(props: AnyProps) {
    const key = xAxisKey(props.children);
    const data = useMemo(() => (key && Array.isArray(props.data) ? fillDateGaps(props.data, key) : props.data), [props.data, key]);
    return (
      <GapsFilled.Provider value={data !== props.data}>
        <Chart {...props} data={data} />
      </GapsFilled.Provider>
    );
  }
  Wrapped.displayName = name;
  return Wrapped;
}

export const LineChart = withGaps(R.LineChart, 'LineChart');
export const AreaChart = withGaps(R.AreaChart, 'AreaChart');

// ---- straight lines ---------------------------------------------------------------

const STRAIGHT: Record<string, string> = { stepBefore: 'stepBefore', stepAfter: 'stepAfter', step: 'step', linear: 'linear' };
const straight = (type: unknown) => (typeof type === 'string' && STRAIGHT[type]) || 'linear';

export function Line(props: AnyProps) {
  const gaps = useContext(GapsFilled);
  const dot = gaps && (props.dot === false || props.dot === undefined) ? { r: 3 } : props.dot;
  return <R.Line {...props} type={straight(props.type)} {...(dot !== undefined ? { dot } : {})} />;
}
Line.displayName = 'Line';

export function Area(props: AnyProps) {
  const gaps = useContext(GapsFilled);
  const dot = gaps && (props.dot === false || props.dot === undefined) ? { r: 3 } : props.dot;
  return <R.Area {...props} type={straight(props.type)} {...(dot !== undefined ? { dot } : {})} />;
}
Area.displayName = 'Area';

// ---- axis ticks -------------------------------------------------------------------

// A tick as the CRM writes it: months, dates, and short numbers on a number axis
function autoTick(numberAxis: boolean) {
  return (v: unknown): string => {
    if (typeof v === 'number') return numberAxis ? formatCompactNumber(v) : String(v);
    if (typeof v === 'string') {
      if (MONTH.test(v)) return friendlyMonth(v);
      if (DAY.test(v)) return friendlyDate(v.slice(0, 10));
    }
    return v === null || v === undefined ? '' : String(v);
  };
}

// Blank a tick whose label repeats the one just before it. recharts asks for
// the ticks in order, from index 0, on every draw.
function noRepeats(format: (v: any, i: number) => unknown) {
  let last: { i: number; label: string } | null = null;
  return (v: any, i: number): string => {
    const label = String(format(v, i) ?? '');
    if (i === 0) last = null;
    const repeat = last !== null && last.i === i - 1 && last.label === label && label !== '';
    last = { i, label };
    return repeat ? '' : label;
  };
}

function useTickFormatter(props: AnyProps, numberAxis: boolean) {
  const own = props.tickFormatter as ((v: any, i: number) => unknown) | undefined;
  return useMemo(() => noRepeats(own ?? autoTick(numberAxis)), [own, numberAxis]);
}

export function XAxis(props: AnyProps) {
  const tickFormatter = useTickFormatter(props, props.type === 'number');
  return <R.XAxis interval="preserveStartEnd" minTickGap={16} {...props} tickFormatter={tickFormatter} />;
}
XAxis.displayName = 'XAxis';

export function YAxis(props: AnyProps) {
  // a y axis is a number axis unless it says otherwise
  const tickFormatter = useTickFormatter(props, (props.type ?? 'number') === 'number');
  return <R.YAxis {...props} tickFormatter={tickFormatter} />;
}
YAxis.displayName = 'YAxis';

export const chartsModule: Record<string, unknown> = { ...Recharts, LineChart, AreaChart, Line, Area, XAxis, YAxis };
