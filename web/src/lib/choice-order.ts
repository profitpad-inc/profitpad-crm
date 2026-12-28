// The order to save for a dropdown's choices, or null when they already come in
// that order: removing choices keeps the order of the others, and new ones are
// added at the end. before: the saved choices; wanted: the internal values the
// property should have now, in order.
export function changedOrder(before: { api_value: string; display_order: number }[], wanted: string[]): string[] | null {
  const keep = new Set(wanted);
  const saved = [...before].sort((a, b) => a.display_order - b.display_order).map((o) => o.api_value).filter((v) => keep.has(v));
  const had = new Set(saved);
  const now = [...saved, ...wanted.filter((v) => !had.has(v))];
  return now.every((v, i) => v === wanted[i]) ? null : wanted;
}
