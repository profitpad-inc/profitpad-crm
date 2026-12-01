import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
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

// locked: Escape and clicks outside do nothing; only the X (or the footer's
// own buttons) close it.
// actions: extra buttons in the header, left of the X.
export function Modal({ title, onClose, children, footer, wide, locked, className, actions }: {
  title: string; onClose: () => void; children: ReactNode; footer?: ReactNode; wide?: boolean; locked?: boolean; className?: string; actions?: ReactNode;
}) {
  // on a phone the page behind holds still
  useLockPageScroll(useIsMobile());
  useEffect(() => {
    if (locked) return;
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [onClose, locked]);
  return (
    <div className="overlay" onMouseDown={locked ? undefined : onClose}>
      <div className={`modal${wide ? ' wide' : ''}${className ? ` ${className}` : ''}`} onMouseDown={(e) => e.stopPropagation()} role="dialog" aria-label={title}>
        <div className="modal-head">
          <h2>{title}</h2>
          <div className="modal-actions">
            {actions}
            <button className="icon-btn" onClick={onClose} aria-label="Close">
              <X size={18} />
            </button>
          </div>
        </div>
        <div className="modal-body">{children}</div>
        {footer && <div className="modal-foot">{footer}</div>}
      </div>
    </div>
  );
}

// Small menu anchored to a trigger; closes on outside click, Escape, scroll
// or resize. The popup is rendered on <body> with fixed positioning so
// scrolling containers (tab strip, table) can't clip it.
export function Menu({ trigger, children, align = 'left' }: { trigger: (open: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right' }) {
  const [rect, setRect] = useState<DOMRect | null>(null);
  const anchorRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const open = rect !== null;
  useEffect(() => {
    if (!open) return;
    const close = () => setRect(null);
    const onDown = (e: MouseEvent) => {
      const t = e.target as Node;
      if (!anchorRef.current?.contains(t) && !menuRef.current?.contains(t)) close();
    };
    const onKey = (e: KeyboardEvent) => e.key === 'Escape' && close();
    document.addEventListener('mousedown', onDown);
    document.addEventListener('keydown', onKey);
    window.addEventListener('resize', close);
    window.addEventListener('scroll', close, true);
    const offFrame = onFrameFocus(close);
    return () => {
      offFrame();
      document.removeEventListener('mousedown', onDown);
      document.removeEventListener('keydown', onKey);
      window.removeEventListener('resize', close);
      window.removeEventListener('scroll', close, true);
    };
  }, [open]);
  const toggle = () => setRect((r) => (r ? null : anchorRef.current?.getBoundingClientRect() ?? null));
  const style: CSSProperties | undefined = rect
    ? align === 'right'
      ? { top: rect.bottom + 4, right: Math.max(window.innerWidth - rect.right, 8) }
      : { top: rect.bottom + 4, left: Math.min(rect.left, window.innerWidth - 228) }
    : undefined;
  return (
    <div className="menu-anchor" ref={anchorRef}>
      {trigger(toggle)}
      {rect &&
        createPortal(
          <div className="menu" ref={menuRef} style={style}>
            {children(() => setRect(null))}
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
  if (t === 'number') return Number(s);
  if (t === 'datetime') return new Date(s).toISOString();
  if (p.type === 'dropdown' && p.options.single_value !== true) return s.split(';').filter(Boolean);
  return s;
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

export function PropertyInput({ property, value, onChange, autoFocus, onCommit, object, onFill, compact }: {
  property: Property; value: string; onChange: (v: string) => void; autoFocus?: boolean; onCommit?: (value?: string) => void;
  // the create panel's rows (CreateRecordPanel.tsx): an empty box reads "--" like
  // an empty property, and long text starts one line tall and grows as you type
  compact?: boolean;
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
  const placeholder = compact ? '--' : undefined;
  if (property.type === 'dropdown') {
    const options = (property.dropdown_options ?? []).filter((o) => o.record_status === 'active' || value.split(';').includes(o.api_value));
    if (property.options.single_value === true) {
      // a dropdown with a default (status on quotes, invoices, forms) is never empty
      const fallback = typeof property.options.default_value === 'string' ? property.options.default_value : null;
      return (
        <Select value={value || fallback || ''} onChange={onChange} autoFocus={autoFocus} openOnMount={autoFocus && !!onCommit} onBlur={blur}>
          {fallback === null && <option value="">None</option>}
          {options.map((o) => (
            <option key={o.api_value} value={o.api_value}>{o.label}</option>
          ))}
        </Select>
      );
    }
    const selected = new Set(value.split(';').filter(Boolean));
    return (
      <div className="checks">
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
    return <MultiValueEditor type={property.type} value={value} onChange={onChange} autoFocus={autoFocus} phoneSource={APP_PHONE} onSave={onCommit ? () => onCommit() : undefined} openLabelsOnTab={compact} />;
  }
  if (t === 'number') return <input type="number" step="any" placeholder={placeholder} value={value} onFocus={selectAll} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onKeyDown={keyDown} onBlur={blur} />;
  if (t === 'date' || t === 'datetime') {
    return <DatePicker value={value} onChange={onChange} withTime={t === 'datetime'} autoFocus={autoFocus} onCommit={onCommit} noPastDays={noPastDays(object, property)} />;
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
        onPick={async (picked, s) => {
          const schema = await getSchema(object);
          onFill(addressValues(address.group, picked, schema.properties, address.part, s.main));
        }}
      />
    );
  }
  if (property.options.single_line === true || property.is_base) {
    return <input placeholder={placeholder} value={value} onFocus={selectAll} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onKeyDown={keyDown} onBlur={blur} />;
  }
  // code: monospace, no snippets (# is part of code)
  if (property.options.display === 'code') {
    return <TextArea className="code" snippets={false} rows={8} spellCheck={false} value={value} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onBlur={blur} />;
  }
  // multi-line text (call notes, email bodies, any long text): # offers snippets
  return <TextArea rows={compact ? 1 : 3} grow={compact} placeholder={placeholder} value={value} onFocus={selectAll} onChange={(e) => onChange(e.target.value)} autoFocus={autoFocus} onBlur={blur} />;
}

export function isEditable(p: Property): boolean {
  if (p.record_status !== 'active' || p.type === 'calculation' || p.type === 'file') return false;
  if (p.is_base) return p.api_name === 'name' || p.api_name === 'created_at';
  return !p.read_only;
}

