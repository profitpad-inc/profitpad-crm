// Row picking with shift-click, as in the CRM's object tables: a plain click
// ticks or unticks one row, a shift-click does the same to every row between it
// and the last row clicked. `keys` are the rows in view, in order.
export function pickRange<K>(prev: Iterable<K>, keys: K[], row: number, last: number | null, shift: boolean, on: boolean): Set<K> {
  const useLast = shift && last !== null && last < keys.length;
  const from = useLast ? Math.min(last, row) : row;
  const to = useLast ? Math.max(last, row) : row;
  const next = new Set(prev);
  for (const k of keys.slice(from, to + 1)) {
    if (on) next.add(k);
    else next.delete(k);
  }
  return next;
}
