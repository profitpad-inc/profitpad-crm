import { useContext, useEffect, useId, useLayoutEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { X } from 'lucide-react';
import { api, API_BASE, getSchema, type Property } from '../lib/api';
import { loadPhoneRegions } from '../public/phone-regions';
import type { PhoneResult, PhoneSource } from './PhoneInput';
import { MultiValueEditor } from './MultiValueField';
import { decodeEntries, encodeEntries, entriesOf } from '../lib/multi-values';
import { valueType } from '../lib/display';
import { DatePicker } from './DatePicker';
import { Select } from './Select';
import { onFrameFocus } from '../lib/frame-focus';
import { AddressInput, addressValues, useAddressGroup } from './AddressInput';
import { TextArea } from '../lib/snippets';
import { useIsMobile } from '../lib/use-mobile';
import { useLockPageScroll } from '../lib/pin-editor';
import { DialogsOnBody } from '../lib/dialogs-on-body';
import { isTopDialog, useFocusTrap } from '../lib/focus-trap';
// confirm.tsx imports Modal from here; each only calls the other at run time,
// so the circular import is safe
import { confirmDialog } from './confirm';

// locked: Escape and clicks outside do nothing; only the X (or the footer's
// own buttons) close it.
// actions: extra buttons in the header, left of the X.
// dirty: the form inside has unsaved changes, so Escape, a click outside and
// the X ask "Discard changes?" first (the footer's own Cancel is the caller's).
// It is a real modal dialog for assistive tech (role="dialog", aria-modal,
// named by its title): focus moves in when it opens, Tab and Shift+Tab stay
// inside, and focus goes back to the control that opened it on close
// (lib/focus-trap.ts). With dialogs stacked, Escape closes only the top one.
export function Modal({ title, onClose, children, footer, wide, locked, className, actions, dirty }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; locked?: boolean; className?: string; actions?: ReactNode; dirty?: boolean;
}) {
  // on a phone the page behind holds still
  useLockPageScroll(useIsMobile());
  const boxRef = useRef<HTMLDivElement>(null);
  const onBody = useContext(DialogsOnBody);
  const titleId = useId();
  useFocusTrap(boxRef);
  const asking = useRef(false);
  const latest = useRef({ onClose, dirty });
  latest.current = { onClose, dirty };
  const requestClose = async () => {
    if (!latest.current.dirty) return latest.current.onClose();
    if (asking.current) return;
    asking.current = true;
    const discard = await confirmDialog('Your changes have not been saved.', { title: 'Discard changes?', confirmLabel: 'Discard', danger: true });
    asking.current = false;
    if (discard) latest.current.onClose();
  };
  const requestRef = useRef(requestClose);
  requestRef.current = requestClose;
  useEffect(() => {
    if (locked) return;
    const onKey = (e: KeyboardEvent) => {
      // a menu or picker inside took this press (defaultPrevented), or
      // another dialog sits on top of this one
      if (e.key !== 'Escape' || e.defaultPrevented || !isTopDialog(boxRef.current)) return;
      void requestRef.current();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [locked]);
  const dialog = (
    <div className="overlay" onMouseDown={locked ? undefined : () => void requestClose()}>
      <div
        ref={boxRef}
        className={`modal${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`}
        onMouseDown={(e) => e.stopPropagation()}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        // focusable so focus can move in when nothing inside asks for it; it
        // is not a control, so it draws no ring
        tabIndex={-1}
        style={{ outline: 'none' }}
      >
        <div className="modal-head">
          <h2 id={titleId}>{title}</h2>
          <div className="modal-actions">
            {actions}
            <button className="icon-btn" onClick={() => void requestClose()} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
  return onBody ? createPortal(dialog, document.body) : dialog;
}

// Small menu anchored to a trigger; closes on outside click, Escape, scroll
// or resize. The popup is rendered on <body> with fixed positioning so
// scrolling containers (tab strip, table) can't clip it. It opens below the
// trigger, or above it when it does not fit below and there is more room
// above; a menu taller than that room scrolls inside.
// Keyboard: the trigger reports aria-haspopup and aria-expanded; opening it
// from the keyboard (Enter, Space or ArrowDown) moves focus to the first item;
// ArrowUp, ArrowDown, Home and End move between items; Escape closes and puts
// focus back on the trigger; Tab closes and carries on from the trigger.
const MENU_ITEMS = 'button:not([disabled]), a[href], input:not([disabled]), [role="menuitem"]';
export function Menu({ trigger, children, align = 'left' }: { trigger: (open: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right' }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  // when a pointer last pressed the trigger, to tell a click from Enter or Space
  const pointerAt = useRef(0);
  const open = rect !== null;
  const triggerEl = () => anchorRef.current?.querySelector<HTMLElement>('button, [role="button"], a[href]') ?? null;
  const items = () => (menuRef.current ? [...menuRef.current.querySelectorAll<HTMLElement>(MENU_ITEMS)].filter((x) => x.getClientRects().length > 0) : []);
  // closing from inside the menu (an item picked, Escape) hands focus back to
  // the trigger, so a dialog the item opens returns focus there too
  const closeMenu = () => {
    const inMenu = !!menuRef.current?.contains(document.activeElement);
    setRect(null);
    if (inMenu) triggerEl()?.focus({ preventScroll: true });
  };
  const closeRef = useRef(closeMenu);
  closeRef.current = closeMenu;
  useLayoutEffect(() => {
    const t = triggerEl();
    if (!t) return;
    t.setAttribute('aria-haspopup', 'menu');
    t.setAttribute('aria-expanded', open ? 'true' : 'false');
  });
  // before the menu is painted, and again when its content changes size
  useLayoutEffect(() => {
    const menu = menuRef.current;
    if (!rect || !menu) return;
    let up = false;
    const place = () => {
      const vv = window.visualViewport;
      const seenTop = vv ? vv.offsetTop : 0;
      const seenBottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
      const below = seenBottom - rect.bottom - 12;
      const above = rect.top - seenTop - 12;
      const height = menu.scrollHeight + menu.offsetHeight - menu.clientHeight;
      // once above it stays there, so it does not jump while in use
      up = up || (height > below && above > below);
      const room = Math.max(up ? above : below, 0);
      menu.style.top = up ? 'auto' : `${rect.bottom + 4}px`;
      menu.style.bottom = up ? `${window.innerHeight - rect.top + 4}px` : 'auto';
      menu.style.maxHeight = `${room}px`;
      menu.style.overflowY = height > room ? 'auto' : '';
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(menu);
    return () => watch.disconnect();
  }, [rect]);
  useEffect(() => {
    if (!open) return;
    // opened from the keyboard: focus moves into the menu
    if (performance.now() - pointerAt.current > 600 && !menuRef.current?.contains(document.activeElement)) items()[0]?.focus({ preventScroll: true });
    const close = () => setRect(null);
    // scrolling a tall menu itself keeps it open
    const onScroll = (e: Event) => { if (!menuRef.current?.contains(e.target as Node)) close(); };
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!anchorRef.current?.contains(t) && !menuRef.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== 'Escape') return;
      // the menu takes this press, so a dialog around it stays open
      e.preventDefault();
      e.stopPropagation();
      closeRef.current();
    };
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', onScroll, true);
    const offFrame = onFrameFocus(close);
    return () => {
      offFrame();
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', onScroll, true);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  const toggle = () => setRect((r) => (r ? null : anchorRef.current?.getBoundingClientRect() ?? null));
  const onMenuKey = (e: React.KeyboardEvent) => {
    const list = items();
    if (list.length === 0) return;
    const i = list.indexOf(document.activeElement as HTMLElement);
    const go = (n: number) => { e.preventDefault(); list[(n + list.length) % list.length].focus({ preventScroll: true }); };
    // a text box in the menu keeps its own Home and End
    const typing = document.activeElement instanceof HTMLInputElement && !['checkbox', 'radio'].includes(document.activeElement.type);
    if (e.key === 'ArrowDown') go(i + 1);
    else if (e.key === 'ArrowUp') go(i < 0 ? list.length - 1 : i - 1);
    else if (e.key === 'Home' && !typing) go(0);
    else if (e.key === 'End' && !typing) go(list.length - 1);
    else if (e.key === 'Tab') {
      // back to the trigger; the browser then moves on from there
      setRect(null);
      triggerEl()?.focus({ preventScroll: true });
    }
  };
  const style: CSSProperties | undefined = rect
    ? align === 'right'
      ? { top: rect.bottom + 4, right: Math.max(window.innerWidth - rect.right, 8) }
      : { top: rect.bottom + 4, left: Math.min(rect.left, window.innerWidth - 228) }
    : undefined;
  return (
    <div
      className="menu-anchor"
      ref={anchorRef}
      onPointerDown={() => { pointerAt.current = performance.now(); }}
      onKeyDown={(e) => {
        // ArrowDown on the closed trigger opens it, like a select
        if (!open && e.key === 'ArrowDown' && e.target === triggerEl()) { e.preventDefault(); toggle(); }
      }}
    >
      {trigger(toggle)}
      {rect &&
        createPortal(
          <div className="menu" ref={menuRef} style={style} onKeyDown={onMenuKey}>
            {children(closeMenu)}
          </div>,
          document.body
        )}
    </div>
  );
}

// Converts between API values and form input strings for one property.
export function toInput(p: Property, v: unknown): string {
  if (v === null || v === undefined) return '';
  const t = valueType(p);
  if (t === 'datetime') {
    const d = new Date(String(v));
    const local = new Date(d.getTime() - d.getTimezoneOffset() * 60000);
    return local.toISOString().slice(0, 16);
  }
  // email and phone lists travel as JSON (lib/multi-values.ts)
  if (p.type === 'email' || p.type === 'phone') return encodeEntries(entriesOf(v));
  if (Array.isArray(v)) return v.join(';');
  return String(v);
}

export function fromInput(p: Property, s: string): unknown {
  if (s.trim() === '') return null;
  if (p.type === 'email' || p.type === 'phone') {
    const list = decodeEntries(s);
    return list.length ? list : null;
  }
  const t = valueType(p);
  if (t === 'number') return Number(numberText(s));
  if (t === 'datetime') return new Date(s).toISOString();
  if (p.type === 'dropdown' && p.options.single_value !== true) return s.split(';').filter(Boolean);
  return s;
}

// Number boxes are text boxes with a number keyboard (inputMode), so what was
// typed is never thrown away the way a type="number" box empties itself on
// "12abc". Thousands separators and spaces are allowed ("1,250.50").
function numberText(s: string): string {
  return s.trim().replace(/[,\s]/g, '');
}
export function isNumberText(s: string): boolean {
  const t = numberText(s);
  return t === '' || (/^[-+]?(\d+\.?\d*|\.\d+)(e[-+]?\d+)?$/i.test(t) && Number.isFinite(Number(t)));
}
// What is wrong with a property's typed value, in words for under the box, or
// null when it can be saved. Forms check it before saving (CreateRecordPanel,
// ActivityComposer); PropertyInput shows it and holds back onCommit.
export function inputProblem(p: Property, s: string): string | null {
  if (valueType(p) === 'number' && !isNumberText(s)) return 'Enter a number.';
  return null;
}

// Starting values for a new record's form, as input strings, for the shown
// properties that have a sensible default (the create panel and the activity
// composer use them; they never count as a change on their own):
// - pipeline and stage: the first pipeline and its first open stage
// - calls: direction Outbound and status Completed (found by label, so a
//   renamed value with the same meaning still matches), started now
// - emails logged by hand: sent now
export function startingValues(object: string, shown: Property[]): Record<string, string> {
  const out: Record<string, string> = {};
  const prop = (n: string) => shown.find((p) => p.api_name === n);
  const active = (p: Property | undefined) => (p?.dropdown_options ?? []).filter((o) => o.record_status === 'active').sort((a, b) => a.display_order - b.display_order);
  const byLabel = (p: Property | undefined, re: RegExp) => active(p).find((o) => re.test(o.label) || re.test(o.api_value))?.api_value;
  const pipeline = prop('pipeline');
  const stage = prop('stage');
  if (pipeline?.type === 'dropdown') {
    const first = active(pipeline)[0]?.api_value;
    if (first) {
      out.pipeline = first;
      const firstStage = active(stage).find((o) => !o.is_closed && (!o.parent_values?.length || o.parent_values.includes(first)));
      if (stage?.type === 'dropdown' && firstStage) out.stage = firstStage.api_value;
    }
  } else if (stage?.type === 'dropdown') {
    const firstStage = active(stage).find((o) => !o.is_closed);
    if (firstStage) out.stage = firstStage.api_value;
  }
  const now = (p: Property | undefined) => {
    if (!p) return;
    const d = new Date();
    const pad = (n: number) => String(n).padStart(2, '0');
    // a date-only property gets today's local date, not UTC's
    out[p.api_name] = valueType(p) === 'datetime' ? toInput(p, d.toISOString()) : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
  };
  if (object === 'calls') {
    const direction = byLabel(prop('direction'), /^out/i);
    if (direction) out.direction = direction;
    const status = byLabel(prop('status'), /^complete/i);
    if (status) out.status = status;
    now(prop('started_at'));
  }
  if (object === 'emails') now(prop('sent_at'));
  return out;
}

// Phone pickers in the CRM read the regions and check numbers through the API.
export const APP_PHONE: PhoneSource = {
  regions: () => loadPhoneRegions(API_BASE),
  check: (number) => api<PhoneResult>('POST', '/v1/phone/validate', { number })
};

// Date properties that can't be set to a day in the past (the API refuses them too)
const NO_PAST_DAYS: Record<string, string[]> = { quotes: ['expiration_date'] };
export function noPastDays(object: string | undefined, property: Property): boolean {
  return !!object && (NO_PAST_DAYS[object] ?? []).includes(property.api_name);
}

export function PropertyInput({ property, value, onChange, autoFocus, onCommit, object, onFill, compact, ariaLabel }: {
  property: Property; value: string; onChange: (v: string) => void; autoFocus?: boolean; onCommit?: (value?: string) => void;
  // the create panel's rows (CreateRecordPanel.tsx): long text starts one line
  // tall and grows as you type
  compact?: boolean;
  // the box's name for screen readers; defaults to the property's label, so a
  // box is never announced by its placeholder
  ariaLabel?: string;
  // the object's api_name, for per-object rules such as no past quote expiration dates
  object?: string;
  // Text boxes of an address group (Settings → Address autocomplete) suggest
  // places; picking one calls this with the group's properties it fills as
  // input strings, this one included. Without it the box is a plain input.
  onFill?: (values: Record<string, string>) => void;
}) {
  const address = useAddressGroup(onFill ? object : undefined, property.api_name);
  const t = valueType(property);
  const selectAll = autoFocus ? (e: { currentTarget: HTMLInputElement | HTMLTextAreaElement }) => e.currentTarget.select() : undefined;
  const keyDown = (e: React.KeyboardEvent) => {
    if (e.key === 'Enter' && !(e.target instanceof HTMLTextAreaElement) && onCommit) onCommit();
  };
  const blur = () => onCommit?.();
  const name = ariaLabel ?? property.label;
  if (property.type === 'dropdown') {
    const options = (property.dropdown_options ?? []).filter((o) => o.record_status === 'active' || value.split(';').includes(o.api_value));
    if (property.options.single_value === true) {
      // a dropdown with a default (status on quotes, invoices, forms) is never empty
      const fallback = typeof property.options.default_value === 'string' ? property.options.default_value : null;
      // a dropdown with its own "None" choice (Discount type) shows that one
      // for an empty value instead of a second, empty "None"
      const ownNone = options.find((o) => o.record_status === 'active' && o.label.trim().toLowerCase() === 'none')?.api_value ?? null;
      return (
        <Select value={value || fallback || ownNone || ''} onChange={onChange} autoFocus={autoFocus} openOnMount={autoFocus && !!onCommit} onBlur={blur} aria-label={name}>
          {fallback === null && ownNone === null && <option value="">None</option>}
          {options.map((o) => (
            <option key={o.api_value} value={o.api_value}>{o.label}</option>
          ))}
        </Select>
      );
    }
    const selected = new Set(value.split(';').filter(Boolean));
    return (
      <div className="checks" role="group" aria-label={name}>
        {options.map((o) => (
          <label key={o.api_value}>
            <input
              type="checkbox"
              checked={selected.has(o.api_value)}
              onChange={(e) => {
                const next = new Set(selected);
                if (e.target.checked) next.add(o.api_value);
                else next.delete(o.api_value);
                onChange([...next].join(';'));
              }}
            />
            {o.label}
          </label>
        ))}
      </div>
    );
  }
  if (property.type === 'email' || property.type === 'phone') {
    // the list is saved with a Save button (record page, table cell) or with
    // the form (Create); Enter saves where there is one
    return <MultiValueEditor type={property.type} value={value} onChange={onChange} autoFocus={autoFocus} phoneSource={APP_PHONE} onSave={onCommit ? () => onCommit() : undefined} openLabelsOnTab={compact} label={name} />;
  }
  if (t === 'number') return <NumberInput value={value} onChange={onChange} autoFocus={autoFocus} onCommit={onCommit} ariaLabel={name} />;
  if (t === 'date' || t === 'datetime') {
    return <DatePicker value={value} onChange={onChange} withTime={t === 'datetime'} autoFocus={autoFocus} onCommit={onCommit} noPastDays={noPastDays(object, property)} ariaLabel={name} />;
  }
  if (address && onFill && object && property.type === 'text') {
    return (
      <AddressInput
        part={address.part}
        value={value}
        onChange={onChange}
        autoFocus={autoFocus}
        onFocus={selectAll}
        onCommit={onCommit ? () => onCommit() : undefined}
        onBlur={blur}
        ariaLabel={name}
        onPick={async (picked, s) => {
          const schema = await getSchema(object);
          onFill(addressValues(address.group, picked, schema.properties, address.part, s.main));
        }}
      />
    );
  }
  if (property.options.single_line === true || property.is_base) {
    return <input aria-label={name} value={value} onFocus={selectAll} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onKeyDown={keyDown} onBlur={blur} />;
  }
  // code: monospace, no snippets (# is part of code)
  if (property.options.display === 'code') {
    return <TextArea className="code" snippets={false} rows={8} spellCheck={false} aria-label={name} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onBlur={blur} />;
  }
  // multi-line text (call notes, email bodies, any long text): # offers snippets
  return <TextArea rows={compact ? 1 : 3} grow={compact} aria-label={name} value={value} onFocus={selectAll} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onBlur={blur} />;
}

// A number property's box. Text that is not a number stays in the box with
// "Enter a number." under it, and Enter or leaving the box does not save it
// (onCommit is held back) until it is fixed or cleared.
export function NumberInput({ value, onChange, autoFocus, onCommit, ariaLabel }: {
  value: string; onChange: (v: string) => void; autoFocus?: boolean; onCommit?: (value?: string) => void; ariaLabel: string;
}) {
  const errorId = useId();
  // shown once the box is left or Enter is pressed, not while typing "1e"
  const [checked, setChecked] = useState(false);
  const bad = !isNumberText(value);
  const commit = () => {
    setChecked(true);
    if (!bad) onCommit?.();
  };
  return (
    <>
      <input
        type="text" inputMode="decimal" autoComplete="off" value={value} autoFocus={autoFocus} aria-label={ariaLabel}
        aria-invalid={checked && bad ? true : undefined} aria-describedby={checked && bad ? errorId : undefined}
        onFocus={autoFocus ? (e) => e.currentTarget.select() : undefined}
        onChange={(e) => { onChange(e.target.value); if (isNumberText(e.target.value)) setChecked(false); }}
        // a bad number keeps Enter here (the create panel would move on to the next field)
        onKeyDown={(e) => { if (e.key === 'Enter' && !e.shiftKey && !e.metaKey && !e.ctrlKey) { if (bad) e.preventDefault(); commit(); } }}
        onBlur={commit}
      />
      {checked && bad && <div id={errorId} className="error prop-error" role="alert">Enter a number.</div>}
    </>
  );
}

export function isEditable(p: Property): boolean {
  if (p.record_status !== 'active' || p.type === 'calculation' || p.type === 'file') return false;
  if (p.is_base) return p.api_name === 'name' || p.api_name === 'created_at';
  return !p.read_only;
}

