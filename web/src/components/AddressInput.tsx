import { useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { MapPin, TextCursorInput } from 'lucide-react';
import { api, type Property } from '../lib/api';
import { useIsMobile } from '../lib/use-mobile';

// Address autocomplete (api/src/address.ts, Settings → Address autocomplete).
// The text boxes of an address group suggest places from Google Places as
// people type: the street box any place, the city, province, postal code and
// country boxes places of their own kind (any place once the text doesn't look
// like one, so a whole address works in every box). Picking one fills the box
// and what the picked place knows at its level and broader, through
// PropertyInput's onFill: a street address fills everything, a postal code its
// box, the province and the country, a city its box, province and country. Street 2 holds
// suites and units, which Google can't search, so it stays a plain box. The
// Google key stays on the API server.

export interface AddressGroup {
  object: string;
  street_1: string;
  street_2?: string;
  city?: string;
  province?: string;
  postal_code?: string;
  county?: string;
  country?: string;
  // the field's name ("Address" when left out)
  label?: string;
}

// every part of a group, in the order an address is written
export type GroupPart = 'street_1' | 'street_2' | 'city' | 'province' | 'postal_code' | 'county' | 'country';

interface AddressConfig { enabled: boolean; groups: AddressGroup[] }

export interface PlaceAddress {
  street_1: string;
  street_2: string;
  city: string;
  province_code: string;
  province_name: string;
  postal_code: string;
  county?: string;
  country_code: string;
  country_name: string;
  formatted: string;
}

interface Suggestion { place_id: string; main: string; secondary: string; label: string }

// ---- config, loaded once per page load ----

let configPromise: Promise<AddressConfig> | null = null;
let configValue: AddressConfig | null = null;
const listeners = new Set<(c: AddressConfig) => void>();

function loadConfig(): Promise<AddressConfig> {
  configPromise ??= api<AddressConfig>('GET', '/v1/address/config')
    .catch(() => ({ enabled: false, groups: [] }))
    .then((c) => {
      configValue = c;
      listeners.forEach((l) => l(c));
      return c;
    });
  return configPromise;
}

// after Settings → Address autocomplete is saved
export function reloadAddressConfig(): void {
  configPromise = null;
  void loadConfig();
}

function useAddressConfig(object: string | undefined): AddressConfig | null {
  const [config, setConfig] = useState<AddressConfig | null>(configValue);
  useEffect(() => {
    if (!object) return;
    listeners.add(setConfig);
    void loadConfig().then(setConfig);
    return () => { listeners.delete(setConfig); };
  }, [object]);
  return object ? config : null;
}

// The parts of a group whose box suggests places (street 2 does not).
export type AddressPart = 'street_1' | 'city' | 'province' | 'postal_code' | 'country';
const SEARCH_PARTS: AddressPart[] = ['street_1', 'city', 'province', 'postal_code', 'country'];

// What a picked place of each level fills (plus the box it was picked in).
const FILLS: Record<AddressPart, GroupPart[]> = {
  street_1: ['street_1', 'street_2', 'city', 'province', 'postal_code', 'county', 'country'],
  city: ['city', 'province', 'country'],
  postal_code: ['postal_code', 'province', 'county', 'country'],
  province: ['province', 'country'],
  country: ['country']
};

// The address group this property suggests places for, and which part of it
// it is, when autocomplete is on.
export function useAddressGroup(object: string | undefined, property: string): { group: AddressGroup; part: AddressPart } | null {
  const config = useAddressConfig(object);
  if (!config?.enabled) return null;
  for (const group of config.groups) {
    if (group.object !== object) continue;
    const part = SEARCH_PARTS.find((k) => group[k] === property);
    if (part) return { group, part };
  }
  return null;
}

// This object's address groups, whether or not autocomplete is on.
export function useAddressGroups(object: string | undefined): AddressGroup[] {
  const config = useAddressConfig(object);
  // the same array until the settings change (a new one redrew every table row)
  return useMemo(() => config?.groups.filter((g) => g.object === object) ?? [], [config, object]);
}

export const GROUP_ORDER: readonly GroupPart[] = ['street_1', 'street_2', 'city', 'province', 'postal_code', 'county', 'country'];

// The group's properties, street to country.
export const groupMembers = (g: AddressGroup): string[] => GROUP_ORDER.map((k) => g[k]).filter((n): n is string => !!n);

// The group a property belongs to, and which part of it it is.
export function groupOfProperty(groups: AddressGroup[], property: string): { group: AddressGroup; part: GroupPart } | null {
  for (const group of groups) {
    const part = GROUP_ORDER.find((k) => group[k] === property);
    if (part) return { group, part };
  }
  return null;
}

export const groupLabel = (g: AddressGroup): string => g.label?.trim() || 'Address';

// Properties in their usual order, except that each address group's
// properties sit together, street to country, where the first of them was.
export function withAddressesTogether<P extends { api_name: string }>(props: P[], groups: AddressGroup[]): P[] {
  let out = props;
  for (const g of groups) {
    const names = groupMembers(g);
    const members = names.map((n) => out.find((p) => p.api_name === n)).filter((p): p is P => !!p);
    if (members.length < 2) continue;
    const at = out.findIndex((p) => members.includes(p));
    const rest = out.filter((p) => !members.includes(p));
    const before = out.slice(0, at).filter((p) => !members.includes(p)).length;
    out = [...rest.slice(0, before), ...members, ...rest.slice(before)];
  }
  return out;
}

// ---- picked address → input values ----

// How specific a picked place is: a street address, a postal code, a city,
// a province or a country.
function placeLevel(a: PlaceAddress): AddressPart {
  if (a.street_1) return 'street_1';
  if (a.postal_code) return 'postal_code';
  if (a.city) return 'city';
  if (a.province_code || a.province_name) return 'province';
  return 'country';
}

// The group's properties a pick in the `part` box fills, as input strings
// (PropertyInput's format): the box itself, and the parts the picked place
// fills at its level (FILLS). A dropdown province or country takes the option
// whose value is Google's code or whose label is its name; with no such option
// it is left as it is. Street 2 is only set when Google has one (a typed suite
// stays otherwise). The street box keeps the suggestion's text when the place
// has no street (a landmark); other boxes take Google's value or go empty.
export function addressValues(group: AddressGroup, a: PlaceAddress, properties: Property[], part: AddressPart, fallback: string): Record<string, string> {
  const out: Record<string, string> = {};
  const byName = (n?: string) => (n ? properties.find((p) => p.api_name === n && p.record_status === 'active') : undefined);
  const text = (n: string | undefined, v: string) => {
    if (byName(n)) out[n!] = v;
  };
  const choice = (n: string | undefined, code: string, name: string, textValue: string) => {
    const p = byName(n);
    if (!p) return;
    if (p.type !== 'dropdown') {
      out[p.api_name] = textValue;
      return;
    }
    const opts = (p.dropdown_options ?? []).filter((o) => o.record_status === 'active');
    const hit = opts.find((o) => code && o.api_value.toLowerCase() === code.toLowerCase())
      ?? opts.find((o) => name && o.label.toLowerCase() === name.toLowerCase());
    if (hit) out[p.api_name] = hit.api_value;
    else if (!code && !name) out[p.api_name] = '';
  };
  out[group.street_1] = a.street_1;
  if (a.street_2) text(group.street_2, a.street_2);
  text(group.city, a.city);
  text(group.postal_code, a.postal_code);
  if (a.county) text(group.county, a.county);
  choice(group.province, a.province_code, a.province_name, a.province_code);
  choice(group.country, a.country_code, a.country_name, a.country_name);
  if (!out[group.street_1]) out[group.street_1] = fallback;
  const keep = new Set([group[part], ...FILLS[placeLevel(a)].map((k) => group[k])].filter(Boolean));
  return Object.fromEntries(Object.entries(out).filter(([k]) => keep.has(k)));
}

// ---- the box ----

const newSession = () => (crypto.randomUUID?.() ?? `${Date.now()}${Math.random()}`.replace(/\D/g, '')).replace(/-/g, '');

export function AddressInput({ part = 'street_1', value, onChange, onPick, autoFocus, onFocus, onCommit, onBlur, ariaLabel }: {
  // the box's name for screen readers (the property's label)
  ariaLabel?: string;
  // the box's part of its group: what Google searches for
  part?: AddressPart;
  value: string;
  onChange: (v: string) => void;
  // the picked address; the caller fills the group
  onPick: (address: PlaceAddress, suggestion: Suggestion) => void;
  autoFocus?: boolean;
  onFocus?: (e: React.FocusEvent<HTMLInputElement>) => void;
  // Enter with no suggestion highlighted
  onCommit?: () => void;
  onBlur?: () => void;
}) {
  const [suggestions, setSuggestions] = useState<Suggestion[]>([]);
  const [active, setActive] = useState(-1);
  const [open, setOpen] = useState(false);
  const [rect, setRect] = useState<DOMRect | null>(null);
  const [viewBottom, setViewBottom] = useState(0);
  const menuRef = useRef<HTMLDivElement>(null);
  const [error, setError] = useState<string | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const session = useRef(newSession());
  const typed = useRef(false); // only typing asks Google, not the starting value
  const seq = useRef(0);
  const picking = useRef(false);
  const mobile = useIsMobile();

  useEffect(() => {
    if (!typed.current) return;
    const q = value.trim();
    if (q.length < (part === 'province' || part === 'country' ? 2 : 3)) {
      setSuggestions([]);
      setOpen(false);
      return;
    }
    const n = ++seq.current;
    const t = window.setTimeout(async () => {
      try {
        const res = await api<{ suggestions: Suggestion[] }>('POST', '/v1/address/autocomplete', { query: q, session: session.current, part });
        if (n !== seq.current) return;
        setSuggestions(res.suggestions);
        setActive(-1);
        setOpen(res.suggestions.length > 0 && document.activeElement === inputRef.current);
        setError(null);
      } catch (err) {
        if (n === seq.current) setError((err as Error).message);
      }
    }, 250);
    return () => window.clearTimeout(t);
  }, [value, part]);

  // Follow the box as the page scrolls, and keep the list above the phone's
  // keyboard: iOS keeps the layout viewport full height with the keyboard
  // up, so the room below the box is measured from the visual viewport. The
  // list's own scrolling is ignored (it doesn't move the box).
  useLayoutEffect(() => {
    if (!open) return;
    const place = (e?: Event) => {
      if (e?.target instanceof Node && menuRef.current?.contains(e.target)) return;
      const input = inputRef.current;
      if (!input) return;
      const vv = window.visualViewport;
      setRect(input.getBoundingClientRect());
      setViewBottom(vv ? vv.offsetTop + vv.height : window.innerHeight);
    };
    place();
    const vv = window.visualViewport;
    window.addEventListener('scroll', place, true);
    window.addEventListener('resize', place);
    vv?.addEventListener('resize', place);
    vv?.addEventListener('scroll', place);
    return () => {
      window.removeEventListener('scroll', place, true);
      window.removeEventListener('resize', place);
      vv?.removeEventListener('resize', place);
      vv?.removeEventListener('scroll', place);
    };
  }, [open]);

  // phones, in the create panel: bring the box up when the keyboard leaves
  // little room for the list under it (a record page pins its row itself)
  useEffect(() => {
    if (!open || !mobile) return;
    const input = inputRef.current;
    const body = input?.closest<HTMLElement>('.create-panel-body');
    if (!input || !body) return;
    const vv = window.visualViewport;
    const bottom = vv ? vv.offsetTop + vv.height : window.innerHeight;
    if (bottom - input.getBoundingClientRect().bottom < 240) {
      body.scrollTop += input.getBoundingClientRect().top - body.getBoundingClientRect().top - 40;
    }
  }, [open, mobile]);

  // Keep the typed text as it is: close the list, stop suggesting until the
  // next keystroke, and commit like Enter would (inline edits save).
  function keepTyped() {
    setOpen(false);
    seq.current++;
    typed.current = false;
    onCommit?.();
  }

  async function pick(s: Suggestion) {
    picking.current = true;
    setOpen(false);
    seq.current++; // drop any answer still on its way
    typed.current = false;
    onChange(s.main);
    try {
      const res = await api<{ address: PlaceAddress }>('POST', '/v1/address/details', { place_id: s.place_id, session: session.current });
      onPick(res.address, s);
      setError(null);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      session.current = newSession(); // a details call ends Google's session
      picking.current = false;
    }
  }

  // the list: suggestions, then the typed text (index suggestions.length)
  const count = suggestions.length + 1;

  function onKey(e: React.KeyboardEvent<HTMLInputElement>) {
    if (open && suggestions.length) {
      if (e.key === 'ArrowDown') { e.preventDefault(); setActive((a) => (a + 1) % count); return; }
      if (e.key === 'ArrowUp') { e.preventDefault(); setActive((a) => (a <= 0 ? count - 1 : a - 1)); return; }
      if (e.key === 'Escape') { e.preventDefault(); e.stopPropagation(); e.nativeEvent.stopImmediatePropagation(); setOpen(false); return; }
      if (e.key === 'Enter' && active >= 0) {
        e.preventDefault();
        e.stopPropagation();
        if (active === suggestions.length) keepTyped();
        else void pick(suggestions[active]);
        return;
      }
    }
    if (e.key === 'Enter' && onCommit) onCommit();
  }

  // Phones: the list sits in the page right under the box and pushes the rest
  // down. Floating over the page it could land on the box itself, hiding the
  // typed text, when iOS moved the page for the keyboard.
  const style: CSSProperties | undefined = !rect ? undefined : mobile
    ? { maxHeight: Math.max(160, Math.min(360, viewBottom - rect.bottom - 12)) }
    : {
      top: rect.bottom + 4,
      left: rect.left,
      width: Math.min(Math.max(rect.width, 280), window.innerWidth - rect.left - 8),
      maxHeight: Math.max(140, Math.min(360, viewBottom - rect.bottom - 12))
    };
  const place = (list: ReactNode) => (mobile ? list : createPortal(list, document.body));

  return (
    <>
      <input
        ref={inputRef}
        value={value}
        autoFocus={autoFocus}
        autoComplete="off"
        onFocus={onFocus}
        onChange={(e) => { typed.current = true; onChange(e.target.value); }}
        onKeyDown={onKey}
        onBlur={() => {
          setOpen(false);
          // leaving by picking a suggestion is not leaving: onPick saves
          if (!picking.current) onBlur?.();
        }}
        role="combobox"
        aria-label={ariaLabel}
        aria-expanded={open}
        aria-autocomplete="list"
      />
      {error && <div className="error-text small">{error}</div>}
      {open && rect && place(
        <div
          ref={menuRef}
          className={`menu select-menu address-menu${mobile ? ' in-page' : ''}`}
          style={style}
          // keep focus in the box so leaving it does not save half an address
          onMouseDown={(e) => { e.preventDefault(); picking.current = true; }}
          onMouseUp={() => { picking.current = false; }}
        >
          <div className="select-options" role="listbox">
            {suggestions.map((s, i) => (
              <button
                key={s.place_id}
                type="button"
                role="option"
                tabIndex={-1}
                aria-selected={i === active}
                className={i === active ? 'active' : ''}
                onMouseEnter={() => setActive(i)}
                onClick={() => void pick(s)}
              >
                <MapPin size={14} aria-hidden />
                <span className="address-option">
                  <span>{s.main}</span>
                  {s.secondary && <span className="muted small">{s.secondary}</span>}
                </span>
              </button>
            ))}
            <button
              type="button"
              role="option"
              tabIndex={-1}
              aria-selected={active === suggestions.length}
              className={`address-typed${active === suggestions.length ? ' active' : ''}`}
              onMouseEnter={() => setActive(suggestions.length)}
              onClick={keepTyped}
            >
              <TextCursorInput size={14} aria-hidden />
              <span className="address-option">
                <span>Use “{value.trim()}”</span>
                <span className="muted small">Keep what you typed</span>
              </span>
            </button>
          </div>
          <div className="address-credit muted small">Suggestions from Google</div>
        </div>
      )}
    </>
  );
}

// ---- a whole address as one block of text (the record page's copy button) ----

// Province and state names to their postal codes (Canada and the US). A value
// that is already a code, or a name not listed, stays as written.
const REGION_CODES: Record<string, string> = {
  alberta: 'AB', 'british columbia': 'BC', manitoba: 'MB', 'new brunswick': 'NB',
  'newfoundland and labrador': 'NL', newfoundland: 'NL', 'nova scotia': 'NS', ontario: 'ON',
  'prince edward island': 'PE', quebec: 'QC', québec: 'QC', saskatchewan: 'SK',
  'northwest territories': 'NT', nunavut: 'NU', yukon: 'YT',
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR', california: 'CA', colorado: 'CO',
  connecticut: 'CT', delaware: 'DE', 'district of columbia': 'DC', florida: 'FL', georgia: 'GA',
  hawaii: 'HI', idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS', kentucky: 'KY',
  louisiana: 'LA', maine: 'ME', maryland: 'MD', massachusetts: 'MA', michigan: 'MI', minnesota: 'MN',
  mississippi: 'MS', missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV', 'new hampshire': 'NH',
  'new jersey': 'NJ', 'new mexico': 'NM', 'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND',
  ohio: 'OH', oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI',
  'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX', utah: 'UT', vermont: 'VT',
  virginia: 'VA', washington: 'WA', 'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
  'puerto rico': 'PR'
};

// Street types to their short forms; only the street's last type word is
// shortened ("Avenue Road" becomes "Avenue Rd.").
const STREET_TYPES: Record<string, string> = {
  avenue: 'Ave.', boulevard: 'Blvd.', circle: 'Cir.', court: 'Ct.', crescent: 'Cres.', drive: 'Dr.',
  expressway: 'Expy.', freeway: 'Fwy.', gardens: 'Gdns.', heights: 'Hts.', highway: 'Hwy.', lane: 'Ln.',
  parkway: 'Pkwy.', place: 'Pl.', road: 'Rd.', square: 'Sq.', street: 'St.', terrace: 'Terr.'
};
const DIRECTIONS = new Set(['north', 'south', 'east', 'west', 'n', 's', 'e', 'w', 'ne', 'nw', 'se', 'sw']);

function shortStreet(street: string): string {
  const words = street.split(/\s+/);
  for (let i = words.length - 1; i > 0; i--) {
    const w = words[i].toLowerCase().replace(/[.,]$/, '');
    if (STREET_TYPES[w]) {
      words[i] = STREET_TYPES[w];
      break;
    }
    if (!DIRECTIONS.has(w)) break;
  }
  return words.join(' ');
}

// "unit 607" -> "Unit 607"; a bare number ("607", "#607") -> "Unit 607"
function unitText(s: string): string {
  if (/^#?\s*\d+[a-z]?$/i.test(s)) return `Unit ${s.replace(/^#\s*/, '')}`;
  return s.charAt(0).toUpperCase() + s.slice(1);
}

// The street line and the city line of a group's address.
export function addressLines(group: AddressGroup, read: (property: string) => string) {
  const part = (k: GroupPart) => (group[k] ? read(group[k]!).trim() : '');
  const street1 = part('street_1');
  const street2 = part('street_2');
  const province = part('province');
  return {
    street: [street1 && shortStreet(street1), street2 && unitText(street2)].filter(Boolean).join(' '),
    city: [part('city'), REGION_CODES[province.toLowerCase()] ?? province, part('postal_code').toUpperCase(), part('country')].filter(Boolean).join(', '),
    county: part('county')
  };
}

// The group's address in two lines, e.g.
//   51 Trolley Cres. Unit 607
//   Toronto, ON, M5A 0E9, Canada
// Empty parts are skipped. County is left out (it is not part of a mailing address).
export function addressText(group: AddressGroup, read: (property: string) => string): string {
  const l = addressLines(group, read);
  return [l.street, l.city].filter(Boolean).join('\n');
}

// The address on one line (table cells).
export function addressLine(group: AddressGroup, read: (property: string) => string): string {
  const l = addressLines(group, read);
  return [l.street, l.city].filter(Boolean).join(', ');
}
