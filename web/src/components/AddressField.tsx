import { useState } from 'react';
import { Plus } from 'lucide-react';
import type { Property } from '../lib/api';
import { PropertyInput } from './ui';
import { EmptyValue } from './settings';
import { addressLines, groupMembers, type AddressGroup } from './AddressInput';

// An address group (Settings > Google Maps) shown and edited as one Address
// field. Each part is still its own property (street 1, street 2, city,
// state/province, zip/postal code, county, country), so filters, reports,
// territories and the API read them as before; only the screen joins them.
// At rest it reads as an address; editing opens one line per part. County is
// optional: its line shows once it has a value, or after "Add county".

// The group's parts that exist on the object, in address order.
export function groupProperties(group: AddressGroup, properties: Property[]): Property[] {
  return groupMembers(group)
    .map((n) => properties.find((p) => p.api_name === n && p.record_status === 'active'))
    .filter((p): p is Property => !!p);
}

// The address as it reads: street, city line, county. read gives a part's
// shown text (a dropdown's label, not its code).
export function AddressView({ group, read, empty }: {
  group: AddressGroup; read: (property: string) => string; empty?: React.ReactNode;
}) {
  const l = addressLines(group, read);
  const lines = [l.street, l.city, l.county && (/county|parish|borough/i.test(l.county) ? l.county : `${l.county} County`)].filter(Boolean);
  if (!lines.length) return <>{empty ?? null}</>;
  return (
    <div className="address-view">
      {lines.map((line, i) => <div key={i}>{line}</div>)}
    </div>
  );
}

// One line per part. values are input strings by property api_name
// (PropertyInput's format); onChange gets them all back with the change made.
// A pick from suggestions fills the other lines. canEdit: parts this person
// may change (the others show as text). onEnter: Enter in a text line (not
// while a suggestion list has it) saves.
export function AddressEditor({ object, group, properties, values, onChange, autoFocus, canEdit, onEnter, compact }: {
  object: string;
  group: AddressGroup;
  properties: Property[];
  values: Record<string, string>;
  onChange: (values: Record<string, string>) => void;
  autoFocus?: boolean;
  canEdit?: (p: Property) => boolean;
  onEnter?: () => void;
  compact?: boolean;
}) {
  const parts = groupProperties(group, properties);
  const countyName = group.county;
  const [countyOpen, setCountyOpen] = useState(() => !!countyName && !!values[countyName]?.trim());
  const shown = parts.filter((p) => p.api_name !== countyName || countyOpen || !!values[p.api_name]?.trim());
  const firstEditable = shown.find((p) => canEdit?.(p) ?? true);
  return (
    <div
      className="address-editor"
      role="group"
      aria-label={group.label?.trim() || 'Address'}
      // a line taking focus moves to the top of the editor when the editor
      // scrolls inside itself (a phone, keyboard up), leaving room below it
      // for its suggestions. The search box of a dropdown's list (state,
      // country) sits outside the editor: its line is the one whose list is open.
      onFocus={(e) => {
        const box = e.currentTarget.closest<HTMLElement>('.prop-edit');
        const line = (e.target as HTMLElement).closest<HTMLElement>('.address-line')
          ?? e.currentTarget.querySelector<HTMLElement>('[aria-expanded="true"]')?.closest<HTMLElement>('.address-line');
        if (!box || !line || box.scrollHeight <= box.clientHeight) return;
        box.scrollTop += line.getBoundingClientRect().top - box.getBoundingClientRect().top;
      }}
      onKeyDown={(e) => {
        if (e.key !== 'Enter' || !onEnter || e.defaultPrevented) return;
        const t = e.target as HTMLElement;
        if (t instanceof HTMLInputElement && t.getAttribute('aria-expanded') !== 'true') {
          e.preventDefault();
          onEnter();
        }
      }}
    >
      {shown.map((p) => {
        const editable = canEdit?.(p) ?? true;
        return (
          // a div, not a <label>: iOS offers AutoFill Contact on boxes labelled
          // Street, Zip, Country, and these hold someone else's address
          <div key={p.api_name} className="address-line">
            <span className="address-line-label">{p.label}</span>
            {editable ? (
              <PropertyInput
                property={p}
                object={object}
                compact={compact}
                value={values[p.api_name] ?? ''}
                autoFocus={autoFocus && p === firstEditable}
                ariaLabel={p.label}
                onChange={(v) => onChange({ ...values, [p.api_name]: v })}
                onFill={(filled) => {
                  if (countyName && filled[countyName]) setCountyOpen(true);
                  onChange({ ...values, ...filled });
                }}
              />
            ) : (
              <span className="address-line-readonly">{values[p.api_name] || <EmptyValue />}</span>
            )}
          </div>
        );
      })}
      {countyName && parts.some((p) => p.api_name === countyName) && !shown.some((p) => p.api_name === countyName) && (
        <button type="button" className="btn small ghost address-add-county" onClick={() => setCountyOpen(true)}>
          <Plus size={13} aria-hidden /> Add county
        </button>
      )}
    </div>
  );
}
