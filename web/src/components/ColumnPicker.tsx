import { Fragment, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from 'react';
import { ArrowDownToLine, ArrowUpToLine, GripVertical, Search, X } from 'lucide-react';
import type { AssociationLabel, Column, ObjectDef, ObjectSummary } from '../lib/api';
import { useApp } from '../lib/app-context';
import { useIsMobile } from '../lib/use-mobile';
import { groupLabel, groupMembers, useAddressGroups } from './AddressInput';
import { Modal } from './ui';

// Column header for an association column: "Companies" for every association with
// companies, or the label's name ("Billing company") for one label.
export function associationColumnLabel(
  c: { object: string; label_id: string | null }, other: ObjectSummary, labels: AssociationLabel[], self: string,
  objectByName: Map<string, ObjectSummary>
): string {
  if (!c.label_id) return other.label_plural;
  const l = labels.find((x) => x.id === c.label_id);
  if (!l) return other.label_plural;
  const selfCode = objectByName.get(self)?.object_type_id;
  if (l.from_object_type === l.to_object_type) return [l.label, l.inverse_label].filter(Boolean).join(' / ');
  return (l.from_object_type === selfCode ? l.label : l.inverse_label ?? l.label) ?? other.label_plural;
}

// Moves the item at `from` so it lands before the item now at `to`
// (to = list.length puts it last).
export function moveTo<T>(list: T[], from: number, to: number): T[] {
  const next = [...list];
  const [item] = next.splice(from, 1);
  next.splice(to > from ? to - 1 : to, 0, item);
  return next;
}

const key = (c: Column) => (c.type === 'property' ? `p:${c.property}` : c.type === 'address' ? `ad:${c.street}` : `a:${c.object}:${c.label_id ?? ''}`);

// propertiesOnly: no association columns (a list's members table).
// addresses: each address group is offered as one Address column, first
// (an object table); its parts stay on offer as their own columns too.
// phoneCards: phones show the records as cards with the name and the first
// `limit` columns that count (an object table); the editor says where they end.
export function ColumnPicker({ schema, labels, columns, onClose, onSave, propertiesOnly, addresses, phoneCards }: {
  schema: ObjectDef; labels: AssociationLabel[]; columns: Column[]; onClose: () => void; onSave: (c: Column[]) => void; propertiesOnly?: boolean;
  addresses?: boolean; phoneCards?: { limit: number; counts: (c: Column) => boolean };
}) {
  const { objects, objectByName } = useApp();
  const groups = useAddressGroups(addresses ? schema.api_name : undefined);
  const [selected, setSelected] = useState<Column[]>(columns);
  const [filter, setFilter] = useState('');
  const dragFrom = useRef<number | null>(null);
  const [dropAt, setDropAt] = useState<number | null>(null);
  // phones: one pane at a time, picked with a switch, instead of two short lists stacked
  const isMobile = useIsMobile();
  const [pane, setPane] = useState<'chosen' | 'available'>('chosen');
  const listRef = useRef<HTMLDivElement>(null);
  // the search box takes focus on a computer only: on touch it would open the keyboard over the list
  const [focusSearch] = useState(() => !isMobile && !window.matchMedia('(hover: none)').matches);

  const available = useMemo(() => {
    const props: { column: Column; label: string; group: string }[] = schema.properties
      .filter((p) => p.record_status === 'active' && p.api_name !== 'object_type_id' && p.api_name !== 'merged_ids')
      .map((p) => ({ column: { type: 'property', property: p.api_name } as Column, label: p.label, group: 'Properties' }));
    const addressCols = groups
      .filter((g) => groupMembers(g).filter((n) => schema.properties.some((p) => p.api_name === n && p.record_status === 'active')).length >= 2)
      .map((g) => ({ column: { type: 'address', street: g.street_1 } as Column, label: `${groupLabel(g)} (all parts)`, group: 'Properties' }));
    const assoc: { column: Column; label: string; group: string }[] = [];
    for (const other of propertiesOnly ? [] : objects) {
      if (!schema.associates_with.includes(other.api_name)) continue;
      assoc.push({ column: { type: 'association', object: other.api_name, label_id: null }, label: `${other.label_plural} (all)`, group: 'Associations' });
      for (const l of labels) {
        if (l.is_default) continue;
        const pair = [l.from_object_type, l.to_object_type];
        if (!pair.includes(other.object_type_id) || !pair.includes(schema.object_type_id)) continue;
        if (other.object_type_id === schema.object_type_id && l.from_object_type !== l.to_object_type) continue;
        const c: Column = { type: 'association', object: other.api_name, label_id: l.id };
        assoc.push({ column: c, label: `${other.label_plural}: ${associationColumnLabel(c, other, labels, schema.api_name, objectByName)}`, group: 'Associations' });
      }
    }
    return [...addressCols, ...props, ...assoc];
  }, [schema, labels, objects, objectByName, propertiesOnly, groups]);

  const chosen = new Set(selected.map(key));
  const labelOf = (c: Column) => available.find((a) => key(a.column) === key(c))?.label ?? key(c);
  // the first column phones leave out (undefined when they all fit)
  const phoneCut = phoneCards && selected.filter(phoneCards.counts)[phoneCards.limit];
  // api names count too, so "sms" finds Text messages (sms_messages)
  const q = filter.trim().toLowerCase();
  const apiName = (c: Column) => (c.type === 'property' ? c.property : c.type === 'association' ? c.object : '');
  const shown = available.filter((a) => a.label.toLowerCase().includes(q) || apiName(a.column).toLowerCase().includes(q));

  function toggle(c: Column) {
    setSelected((s) => (chosen.has(key(c)) ? s.filter((x) => key(x) !== key(c)) : [...s, c]));
  }
  function drop() {
    const from = dragFrom.current;
    if (from !== null && dropAt !== null) setSelected((s) => moveTo(s, from, dropAt));
    dragFrom.current = null;
    setDropAt(null);
  }
  // touch has no native drag: the grip follows the finger, and the list scrolls near its edges
  function touchMove(e: ReactPointerEvent) {
    const list = listRef.current;
    if (!isMobile || e.pointerType === 'mouse' || dragFrom.current === null || !list) return;
    const box = list.getBoundingClientRect();
    if (e.clientY < box.top + 30) list.scrollTop -= 10;
    else if (e.clientY > box.bottom - 30) list.scrollTop += 10;
    const chips = [...list.querySelectorAll('.colpick-chip')];
    const before = chips.findIndex((chip) => {
      const r = chip.getBoundingClientRect();
      return e.clientY < r.top + r.height / 2;
    });
    setDropAt(before === -1 ? chips.length : before);
  }

  return (
    <Modal
      wide
      className="colpick-modal"
      title="Edit columns"
      onClose={onClose}
      footer={
        <>
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" onClick={() => onSave(selected)} disabled={selected.length === 0 || selected.map(key).join('|') === columns.map(key).join('|')}>Apply</button>
        </>
      }
    >
      <div className="colpick">
        {isMobile && (
          <div className="segmented colpick-switch" role="group" aria-label="Columns to list">
            <button type="button" aria-pressed={pane === 'chosen'} onClick={() => setPane('chosen')}>Shown ({selected.length})</button>
            <button type="button" aria-pressed={pane === 'available'} onClick={() => setPane('available')}>All columns</button>
          </div>
        )}
        {(!isMobile || pane === 'available') && <section className="colpick-pane" aria-label="Available columns">
          <div className="colpick-search">
            <Search size={15} aria-hidden />
            <input placeholder="Search properties and associations" aria-label="Search properties and associations" value={filter} onChange={(e) => setFilter(e.target.value)} autoFocus={focusSearch} />
          </div>
          <div className="colpick-scroll">
            {['Properties', 'Associations'].map((group) => {
              const rows = shown.filter((a) => a.group === group);
              if (rows.length === 0) return null;
              return (
                <div key={group}>
                  <div className="colpick-group">{group}</div>
                  {rows.map((a) => (
                    <label key={key(a.column)} className="colpick-row">
                      <input type="checkbox" checked={chosen.has(key(a.column))} onChange={() => toggle(a.column)} />
                      <span>{a.label}</span>
                    </label>
                  ))}
                </div>
              );
            })}
            {shown.length === 0 && <p className="colpick-none">Nothing matches "{filter}". Try part of the name.</p>}
          </div>
        </section>}
        {(!isMobile || pane === 'chosen') && <section className="colpick-pane chosen" aria-label="Shown columns">
          {!isMobile && (
            <div className="colpick-head">
              <span>Shown columns</span>
              <span className="muted">{selected.length}</span>
            </div>
          )}
          <p className="colpick-hint">{isMobile ? 'Drag to reorder. The first column links to the record.' : 'Drag to reorder. The first column links to the record and stays in view when the table scrolls sideways.'}{phoneCards && ` Phones show the name and the first ${phoneCards.limit} other columns.`}</p>
          <div className="colpick-scroll colpick-list" ref={listRef}>
            {selected.length === 0 && <p className="colpick-none">{isMobile ? 'Turn on at least one column under All columns.' : 'Tick at least one column on the left.'}</p>}
            {selected.map((c, i) => (
              <Fragment key={key(c)}>
              {c === phoneCut && <div className="colpick-cut">Not shown on phones</div>}
              <div
                className={`colpick-chip${dropAt === i ? ' drop-before' : ''}${dropAt === selected.length && i === selected.length - 1 ? ' drop-after' : ''}`}
                onDragOver={(e) => {
                  if (dragFrom.current === null) return;
                  e.preventDefault();
                  const r = e.currentTarget.getBoundingClientRect();
                  setDropAt(e.clientY < r.top + r.height / 2 ? i : i + 1);
                }}
                onDrop={(e) => { e.preventDefault(); drop(); }}
              >
                <span
                  className="colpick-grip"
                  draggable={!isMobile}
                  title="Drag to reorder"
                  onPointerDown={(e) => { if (isMobile && e.pointerType !== 'mouse') { dragFrom.current = i; e.currentTarget.setPointerCapture(e.pointerId); } }}
                  onPointerMove={touchMove}
                  onPointerUp={(e) => { if (isMobile && e.pointerType !== 'mouse') drop(); }}
                  onPointerCancel={(e) => { if (isMobile && e.pointerType !== 'mouse') { dragFrom.current = null; setDropAt(null); } }}
                  onDragStart={(e) => {
                    dragFrom.current = i;
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setDragImage(e.currentTarget.parentElement!, 12, 12);
                  }}
                  onDragEnd={() => { dragFrom.current = null; setDropAt(null); }}
                >
                  <GripVertical size={14} />
                </span>
                <span className="colpick-chip-label">{labelOf(c)}</span>
                <span className="colpick-chip-actions">
                  <button className="icon-btn" onClick={() => setSelected((s) => moveTo(s, i, 0))} disabled={i === 0} aria-label="Move to top" title="Move to top"><ArrowUpToLine size={14} /></button>
                  <button className="icon-btn" onClick={() => setSelected((s) => moveTo(s, i, s.length))} disabled={i === selected.length - 1} aria-label="Move to bottom" title="Move to bottom"><ArrowDownToLine size={14} /></button>
                  <button className="icon-btn" onClick={() => toggle(c)} aria-label="Remove" title="Remove"><X size={14} /></button>
                </span>
              </div>
              </Fragment>
            ))}
          </div>
        </section>}
      </div>
    </Modal>
  );
}
