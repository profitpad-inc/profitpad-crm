import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode, type RefObject } from 'react';
import {
  Empty, ErrorBox, formatDate, formatMoney, formatNumber, Loading, openRecord, Page, updateRecord, useFitHeight, useQuery, type Styled
} from '@pcrm/view';

// KanbanCopy: a copy of the kit's <Kanban> (web/src/view-runtime/kanban.tsx and
// kanban.css) to change where its props are not enough. Keep the two in step:
// a fix in one belongs in the other. Try the props first: they cover columns,
// colors, width, card content, totals and texts. Below it, open deals by stage.
export const frame = 'fill';

const CSS = `
/* <Kanban>: the board scrolls both ways inside its own frame, so each column's
   header is held at the top by position: sticky, with nothing moved by script. */
.kc { overflow: auto; overscroll-behavior: contain; min-height: 0; min-width: 0; transition: opacity 0.12s; }
/* only a slow reload dims it: a quick one after a move should not flicker */
.kc.busy { opacity: 0.6; transition-delay: 0.4s; }
/* as wide as its columns and as tall as the longest one: a header sticks for its column's whole height */
.kc-cols { position: relative; display: flex; align-items: stretch; gap: 10px; width: max-content; min-height: 100%; }
.kc-col { flex: none; width: var(--kc-width, 272px); box-sizing: border-box; background: var(--surface); border-radius: var(--radius-lg); }
.kc-head { position: sticky; top: 0; z-index: 2; padding: 9px 12px 8px; background: var(--surface); border-top: 3px solid var(--kc-tone, var(--primary)); border-bottom: 1px solid var(--border); border-radius: var(--radius-lg) var(--radius-lg) 0 0; }
.kc-name { display: flex; justify-content: space-between; gap: 8px; font-weight: 600; }
.kc-name > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
.kc-col.muted-col .kc-name > span:first-child { color: var(--muted-text); }
.kc-num { font-variant-numeric: tabular-nums; }
.kc-col.over { background: var(--primary-soft); }
.kc-col.over .kc-head { background: linear-gradient(var(--primary-soft), var(--primary-soft)), var(--page-background); }
.kc-cards { display: flex; flex-direction: column; gap: 8px; padding: 8px; }
.kc-card { padding: 10px 12px; background: var(--page-background); border: 1px solid var(--border); border-radius: var(--radius); box-shadow: 0 1px 2px rgba(16, 24, 40, 0.06); overflow-wrap: anywhere; }
.kc-card.clickable { cursor: pointer; }
.kc-card.clickable:hover { border-color: color-mix(in srgb, var(--primary) 45%, var(--border)); }
.kc-card:focus-visible, .kc-card.on { outline: 2px solid var(--primary); outline-offset: -1px; }
/* dims only when saving takes a while, not while the card lands */
.kc-card.saving { opacity: 0.6; cursor: progress; transition: opacity 0.15s 0.5s; }
.kc-card.dragging { opacity: 0.4; }
/* where the dragged card would land */
.kc-slot { flex: none; box-sizing: border-box; border: 2px dashed color-mix(in srgb, var(--primary) 55%, transparent); border-radius: var(--radius); background: color-mix(in srgb, var(--primary) 6%, transparent); }
.kc-more { display: flex; flex-direction: column; align-items: center; gap: 6px; padding: 4px 4px 6px; text-align: center; }
@media (max-width: 720px) {
  .kc-col { width: min(82vw, var(--kc-width, 272px)); }
}
`;

interface BoardColumn {
  key: string;
  label: string;
  // the line over the header (default: the primary color)
  color?: string | null;
  // all the column's cards, when only some are loaded (default: the cards given)
  count?: number;
  // a sum shown under the label, drawn with formatTotal
  total?: number | null;
  // muted text after the total
  note?: ReactNode;
  // a quieter label: finished stages
  muted?: boolean;
  // cards cannot be dropped here ("No stage")
  locked?: boolean;
}

interface BoardProps<Card> extends Styled {
  columns: BoardColumn[];
  cards: Card[];
  columnOf: (card: Card) => string;
  renderCard: (card: Card, state: { saving: boolean; column: BoardColumn }) => ReactNode;
  // saves a card dropped on another column. The card moves at once and goes
  // back, with the error shown, if this rejects. Without it nothing drags.
  onMove?: (card: Card, toKey: string) => Promise<unknown>;
  canMove?: (card: Card) => boolean;
  // the whole card is clickable (Enter and Space too)
  onCardClick?: (card: Card) => void;
  selected?: (card: Card) => boolean;
  // what a card adds to its column's total, so a move updates both at once
  amountOf?: (card: Card) => number | null | undefined;
  formatTotal?: (total: number) => ReactNode;
  loading?: boolean;
  error?: Error | string | null;
  // no columns at all
  empty?: ReactNode;
  // a column without cards
  emptyColumn?: ReactNode;
  // under "Showing 50 of 1,234", in a column whose count is more than its cards
  more?: (column: BoardColumn) => ReactNode;
  columnWidth?: number;
}

interface Move { from: string; to: string; saving: boolean }
interface Spot { x: number; y: number }

// Shows where a card goes: after a move every card slides from where it was to
// where it is now, and a dropped one starts where it was let go. Only while a
// move is under way, so a new search or filter does not send cards flying.
// Positions are the layout's own (offsetLeft, offsetTop), so neither scrolling
// nor a slide still running changes them.
function useCardSlide(cols: RefObject<HTMLDivElement | null>, dropped: RefObject<(Spot & { id: string }) | null>, active: boolean) {
  const last = useRef(new Map<string, Spot>());
  const wasActive = useRef(false);
  useLayoutEffect(() => {
    const now = new Map<string, Spot>();
    const from = dropped.current;
    const slide = (active || wasActive.current) && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const el of cols.current?.querySelectorAll<HTMLElement>('[data-card]') ?? []) {
      const id = el.dataset.card ?? '';
      const to = { x: el.offsetLeft, y: el.offsetTop };
      now.set(id, to);
      const was = last.current.get(id);
      if (!slide || !was || (was.x === to.x && was.y === to.y)) continue;
      const flies = was.x !== to.x;
      const start = flies && from?.id === id ? from : was;
      // a slide still running goes on from where the card is drawn
      const drawn = new DOMMatrixReadOnly(getComputedStyle(el).transform);
      const dx = start.x - to.x + drawn.m41;
      const dy = start.y - to.y + drawn.m42;
      el.getAnimations().forEach((a) => { if (a.id === 'card-slide') a.cancel(); });
      const lift = flies ? { zIndex: 3, position: 'relative' } : {};
      el.animate([{ transform: `translate(${dx}px, ${dy}px)`, ...lift }, { transform: 'none', ...lift }],
        { id: 'card-slide', duration: flies ? 340 : 220, easing: 'cubic-bezier(0.2, 0.8, 0.2, 1)' });
      // then a ring that fades, so the eye finds it
      if (flies) el.animate([{ boxShadow: '0 0 0 2px var(--primary)' }, { boxShadow: '0 0 0 2px var(--primary)', offset: 0.5 }, { boxShadow: '0 0 0 2px transparent' }], { duration: 1200 });
      if (flies && from?.id === id) dropped.current = null;
    }
    last.current = now;
    wasActive.current = active;
  });
}
// how long a saved move shows without the new data that confirms it
const SETTLE_MS = 8000;

function KanbanCopy<Card extends { id: string }>({
  columns, cards, columnOf, renderCard, onMove, canMove, onCardClick, selected, amountOf, formatTotal,
  loading = false, error, empty = 'Nothing to show', emptyColumn = 'None', more, columnWidth, style, className
}: BoardProps<Card>) {
  const ref = useRef<HTMLDivElement>(null);
  const fit = useFitHeight(ref, true);
  const [moves, setMoves] = useState<Record<string, Move>>({});
  const [moveError, setMoveError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
  const cols = useRef<HTMLDivElement>(null);
  // the dragged card: its height, and where in it the pointer took hold
  const grab = useRef({ x: 0, y: 0, height: 0 });
  const dropped = useRef<(Spot & { id: string }) | null>(null);
  useCardSlide(cols, dropped, dragId !== null || Object.keys(moves).length > 0);
  const drop = (id: string, move?: Move) => setMoves((m) => {
    if (!m[id] || (move && m[id] !== move)) return m;
    const next = { ...m };
    delete next[id];
    return next;
  });

  // a saved move is over once the card arrives in a column other than the one it left
  useEffect(() => {
    for (const c of cards) {
      const move = moves[c.id];
      if (move && !move.saving && columnOf(c) !== move.from) drop(c.id, move);
    }
  });

  if (error) return <ErrorBox error={error} />;
  if (!columns.length) return loading ? <Loading /> : <Empty>{empty}</Empty>;

  const at = (c: Card) => {
    const own = columnOf(c);
    const move = moves[c.id];
    return move && move.from === own ? move.to : own;
  };
  const board = columns.map((column) => ({ column, cards: [] as Card[], count: column.count ?? null, total: column.total ?? null }));
  const byKey = new Map(board.map((b) => [b.column.key, b]));
  const arrived: Card[] = [];
  for (const c of cards) {
    const own = byKey.get(columnOf(c));
    const now = byKey.get(at(c));
    if (own === now) { own?.cards.push(c); continue; }
    const worth = Number(amountOf?.(c) ?? 0) || 0;
    if (own?.count != null) own.count -= 1;
    if (own?.total != null) own.total -= worth;
    if (now?.count != null) now.count += 1;
    if (now?.total != null) now.total += worth;
    arrived.push(c);
  }
  // a moved card shows on top of its new column until the data places it
  for (const c of arrived) byKey.get(at(c))?.cards.unshift(c);

  async function move(to: BoardColumn, point: { clientX: number; clientY: number }) {
    const card = cards.find((c) => c.id === dragId);
    setDragId(null);
    setOver(null);
    if (!card || !onMove || to.locked || at(card) === to.key || moves[card.id]?.saving) return;
    const started: Move = { from: columnOf(card), to: to.key, saving: true };
    setMoveError(null);
    const box = cols.current?.getBoundingClientRect();
    dropped.current = box ? { id: card.id, x: point.clientX - box.left - grab.current.x, y: point.clientY - box.top - grab.current.y } : null;
    setMoves((m) => ({ ...m, [card.id]: started }));
    try {
      await onMove(card, to.key);
      const saved: Move = { ...started, saving: false };
      setMoves((m) => (m[card.id] === started ? { ...m, [card.id]: saved } : m));
      setTimeout(() => drop(card.id, saved), SETTLE_MS);
    } catch (e) {
      drop(card.id, started);
      setMoveError(`Not moved to ${to.label}: ${(e as Error)?.message || String(e)}`);
    }
  }

  // a link or button inside a card does its own thing
  const inner = (e: MouseEvent | KeyboardEvent) => {
    const hit = (e.target as Element).closest('a, button, input, textarea, select, [role="button"]');
    return !!hit && hit !== e.currentTarget;
  };

  return (
    <>
      <style>{CSS}</style>
      {moveError && <ErrorBox error={moveError} />}
      <div ref={ref} className={`kc${loading ? ' busy' : ''}${className ? ` ${className}` : ''}`} aria-busy={loading}
        style={{ maxHeight: fit, ...(columnWidth ? { '--kc-width': `${columnWidth}px` } as CSSProperties : {}), ...style }}>
        <div ref={cols} className="kc-cols">
          {board.map(({ column, cards: list, count, total }) => {
            const n = count ?? list.length;
            const takes = !!onMove && !column.locked && dragId !== null;
            // where the dragged card would land
            const slot = takes && over === column.key && !list.some((c) => c.id === dragId);
            return (
              <section key={column.key} aria-label={column.label}
                className={`kc-col${column.muted ? ' muted-col' : ''}${takes && over === column.key ? ' over' : ''}`}
                style={column.color ? { '--kc-tone': column.color } as CSSProperties : undefined}
                onDragOver={(e: DragEvent) => {
                  if (!takes) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (over !== column.key) setOver(column.key);
                }}
                onDragLeave={(e: DragEvent) => {
                  // by the pointer, not relatedTarget: Safari leaves that empty between two cards of one column
                  const r = e.currentTarget.getBoundingClientRect();
                  if (e.clientX > r.left && e.clientX < r.right && e.clientY > r.top && e.clientY < r.bottom) return;
                  setOver((o) => (o === column.key ? null : o));
                }}
                onDrop={(e: DragEvent) => { if (!takes) return; e.preventDefault(); void move(column, e); }}>
                <div className="kc-head">
                  <div className="kc-name"><span title={column.label}>{column.label}</span><span className="muted kc-num">{formatNumber(n)}</span></div>
                  {(total != null || column.note) && (
                    <div className="small muted kc-num">{total != null && (formatTotal ? formatTotal(total) : formatNumber(total))}{column.note ? <> {column.note}</> : null}</div>
                  )}
                </div>
                <div className="kc-cards">
                  {slot && <div className="kc-slot" style={{ height: grab.current.height }} aria-hidden="true" />}
                  {list.map((c) => {
                    const saving = !!moves[c.id]?.saving;
                    const drags = !!onMove && !saving && (canMove?.(c) ?? true);
                    return (
                      <div key={c.id} data-card={c.id} draggable={drags}
                        className={`kc-card${onCardClick ? ' clickable' : ''}${selected?.(c) ? ' on' : ''}${saving ? ' saving' : ''}${dragId === c.id ? ' dragging' : ''}`}
                        {...(onCardClick ? {
                          role: 'button', tabIndex: 0,
                          onClick: (e: MouseEvent) => { if (!inner(e)) onCardClick(c); },
                          onKeyDown: (e: KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && !inner(e)) { e.preventDefault(); onCardClick(c); } }
                        } : {})}
                        onDragStart={(e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.id); const r = e.currentTarget.getBoundingClientRect(); grab.current = { x: e.clientX - r.left, y: e.clientY - r.top, height: r.height }; setDragId(c.id); }}
                        onDragEnd={() => { setDragId(null); setOver(null); }}>
                        {renderCard(c, { saving, column })}
                      </div>
                    );
                  })}
                  {!list.length && !slot && !loading && <div className="small muted">{emptyColumn}</div>}
                  {n > list.length && list.length > 0 && (
                    <div className="kc-more small muted"><span>Showing {formatNumber(list.length)} of {formatNumber(n)}</span>{more?.(column)}</div>
                  )}
                </div>
              </section>
            );
          })}
        </div>
      </div>
    </>
  );
}

// ---- the view: open deals by stage --------------------------------------------------

export default function OpenDeals() {
  const stages = useQuery('stages');
  const deals = useQuery('deals');
  const base = useQuery('base');
  const currency = base.data[0]?.code ?? 'USD';
  const sums = Object.fromEntries(deals.data.map((d) => [d.stage, d]));
  return (
    <Page title="Open deals by stage" style={{ height: '100vh' }}>
      <KanbanCopy style={{ flex: '1 1 auto' }}
        columns={stages.data.map((s) => ({ key: s.value, label: s.label, color: s.color, count: Number(sums[s.value]?.stage_count) || 0, total: Number(sums[s.value]?.stage_total) || 0 }))}
        cards={deals.data as any[]} columnOf={(d) => d.stage}
        renderCard={(d) => (
          <>
            <b>{d.name || 'Unnamed deal'}</b>
            <div className="small muted">{formatMoney(d.amount, d.currency || currency)}{d.close_date ? `, closes ${formatDate(d.close_date)}` : ''}</div>
          </>
        )}
        onMove={async (d, stage) => { await updateRecord('deals', d.id, { stage }); deals.refresh(); }}
        onCardClick={(d) => openRecord('deals', d.id, { as: 'panel' })}
        amountOf={(d) => d.amount_base} formatTotal={(n) => formatMoney(n, currency)}
        loading={stages.loading || deals.loading} error={stages.error || deals.error} empty="No open stages." />
    </Page>
  );
}
