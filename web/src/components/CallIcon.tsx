import type { ReactNode } from 'react';
import { Phone } from 'lucide-react';
import { useCalling } from '../lib/calling';
import { useIsMobile } from '../lib/use-mobile';
import { displayPhone } from '../lib/phone-display';
import './call-dock.css';

// The phone to the right of a number on computers: a click opens the
// call box (CallDock.tsx), whose Call button dials. Nothing where calling is
// not set up, for numbers the CRM cannot call (outside the US and Canada) and for the CRM's own numbers.
// Phones have none: there the number itself is the link. In tables it shows
// while the pointer is on the cell (call-dock.css).
export function CallIcon({ value, object, id, hidden }: {
  // as stored (+18882345678ext9) or as shown (+1 888-234-5678 ext9)
  value: unknown;
  // the record the number is on, so the call is saved there
  object?: string;
  id?: string;
  // health information: the number is not in the hint either
  hidden?: boolean;
}) {
  const calling = useCalling();
  const mobile = useIsMobile();
  const to = typeof value === 'string' ? callableNumber(value) : null;
  if (!to || !calling?.on || mobile || calling.me!.own_numbers.includes(to)) return null;
  const label = hidden ? 'Call this number' : `Call ${displayPhone(to)}`;
  // the row, cell or card around it opens or edits on a press
  const keep = (e: { stopPropagation: () => void }) => e.stopPropagation();
  return (
    <button type="button" className="call-icon" aria-label={label} title={label} disabled={calling.dialing}
      onPointerDown={keep} onMouseDown={keep} onDoubleClick={keep} onKeyDown={keep}
      onClick={(e) => { e.preventDefault(); e.stopPropagation(); calling.start({ to, hidden, ...(object && id ? { object, id } : {}) }); }}>
      <Phone size={13} strokeWidth={2} aria-hidden />
    </button>
  );
}

export function callableNumber(value: string): string | null {
  const v = value.trim();
  // written with a + and country code only: other text (an order number) is not a phone
  if (!/^\+1[\d\s().-]{10,18}(ext\.?\s*\d+)?$/i.test(v)) return null;
  const digits = v.replace(/ext.*$/i, '').replace(/\D/g, '');
  return digits.length === 11 ? `+${digits}` : null;
}

// Text that may be a phone number (a form answer, From and To on a call), with
// its icon when it is one
export function MaybePhone({ value, object, id, children }: { value: unknown; object?: string; id?: string; children?: ReactNode }) {
  const to = typeof value === 'string' ? callableNumber(value) : null;
  if (!to) return <>{children ?? (value as ReactNode)}</>;
  return <span className="with-call">{children ?? displayPhone(String(value))}<CallIcon value={value} object={object} id={id} /></span>;
}

// From and To on calls and texts are plain text properties
export const isNumberText = (object: string, property: string): boolean =>
  (object === 'calls' || object === 'sms_messages') && (property === 'from_number' || property === 'to_number');
