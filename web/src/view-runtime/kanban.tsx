import { useEffect, useRef, useState, type CSSProperties, type DragEvent, type KeyboardEvent, type MouseEvent, type ReactNode } from 'react';
import { Empty, ErrorBox, formatNumber, Loading, useFitHeight, type Styled } from './kit';
import './kanban.css';

// A board: cards in a column per stage (status, owner, month...), dragged from
// one column to another. It knows nothing about the records: the view gives the
// columns, says which column a card is in, draws the card and saves a move.
// api/src/view-examples/component-kanban.tsx is a copy of this file and its CSS
// that views start from to change more than the props allow: keep them in step.
// kit.tsx exports it; the two files import each other, so nothing of the kit is
// used here outside a function.

export interface KanbanColumn {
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

export interface KanbanProps<Card> extends Styled {
  columns: KanbanColumn[];
  cards: Card[];
  columnOf: (card: Card) => string;
  renderCard: (card: Card, state: { saving: boolean; column: KanbanColumn }) => ReactNode;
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
  more?: (column: KanbanColumn) => ReactNode;
  columnWidth?: number;
}

interface Move { from: string; to: string; saving: boolean }
// how long a saved move shows without the new data that confirms it
const SETTLE_MS = 8000;

export function Kanban<Card extends { id: string }>({
  columns, cards, columnOf, renderCard, onMove, canMove, onCardClick, selected, amountOf, formatTotal,
  loading = false, error, empty = 'Nothing to show', emptyColumn = 'None', more, columnWidth, style, className
}: KanbanProps<Card>) {
  const ref = useRef<HTMLDivElement>(null);
  const fit = useFitHeight(ref, true);
  const [moves, setMoves] = useState<Record<string, Move>>({});
  const [moveError, setMoveError] = useState<string | null>(null);
  const [dragId, setDragId] = useState<string | null>(null);
  const [over, setOver] = useState<string | null>(null);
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

  async function move(to: KanbanColumn) {
    const card = cards.find((c) => c.id === dragId);
    setDragId(null);
    setOver(null);
    if (!card || !onMove || to.locked || at(card) === to.key || moves[card.id]?.saving) return;
    const started: Move = { from: columnOf(card), to: to.key, saving: true };
    setMoveError(null);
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
      {moveError && <ErrorBox error={moveError} />}
      <div ref={ref} className={`v-kanban${loading ? ' busy' : ''}${className ? ` ${className}` : ''}`} aria-busy={loading}
        style={{ maxHeight: fit, ...(columnWidth ? { '--v-kanban-width': `${columnWidth}px` } as CSSProperties : {}), ...style }}>
        <div className="v-kanban-cols">
          {board.map(({ column, cards: list, count, total }) => {
            const n = count ?? list.length;
            const takes = !!onMove && !column.locked && dragId !== null;
            return (
              <section key={column.key} aria-label={column.label}
                className={`v-kanban-col${column.muted ? ' muted-col' : ''}${takes && over === column.key ? ' over' : ''}`}
                style={column.color ? { '--v-kanban-tone': column.color } as CSSProperties : undefined}
                onDragOver={(e: DragEvent) => {
                  if (!takes) return;
                  e.preventDefault();
                  e.dataTransfer.dropEffect = 'move';
                  if (over !== column.key) setOver(column.key);
                }}
                onDragLeave={(e: DragEvent) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setOver((o) => (o === column.key ? null : o)); }}
                onDrop={(e: DragEvent) => { if (!takes) return; e.preventDefault(); void move(column); }}>
                <div className="v-kanban-head">
                  <div className="v-kanban-name"><span title={column.label}>{column.label}</span><span className="muted v-kanban-num">{formatNumber(n)}</span></div>
                  {(total != null || column.note) && (
                    <div className="small muted v-kanban-num">{total != null && (formatTotal ? formatTotal(total) : formatNumber(total))}{column.note ? <> {column.note}</> : null}</div>
                  )}
                </div>
                <div className="v-kanban-cards">
                  {list.map((c) => {
                    const saving = !!moves[c.id]?.saving;
                    const drags = !!onMove && !saving && (canMove?.(c) ?? true);
                    return (
                      <div key={c.id} draggable={drags}
                        className={`v-kanban-card${onCardClick ? ' clickable' : ''}${selected?.(c) ? ' on' : ''}${saving ? ' saving' : ''}${dragId === c.id ? ' dragging' : ''}`}
                        {...(onCardClick ? {
                          role: 'button', tabIndex: 0,
                          onClick: (e: MouseEvent) => { if (!inner(e)) onCardClick(c); },
                          onKeyDown: (e: KeyboardEvent) => { if ((e.key === 'Enter' || e.key === ' ') && !inner(e)) { e.preventDefault(); onCardClick(c); } }
                        } : {})}
                        onDragStart={(e: DragEvent) => { e.dataTransfer.effectAllowed = 'move'; e.dataTransfer.setData('text/plain', c.id); setDragId(c.id); }}
                        onDragEnd={() => { setDragId(null); setOver(null); }}>
                        {renderCard(c, { saving, column })}
                      </div>
                    );
                  })}
                  {!list.length && !loading && <div className="small muted">{emptyColumn}</div>}
                  {n > list.length && list.length > 0 && (
                    <div className="v-kanban-more small muted"><span>Showing {formatNumber(list.length)} of {formatNumber(n)}</span>{more?.(column)}</div>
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
