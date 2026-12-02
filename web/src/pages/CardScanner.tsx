import { useCallback, useEffect, useId, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Camera, Check, Crop, IdCard, ImagePlus, Keyboard, Loader2, RotateCcw, X } from 'lucide-react';
import { api, ApiError, getSchema, type Property } from '../lib/api';
import { useApp } from '../lib/app-context';
import { uploadFile } from '../lib/files';
import { useIsMobile } from '../lib/use-mobile';
import { useLockPageScroll } from '../lib/pin-editor';
import { forOcr, insetQuad, loadPhoto, straighten, toBase64, toBlob, type Point, type Quad } from '../lib/card-image';
import { APP_PHONE, PropertyInput } from '../components/ui';
import { MultiValueEditor } from '../components/MultiValueField';
import { decodeEntries, encodeEntries, type MultiEntry } from '../lib/multi-values';
import { Select } from '../components/Select';
import { DatePicker } from '../components/DatePicker';
import '../scanner.css';
import { TextArea } from '../lib/snippets';

// Business card scanner (/scan). Take or pick a photo and the API reads it
// (api/src/card-scan.ts). With Claude (an admin added a key in Settings →
// Card scanner) the photo goes as taken, Claude also says where the card's
// corners are, and the page straightens the card from them for the contact's
// card photo. With Tesseract the person drags the corners first, since
// Tesseract needs the card straightened to read it. Either way the corners
// can be adjusted on the review screen (hover the photo, or the button on
// phones), which only re-crops the saved photo. The person
// checks what was read, picks an existing contact or company when one
// matches, and saves. Trade Show Mode also records the contact at an event
// with a follow-up priority, and stays on between scans (kept in this
// browser) so a stack of cards goes quickly.

// a contact property the tenant has the scanner read too (Settings > Card scanner)
interface ExtraField { property: string; label: string; hint: string }

interface Setup {
  reader: 'tesseract' | 'claude' | 'none';
  extra_fields: ExtraField[];
  events: { id: string; name: string | null; start_at: string | null; trade_show: boolean }[];
  can_create_contacts: boolean;
  can_create_events: boolean;
}

interface CardFields {
  first_name: string; last_name: string; job_title: string; department: string; company: string; email: string; phone: string; phone_label?: string;
  other_phones: { label: string; number: string }[]; website: string; linkedin_url: string;
  address_street_1: string; address_street_2: string; address_city: string; address_province: string; address_postalcode: string; address_country: string;
  other_text: string; is_business_card: boolean;
  // the extra fields as read, keyed by property api_name
  extra?: Record<string, string>;
}

interface ContactMatch { id: string; name: string | null; email: string | null; job_title: string | null; company: string | null; why: 'email' | 'name' }
interface CompanyMatch { id: string; name: string | null; domain: string | null; why: 'domain' | 'name' }
interface Matches { contacts: ContactMatch[]; companies: CompanyMatch[] }

type Priority = 'hot' | 'warm' | 'cold';
interface TradeShow { on: boolean; eventId: string; newEvent: string; priority: Priority }

type Step =
  | { kind: 'capture' }
  | { kind: 'crop'; photo: HTMLCanvasElement; url: string; quad: Quad }
  | { kind: 'reading'; cardUrl: string }
  // photo, photoUrl and quad: the photo as taken and where the card is in
  // it, for adjusting the corners; fileId: the upload the card was read from
  | { kind: 'review'; cardUrl: string | null; fileId: string | null; scanId: string | null; photo: HTMLCanvasElement | null; photoUrl: string | null; quad: Quad | null };

// Claude's corners sit on the card's edges, sometimes a hair inside; the
// crop goes this much further out (a share of the card's size on each side)
// so the card's real edges show. Corners the person drags are used as placed.
const CLAUDE_CROP_MARGIN = 0.04;
function withMargin(quad: Quad, p: HTMLCanvasElement, margin = CLAUDE_CROP_MARGIN): Quad {
  const cx = quad.reduce((sum, q) => sum + q.x, 0) / 4;
  const cy = quad.reduce((sum, q) => sum + q.y, 0) / 4;
  const k = 1 + 2 * margin;
  return quad.map((q) => ({
    x: Math.min(p.width, Math.max(0, cx + (q.x - cx) * k)),
    y: Math.min(p.height, Math.max(0, cy + (q.y - cy) * k))
  })) as Quad;
}

const wholePhoto = (p: HTMLCanvasElement): Quad => [{ x: 0, y: 0 }, { x: p.width, y: 0 }, { x: p.width, y: p.height }, { x: 0, y: p.height }];
const cardFileName = () => `business-card-${new Date().toISOString().slice(0, 10)}.jpg`;
const uploadCanvas = async (c: HTMLCanvasElement) => uploadFile(new File([await toBlob(c)], cardFileName(), { type: 'image/jpeg' }), null);

// the contact fields on the review form, in order
const FIELDS: { key: keyof CardFields; label: string; wide?: boolean }[] = [
  { key: 'first_name', label: 'First name' },
  { key: 'last_name', label: 'Last name' },
  { key: 'job_title', label: 'Title', wide: true },
  { key: 'company', label: 'Company', wide: true },
  { key: 'email', label: 'Email', wide: true },
  { key: 'phone', label: 'Phone', wide: true },
  { key: 'address_street_1', label: 'Street', wide: true },
  { key: 'address_city', label: 'City' },
  { key: 'address_province', label: 'State/Province' },
  { key: 'address_postalcode', label: 'Zip/Postal code' },
  { key: 'address_country', label: 'Country' }
];
type Form = Record<string, string>;
const EMPTY_FORM: Form = Object.fromEntries(FIELDS.map((f) => [f.key, '']));

// What the card gave for a dropdown as one of its choices (api value or
// label, any case); '' when it offers none of them.
function matchOption(prop: Property, read: string): string {
  const v = read.trim().toLowerCase();
  if (!v) return '';
  const hit = (prop.dropdown_options ?? []).find((o) => o.record_status === 'active' && (o.api_value.toLowerCase() === v || o.label.toLowerCase() === v));
  return hit?.api_value ?? '';
}

// A card's label for a number as a phone label (as api/src/card-scan.ts
// phoneLabel): Mobile -> cell, Office -> work, others kept as written.
function phoneLabel(label: string): string | undefined {
  const l = label.trim().replace(/\s+/g, ' ').slice(0, 40);
  if (!l) return undefined;
  const k = l.toLowerCase();
  if (/^(mobile|mob|cell|cellular|m|c)$/.test(k)) return 'cell';
  if (/^(office|work|direct|direct line|business|o|w|d|p|t|tel|telephone|phone|main)$/.test(k)) return 'work';
  if (k === 'landline') return 'landline';
  if (/^(home|h)$/.test(k)) return 'Home';
  return l;
}

// The card's numbers as the Phone list the review form edits: the main one
// first, then the others with their labels.
function cardPhones(fields: CardFields): string {
  const list: MultiEntry[] = [];
  if (fields.phone?.trim()) {
    const label = phoneLabel(fields.phone_label ?? '');
    list.push(label ? { value: fields.phone.trim(), label } : { value: fields.phone.trim() });
  }
  for (const o of fields.other_phones ?? []) {
    if (!o.number?.trim() || list.some((e) => e.value === o.number.trim())) continue;
    const label = phoneLabel(o.label ?? '');
    list.push(label ? { value: o.number.trim(), label } : { value: o.number.trim() });
  }
  return encodeEntries(list);
}

const PRIORITIES: { value: Priority; label: string }[] = [
  { value: 'hot', label: 'Hot' },
  { value: 'warm', label: 'Warm' },
  { value: 'cold', label: 'Cold' }
];

const PREFS_KEY = 'pcrm.cardScanner';
function loadPrefs(): TradeShow {
  try {
    const p = JSON.parse(localStorage.getItem(PREFS_KEY) ?? '{}');
    return { on: p.on === true, eventId: typeof p.eventId === 'string' ? p.eventId : '', newEvent: '', priority: ['hot', 'warm', 'cold'].includes(p.priority) ? p.priority : 'warm' };
  } catch {
    return { on: false, eventId: '', newEvent: '', priority: 'warm' };
  }
}
function savePrefs(t: TradeShow) {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify({ on: t.on, eventId: t.eventId, priority: t.priority }));
  } catch {
    // private windows: the settings just are not remembered
  }
}

const NEW_EVENT = '__new';
const isTouch = () => typeof window !== 'undefined' && window.matchMedia('(pointer: coarse)').matches;

export function CardScanner() {
  const { toast } = useApp();
  const mobile = useIsMobile();
  const [setup, setSetup] = useState<Setup | null>(null);
  const [props, setProps] = useState<Map<string, Property>>(new Map());
  const [step, setStep] = useState<Step>({ kind: 'capture' });
  const [error, setError] = useState<string | null>(null);
  const [trade, setTrade] = useState<TradeShow>(loadPrefs);
  const [recent, setRecent] = useState<{ id: string; name: string; company: string; created: boolean }[]>([]);
  const [webcam, setWebcam] = useState(false);

  const loadSetup = useCallback(() => api<Setup>('GET', '/v1/card-scans/setup').then(setSetup).catch((err) => setError((err as Error).message)), []);
  useEffect(() => {
    loadSetup();
    getSchema('contacts').then((s) => setProps(new Map(s.properties.map((p) => [p.api_name, p])))).catch(() => undefined);
  }, [loadSetup]);
  useEffect(() => savePrefs(trade), [trade]);
  // an event that is gone (archived, or not visible) is dropped from the saved choice
  useEffect(() => {
    if (setup && trade.eventId && trade.eventId !== NEW_EVENT && !setup.events.some((e) => e.id === trade.eventId)) setTrade((t) => ({ ...t, eventId: '' }));
  }, [setup]); // eslint-disable-line react-hooks/exhaustive-deps

  // ---- review state ----
  const [form, setForm] = useState<Form>(EMPTY_FORM);
  // the extra fields (Settings > Card scanner), by property api_name
  const [extra, setExtra] = useState<Form>({});
  const [read, setRead] = useState<CardFields | null>(null);
  const [matches, setMatches] = useState<Matches>({ contacts: [], companies: [] });
  const [domain, setDomain] = useState<string | null>(null);
  const [contactChoice, setContactChoice] = useState<string>('new');
  const [companyChoice, setCompanyChoice] = useState<string>('new');
  const [priority, setPriority] = useState<Priority>(trade.priority);
  const [followUp, setFollowUp] = useState('');
  const [note, setNote] = useState('');
  const [saving, setSaving] = useState(false);
  // a card with several people (two partners on one card): who is being
  // reviewed (n of total) and who comes after, each saved as their own contact
  type People = { queue: CardFields[]; n: number; total: number };
  const ONE: People = { queue: [], n: 1, total: 1 };
  const [people, setPeople] = useState<People>(ONE);
  const peopleOf = (more: CardFields[] | undefined): People => ({ queue: more ?? [], n: 1, total: 1 + (more?.length ?? 0) });
  // the corners being dragged on the review screen (null: not adjusting)
  const [adjusting, setAdjusting] = useState<Quad | null>(null);
  // the file saved on the contact: the straightened card, uploaded while the
  // person reviews (falls back to the photo the card was read from)
  const cardFile = useRef<Promise<string | null> | null>(null);

  // emails are unique: a contact already using this one can only be updated
  const emailMatch = matches.contacts.find((c) => c.why === 'email' && (c.email ?? '').toLowerCase() === form.email.trim().toLowerCase());
  const emailTaken = !!form.email.trim() && !!emailMatch;
  useEffect(() => {
    if (emailMatch && contactChoice === 'new') setContactChoice(emailMatch.id);
  }, [emailMatch?.id, contactChoice]); // eslint-disable-line react-hooks/exhaustive-deps

  type Pic = { photo: HTMLCanvasElement; photoUrl: string; quad: Quad };
  const startReview = (fields: CardFields | null, m: Matches, d: string | null, cardUrl: string | null, fileId: string | null, scanId: string | null = null, pic: Pic | null = null, who: People = ONE) => {
    setPeople(who);
    const f: Form = { ...EMPTY_FORM };
    if (fields) for (const { key } of FIELDS) f[key] = String(fields[key] ?? '');
    if (fields) f.phone = cardPhones(fields);
    setForm(f);
    const x: Form = {};
    for (const { property } of setup?.extra_fields ?? []) {
      const prop = props.get(property);
      const v = fields?.extra?.[property] ?? '';
      x[property] = prop?.type === 'dropdown' ? matchOption(prop, v) : v;
    }
    setExtra(x);
    setRead(fields);
    setMatches(m);
    setDomain(d);
    // a contact with the same email is almost surely the same person; a same-name one may not be
    setContactChoice(m.contacts.find((c) => c.why === 'email')?.id ?? 'new');
    setCompanyChoice(m.companies[0]?.id ?? (f.company ? 'new' : 'none'));
    setPriority(trade.priority);
    setFollowUp('');
    setNote('');
    setAdjusting(null);
    if (!fileId) cardFile.current = null;
    setStep({ kind: 'review', cardUrl, fileId, scanId, photo: pic?.photo ?? null, photoUrl: pic?.photoUrl ?? null, quad: pic?.quad ?? null });
  };

  // ---- capture ----
  const takeInput = useRef<HTMLInputElement>(null);
  const pickInput = useRef<HTMLInputElement>(null);

  // Claude reads photos as taken and says where the card is, so it skips the
  // corners step; Tesseract needs the card cut out and straightened first.
  const readerRef = useRef(setup?.reader);
  readerRef.current = setup?.reader;
  const claudeRef = useRef<(photo: HTMLCanvasElement, url: string) => Promise<void>>(async () => undefined);

  const openPhoto = useCallback(async (file: Blob) => {
    setError(null);
    try {
      const photo = await loadPhoto(file);
      const url = photo.toDataURL('image/jpeg', 0.85);
      if (readerRef.current === 'claude') {
        await claudeRef.current(photo, url);
        return;
      }
      setStep({ kind: 'crop', photo, url, quad: insetQuad(photo.width, photo.height) });
    } catch (err) {
      setError((err as Error).message);
    }
  }, []);

  // paste a photo anywhere on the capture screen (desktop)
  useEffect(() => {
    if (step.kind !== 'capture') return;
    const onPaste = (e: ClipboardEvent) => {
      const item = [...(e.clipboardData?.items ?? [])].find((i) => i.type.startsWith('image/'));
      const file = item?.getAsFile();
      if (file) {
        e.preventDefault();
        openPhoto(file);
      }
    };
    window.addEventListener('paste', onPaste);
    return () => window.removeEventListener('paste', onPaste);
  }, [step.kind, openPhoto]);

  function takePhoto() {
    // phones open their camera from the file input; desktops use the webcam
    if (isTouch() || !navigator.mediaDevices?.getUserMedia) takeInput.current?.click();
    else setWebcam(true);
  }

  // ---- read ----
  // Claude: the photo as taken goes up and is read; Claude's corners (as
  // fractions of the photo) straighten the card for the contact's photo.
  async function readWithClaude(photo: HTMLCanvasElement, url: string) {
    setError(null);
    setStep({ kind: 'reading', cardUrl: url });
    let fileId: string | null = null;
    try {
      fileId = await uploadCanvas(photo);
      const readFrom = fileId;
      const r = await api<{ scan_id: string; fields: CardFields; more_people?: CardFields[]; corners: Point[] | null; company_domain: string | null; matches: Matches }>('POST', '/v1/card-scans/read', { file_id: fileId });
      if (!r.fields.is_business_card) setError("That doesn't look like a business card. Fill in what you can, or retake the photo.");
      if (r.corners?.length === 4) {
        const quad = withMargin(r.corners.map((c) => ({ x: c.x * photo.width, y: c.y * photo.height })) as Quad, photo);
        const card = straighten(photo, quad);
        cardFile.current = uploadCanvas(card).catch(() => readFrom);
        startReview(r.fields, r.matches, r.company_domain, card.toDataURL('image/jpeg', 0.85), fileId, r.scan_id, { photo, photoUrl: url, quad }, peopleOf(r.more_people));
      } else {
        cardFile.current = Promise.resolve(fileId);
        startReview(r.fields, r.matches, r.company_domain, url, fileId, r.scan_id, { photo, photoUrl: url, quad: wholePhoto(photo) }, peopleOf(r.more_people));
      }
    } catch (err) {
      setError(`${(err as Error).message}${fileId ? ' Type the details in below.' : ''}`);
      if (fileId) {
        cardFile.current = Promise.resolve(fileId);
        startReview(null, { contacts: [], companies: [] }, null, url, fileId, null, { photo, photoUrl: url, quad: wholePhoto(photo) });
      } else {
        setStep({ kind: 'capture' });
      }
    }
  }
  claudeRef.current = readWithClaude;

  // Tesseract (and no reader): the card straightened from the dragged corners goes up and is read.
  async function readCard(s: Extract<Step, { kind: 'crop' }>) {
    setError(null);
    const card = straighten(s.photo, s.quad);
    const cardUrl = card.toDataURL('image/jpeg', 0.85);
    setStep({ kind: 'reading', cardUrl });
    let fileId: string | null = null;
    try {
      const blob = await toBlob(card);
      fileId = await uploadFile(new File([blob], cardFileName(), { type: 'image/jpeg' }), null);
      cardFile.current = Promise.resolve(fileId);
      const pic = { photo: s.photo, photoUrl: s.url, quad: s.quad };
      if (setup?.reader === 'none') {
        startReview(null, { contacts: [], companies: [] }, null, cardUrl, fileId, null, pic);
        return;
      }
      const r = await api<{ scan_id: string; fields: CardFields; more_people?: CardFields[]; company_domain: string | null; matches: Matches }>('POST', '/v1/card-scans/read', {
        file_id: fileId,
        ...(setup?.reader === 'tesseract' ? { ocr_image: await toBase64(forOcr(card)) } : {})
      });
      if (!r.fields.is_business_card) setError("That doesn't look like a business card. Fill in what you can, or retake the photo.");
      startReview(r.fields, r.matches, r.company_domain, cardUrl, fileId, r.scan_id, pic, peopleOf(r.more_people));
    } catch (err) {
      setError(`${(err as Error).message}${fileId ? ' Type the details in below.' : ''}`);
      if (fileId) startReview(null, { contacts: [], companies: [] }, null, cardUrl, fileId, null, { photo: s.photo, photoUrl: s.url, quad: s.quad });
      else setStep(s);
    }
  }

  // new corners on the review screen: the saved photo is cut again (the card is not read again)
  function applyCorners(s: Extract<Step, { kind: 'review' }>, quad: Quad) {
    if (!s.photo) return;
    const card = straighten(s.photo, quad);
    const fallback = s.fileId;
    cardFile.current = uploadCanvas(card).catch(() => fallback);
    setStep({ ...s, cardUrl: card.toDataURL('image/jpeg', 0.85), quad });
    setAdjusting(null);
  }

  // matches again after the details change
  const firstMatch = useRef(true);
  useEffect(() => {
    if (step.kind !== 'review') return;
    if (firstMatch.current) {
      firstMatch.current = false;
      return;
    }
    const t = window.setTimeout(() => {
      api<{ company_domain: string | null; matches: Matches }>('POST', '/v1/card-scans/match', {
        email: form.email, first_name: form.first_name, last_name: form.last_name, company: form.company, website: read?.website ?? ''
      }).then((r) => {
        setMatches(r.matches);
        setDomain(r.company_domain);
        setContactChoice((cur) => (cur === 'new' || r.matches.contacts.some((c) => c.id === cur) ? cur : 'new'));
        setCompanyChoice((cur) => (['new', 'none'].includes(cur) || r.matches.companies.some((c) => c.id === cur) ? cur : r.matches.companies[0]?.id ?? 'new'));
      }).catch(() => undefined);
    }, 600);
    return () => window.clearTimeout(t);
  }, [form.email, form.first_name, form.last_name, form.company]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (step.kind !== 'review') firstMatch.current = true;
  }, [step.kind]);

  // ---- save ----
  // the next person on the same card: same photo and scan, their own details,
  // matches looked up now (so a company the last save created is found)
  async function nextPerson(s: Extract<Step, { kind: 'review' }>) {
    const [next, ...rest] = people.queue;
    if (!next) {
      setStep({ kind: 'capture' });
      return;
    }
    let m: Matches = { contacts: [], companies: [] };
    let d: string | null = null;
    try {
      const r = await api<{ company_domain: string | null; matches: Matches }>('POST', '/v1/card-scans/match', {
        email: next.email, first_name: next.first_name, last_name: next.last_name, company: next.company, website: next.website
      });
      m = r.matches;
      d = r.company_domain;
    } catch {
      // no matches shown; the person can still be saved
    }
    const pic = s.photo && s.photoUrl ? { photo: s.photo, photoUrl: s.photoUrl, quad: s.quad ?? wholePhoto(s.photo) } : null;
    startReview(next, m, d, s.cardUrl, s.fileId, s.scanId, pic, { queue: rest, n: people.n + 1, total: people.total });
  }

  async function save(s: Extract<Step, { kind: 'review' }>) {
    setSaving(true);
    setError(null);
    const eventOn = trade.on && (trade.eventId === NEW_EVENT ? trade.newEvent.trim() : trade.eventId);
    try {
      const r = await api<{ contact_id: string; created: boolean; event_id: string | null }>('POST', '/v1/card-scans/save', {
        scan_id: s.scanId,
        file_id: (await cardFile.current) ?? s.fileId,
        contact_id: contactChoice === 'new' ? null : contactChoice,
        // phone: the list as edited (main number first, labels kept)
        contact: { ...form, phone: decodeEntries(form.phone), extra },
        company: companyChoice === 'none' ? null : companyChoice === 'new' ? { name: form.company, domain } : { id: companyChoice },
        event: eventOn ? (trade.eventId === NEW_EVENT ? { name: trade.newEvent.trim() } : { id: trade.eventId }) : null,
        priority: eventOn ? priority : null,
        follow_up_date: eventOn ? followUp || null : null,
        note: note.trim() || null
      });
      const name = [form.first_name, form.last_name].filter(Boolean).join(' ') || form.email || 'Contact';
      setRecent((list) => [{ id: r.contact_id, name, company: form.company, created: r.created }, ...list].slice(0, 20));
      toast(r.created ? `${name} added` : `${name} updated`);
      if (trade.eventId === NEW_EVENT && r.event_id) {
        setTrade((t) => ({ ...t, eventId: r.event_id!, newEvent: '' }));
        loadSetup();
      }
      if (people.queue.length) await nextPerson(s);
      else setStep({ kind: 'capture' });
    } catch (err) {
      if (err instanceof ApiError && err.code === 'contact_exists') {
        const id = (err.details as { contact_id?: string } | undefined)?.contact_id;
        if (id) {
          setMatches((m) => (m.contacts.some((c) => c.id === id) ? m : { ...m, contacts: [{ id, name: null, email: form.email, job_title: null, company: null, why: 'email' }, ...m.contacts] }));
          setContactChoice(id);
        }
      }
      setError((err as Error).message);
    } finally {
      setSaving(false);
    }
  }

  // ---- render ----
  if (setup && !setup.can_create_contacts) {
    return (
      <Shell>
        <div className="callout">You can't add contacts, so the card scanner is not available to you. Ask an admin for access.</div>
      </Shell>
    );
  }

  return (
    <Shell>
      {error && step.kind !== 'review' && <div className="error" role="alert">{error}</div>}

      {step.kind === 'capture' && (
        <>
          <TradeShowBar setup={setup} trade={trade} setTrade={setTrade} />
          <div
            className="scan-drop"
            onDragOver={(e) => e.preventDefault()}
            onDrop={(e) => {
              e.preventDefault();
              const file = [...e.dataTransfer.files].find((f) => f.type.startsWith('image/'));
              if (file) openPhoto(file);
            }}
          >
            <IdCard size={40} strokeWidth={1.25} className="scan-drop-icon" aria-hidden />
            <p className="scan-drop-title">Scan a business card</p>
            <p className="muted">{mobile ? 'Lay the card flat on a darker surface, fill the frame, and avoid glare.' : 'Take a photo, choose one, drop it here, or paste it.'}</p>
            <div className="scan-drop-actions">
              <button className="btn primary big" onClick={takePhoto}><Camera size={18} /> Take photo</button>
              <button className="btn big" onClick={() => pickInput.current?.click()}><ImagePlus size={18} /> Choose photo</button>
            </div>
            <button className="btn ghost small" onClick={() => startReview(null, { contacts: [], companies: [] }, null, null, null)}>
              <Keyboard size={14} /> Type it in instead
            </button>
            {setup?.reader === 'none' && <p className="muted scan-note">Card reading is off on this server, so you'll type the details in after the photo.</p>}
          </div>
          {recent.length > 0 && (
            <section className="scan-recent">
              <h2>Scanned just now</h2>
              <ul>
                {recent.map((r, i) => (
                  <li key={`${r.id}-${i}`}>
                    <Link to={`/objects/contacts/${r.id}`}>{r.name}</Link>
                    {r.company && <span className="muted"> · {r.company}</span>}
                    <span className="scan-recent-tag">{r.created ? 'added' : 'updated'}</span>
                  </li>
                ))}
              </ul>
            </section>
          )}
        </>
      )}

      {step.kind === 'crop' && (
        <div className="scan-crop">
          <p className="muted">Drag the corners onto the card's corners, then read it.</p>
          <CornerEditor url={step.url} width={step.photo.width} height={step.photo.height} quad={step.quad} onChange={(quad) => setStep({ ...step, quad })} />
          <div className="scan-actions">
            <button className="btn" onClick={() => setStep({ kind: 'capture' })}><RotateCcw size={16} /> Retake</button>
            <button className="btn primary" onClick={() => readCard(step)}><Check size={16} /> {setup?.reader === 'none' ? 'Use this' : 'Read card'}</button>
          </div>
        </div>
      )}

      {step.kind === 'reading' && (
        <div className="scan-reading">
          <img src={step.cardUrl} alt="The card, straightened" />
          <p><Loader2 size={16} className="spin" aria-hidden /> Reading the card…</p>
        </div>
      )}

      {step.kind === 'review' && (
        <div className="scan-review">
          <div className="scan-review-card">
            {adjusting && step.photo && step.photoUrl ? (
              <div className="scan-adjusting">
                <p className="muted">Drag the corners onto the card's corners. This only changes the saved photo.</p>
                <CornerEditor url={step.photoUrl} width={step.photo.width} height={step.photo.height} quad={adjusting} onChange={setAdjusting} />
                <div className="scan-actions">
                  <button className="btn" onClick={() => setAdjusting(null)}>Cancel</button>
                  <button className="btn primary" onClick={() => applyCorners(step, adjusting)}><Check size={16} /> Done</button>
                </div>
              </div>
            ) : (
              <div className="scan-card-photo">
                {step.cardUrl ? <img src={step.cardUrl} alt="The card" /> : <div className="scan-no-photo">No photo</div>}
                {step.cardUrl && (
                  <div className="scan-photo-actions">
                    {/* a new photo replaces this one; cancelling the camera keeps the review as it is */}
                    <button className="btn small" onClick={() => { setError(null); takePhoto(); }}>
                      <Camera size={14} /> Retake
                    </button>
                    {step.photo && (
                      <button className="btn small" onClick={() => setAdjusting(step.quad ?? wholePhoto(step.photo!))}>
                        <Crop size={14} /> Adjust corners
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
            {read && <Extras read={read} />}
          </div>
          <div className="scan-review-form">
            {people.total > 1 && (
              <div className="callout scan-people" role="status">
                <b>Person {people.n} of {people.total} on this card.</b>{' '}
                {people.queue.length
                  ? <>Each is saved as their own contact. {personName(people.queue[0])} is next.</>
                  : 'The last one on this card.'}
              </div>
            )}
            <div className="scan-fields">
              {FIELDS.map(({ key, label, wide }) => {
                const prop = key === 'company' ? undefined : props.get(key);
                const value = form[key] ?? '';
                const onChange = (v: string) => setForm((f) => ({ ...f, [key]: v }));
                return (
                  <label key={key} className={`field${wide ? ' wide' : ''}`}>
                    <span>{label}</span>
                    {key === 'phone' && prop
                      ? <div className="scan-phone"><MultiValueEditor key={`${key}-${step.fileId}`} type="phone" value={value} onChange={onChange} phoneSource={APP_PHONE} /></div>
                      : key === 'email'
                        // one address: it is matched to existing contacts as it is typed
                        ? <input type="text" inputMode="email" autoCapitalize="none" value={value} onChange={(e) => onChange(e.target.value)} />
                        : prop ? <PropertyInput key={`${key}-${step.fileId}`} property={prop} value={value} onChange={onChange} /> : <input value={value} onChange={(e) => onChange(e.target.value)} />}
                  </label>
                );
              })}
              {(setup?.extra_fields ?? []).map(({ property, label }) => {
                const prop = props.get(property);
                if (!prop) return null;
                const value = extra[property] ?? '';
                // a dropdown value the card gave that is not one of its choices
                const unmatched = prop.type === 'dropdown' && !value ? read?.extra?.[property]?.trim() : '';
                return (
                  <label key={`extra-${property}`} className="field wide">
                    <span>{label}</span>
                    <PropertyInput key={`${property}-${step.fileId}`} property={prop} value={value} onChange={(v) => setExtra((x) => ({ ...x, [property]: v }))} />
                    {unmatched && <small className="muted">The card says “{unmatched}”, which is not a choice here.</small>}
                  </label>
                );
              })}
            </div>

            <div className="scan-review-side">
            {matches.contacts.length > 0 && (
              <Choice
                title="Already in the CRM?"
                value={contactChoice}
                onChange={setContactChoice}
                options={[
                  ...matches.contacts.map((c) => ({
                    value: c.id,
                    label: <>Update <b>{c.name || c.email || 'this contact'}</b>{c.company ? ` · ${c.company}` : ''}</>,
                    hint: `${c.why === 'email' ? 'Same email' : 'Same name'}. Only empty fields are filled in; the card photo is added.`
                  })),
                  emailTaken
                    ? { value: 'new', label: 'Add as a new contact', hint: 'A contact with this email already exists, and emails are unique. Change the email to add a new contact.', disabled: true }
                    : { value: 'new', label: 'Add as a new contact' }
                ]}
              />
            )}

            {(form.company || matches.companies.length > 0) && (
              <Choice
                title="Company"
                value={companyChoice}
                onChange={setCompanyChoice}
                options={[
                  ...matches.companies.map((c) => ({ value: c.id, label: <>Associate with <b>{c.name}</b>{c.domain ? ` · ${c.domain}` : ''}</>, hint: c.why === 'domain' ? 'Same web domain' : 'Same name' })),
                  ...(form.company ? [{ value: 'new', label: <>New company: <b>{form.company}</b>{domain ? ` · ${domain}` : ''}</> }] : []),
                  { value: 'none', label: "Don't associate a company" }
                ]}
              />
            )}

            {trade.on && (trade.eventId === NEW_EVENT ? trade.newEvent.trim() : trade.eventId) ? (
              <section className="scan-followup">
                <h3>Follow-up · {trade.eventId === NEW_EVENT ? trade.newEvent : setup?.events.find((e) => e.id === trade.eventId)?.name}</h3>
                <Segmented value={priority} onChange={setPriority} options={PRIORITIES} label="Priority" />
                <label className="field">
                  <span>Follow up by</span>
                  <DatePicker value={followUp} onChange={setFollowUp} ariaLabel="Follow up by" />
                </label>
                <label className="field">
                  <span>Notes</span>
                  <TextArea rows={3} value={note} onChange={(e) => setNote(e.target.value)} placeholder="What you talked about, what to send them" />
                </label>
              </section>
            ) : (
              <label className="field">
                <span>Note</span>
                <TextArea rows={2} value={note} onChange={(e) => setNote(e.target.value)} placeholder="Where you met, what to follow up on" />
              </label>
            )}

            {error && <div className="error" role="alert">{error}</div>}
            <div className="scan-actions sticky">
              <button className="btn" disabled={saving} onClick={() => { setError(null); setPeople(ONE); setStep({ kind: 'capture' }); }}><X size={16} /> Discard</button>
              {people.queue.length > 0 && (
                <button className="btn" disabled={saving} onClick={() => { setError(null); void nextPerson(step); }}>Skip to {personName(people.queue[0])}</button>
              )}
              <button
                className="btn primary"
                disabled={saving || !(form.first_name.trim() || form.last_name.trim() || form.email.trim() || contactChoice !== 'new')}
                onClick={() => save(step)}
              >
                {saving ? 'Saving…' : contactChoice === 'new' ? 'Save contact' : 'Update contact'}
              </button>
            </div>
            </div>
          </div>
        </div>
      )}

      {/* outside the capture screen so Retake on the review screen can open the camera too */}
      <input ref={takeInput} type="file" accept="image/*" capture="environment" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) openPhoto(f); }} />
      <input ref={pickInput} type="file" accept="image/*" hidden onChange={(e) => { const f = e.target.files?.[0]; e.target.value = ''; if (f) openPhoto(f); }} />
      {webcam && <Webcam onClose={() => setWebcam(false)} onPhoto={(blob) => { setWebcam(false); openPhoto(blob); }} />}
    </Shell>
  );
}

const personName = (f: CardFields) => [f.first_name, f.last_name].filter(Boolean).join(' ') || f.email || 'the next person';

function Shell({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="page scan-page">
        <header className="scan-head">
          <h1 className="page-title">Card scanner</h1>
        </header>
        {children}
      </div>
    </>
  );
}

function TradeShowBar({ setup, trade, setTrade }: { setup: Setup | null; trade: TradeShow; setTrade: (fn: (t: TradeShow) => TradeShow) => void }) {
  const events = setup?.events ?? [];
  return (
    <section className={`scan-trade${trade.on ? ' on' : ''}`}>
      <label className="scan-trade-switch">
        <input type="checkbox" checked={trade.on} onChange={(e) => setTrade((t) => ({ ...t, on: e.target.checked }))} />
        <span><b>Trade Show Mode</b><span className="muted"> · records each person at the event, with a follow-up priority</span></span>
      </label>
      {trade.on && (
        <div className="scan-trade-fields">
          <label className="field">
            <span>Event</span>
            <Select
              value={trade.eventId}
              onChange={(v) => setTrade((t) => ({ ...t, eventId: v }))}
              options={[
                { value: '', label: 'Pick an event' },
                ...events.map((e) => ({ value: e.id, label: `${e.name ?? 'Untitled event'}${e.start_at ? ` · ${new Date(e.start_at).toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' })}` : ''}` })),
                ...(setup?.can_create_events ? [{ value: NEW_EVENT, label: 'New event…' }] : [])
              ]}
            />
          </label>
          {trade.eventId === NEW_EVENT && (
            <label className="field">
              <span>Event name</span>
              <input value={trade.newEvent} maxLength={200} placeholder="e.g. AUSA Annual Meeting 2026" onChange={(e) => setTrade((t) => ({ ...t, newEvent: e.target.value }))} />
            </label>
          )}
          <Segmented value={trade.priority} onChange={(v) => setTrade((t) => ({ ...t, priority: v }))} options={PRIORITIES} label="Default priority" />
        </div>
      )}
    </section>
  );
}

function Segmented<T extends string>({ value, onChange, options, label }: { value: T; onChange: (v: T) => void; options: { value: T; label: string }[]; label: string }) {
  return (
    <div className="field">
      <span>{label}</span>
      <div className="scan-seg" role="radiogroup" aria-label={label}>
        {options.map((o) => (
          <button key={o.value} type="button" role="radio" aria-checked={value === o.value} className={`seg-${o.value}${value === o.value ? ' active' : ''}`} onClick={() => onChange(o.value)}>
            {o.label}
          </button>
        ))}
      </div>
    </div>
  );
}

function Choice({ title, value, onChange, options }: { title: string; value: string; onChange: (v: string) => void; options: { value: string; label: ReactNode; hint?: string; disabled?: boolean }[] }) {
  return (
    <section className="scan-choice" role="radiogroup" aria-label={title}>
      <h3>{title}</h3>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} disabled={o.disabled} className={`scan-choice-row${value === o.value ? ' active' : ''}`} onClick={() => onChange(o.value)}>
          <span className="scan-choice-dot" aria-hidden />
          <span>
            <span className="scan-choice-label">{o.label}</span>
            {o.hint && <span className="scan-choice-hint">{o.hint}</span>}
          </span>
        </button>
      ))}
    </section>
  );
}

// What the card shows beyond the contact fields (its other numbers are in the Phone list): shown so nothing is lost; copy what you need into the note.
function Extras({ read }: { read: CardFields }) {
  const items: [string, string][] = [
    ...(read.website ? [['Website', read.website] as [string, string]] : []),
    ...(read.linkedin_url ? [['LinkedIn', read.linkedin_url] as [string, string]] : []),
    ...(read.department ? [['Department', read.department] as [string, string]] : []),
    ...(read.address_street_2 ? [['Street 2', read.address_street_2] as [string, string]] : []),
    ...(read.other_text ? [['Also on the card', read.other_text] as [string, string]] : [])
  ];
  if (items.length === 0) return null;
  return (
    <dl className="scan-extras">
      {items.map(([k, v], i) => (
        <div key={i}><dt>{k}</dt><dd>{v}</dd></div>
      ))}
    </dl>
  );
}

// The photo with the card's four corners as handles to drag. Dragged with a
// finger, a loupe shows the corner magnified above the finger (below it near
// the top), since the finger covers what it is moving; not with a mouse.
const LOUPE_ZOOM = 3;
function CornerEditor({ url, width, height, quad, onChange }: { url: string; width: number; height: number; quad: Quad; onChange: (q: Quad) => void }) {
  const svg = useRef<SVGSVGElement>(null);
  const dragging = useRef<number | null>(null);
  const [touchDrag, setTouchDrag] = useState<number | null>(null);
  // React's ids hold characters that break url(#...) references
  const clipId = `loupe-${useId().replace(/[^A-Za-z0-9_-]/g, '')}`;
  const toPhoto = (e: ReactPointerEvent): Point => {
    const r = svg.current!.getBoundingClientRect();
    return {
      x: Math.min(width, Math.max(0, ((e.clientX - r.left) / r.width) * width)),
      y: Math.min(height, Math.max(0, ((e.clientY - r.top) / r.height) * height))
    };
  };
  const handle = Math.max(width, height) / 40;
  return (
    <div className="scan-corners">
      <svg
        ref={svg}
        viewBox={`0 0 ${width} ${height}`}
        onPointerMove={(e) => {
          if (dragging.current === null) return;
          const q = [...quad] as Quad;
          q[dragging.current] = toPhoto(e);
          onChange(q);
        }}
        onPointerUp={() => { dragging.current = null; setTouchDrag(null); }}
        onPointerCancel={() => { dragging.current = null; setTouchDrag(null); }}
      >
        <image href={url} width={width} height={height} />
        <path d={`M0 0H${width}V${height}H0Z M${quad.map((p) => `${p.x} ${p.y}`).join(' L')} Z`} fill="rgba(0,0,0,.45)" fillRule="evenodd" />
        <polygon points={quad.map((p) => `${p.x},${p.y}`).join(' ')} fill="none" stroke="#fff" strokeWidth={handle / 4} />
        {quad.map((p, i) => (
          <circle
            key={i}
            cx={p.x}
            cy={p.y}
            r={handle}
            className="scan-corner"
            onPointerDown={(e) => {
              (e.target as Element).setPointerCapture(e.pointerId);
              dragging.current = i;
              if (e.pointerType !== 'mouse') setTouchDrag(i);
            }}
          />
        ))}
        {touchDrag !== null && (() => {
          const p = quad[touchDrag];
          const r = Math.max(width, height) / 7;
          const lx = Math.min(width - r, Math.max(r, p.x));
          const above = p.y - 1.7 * r;
          const ly = above - r >= 0 ? above : Math.min(height - r, p.y + 1.7 * r);
          const z = LOUPE_ZOOM;
          return (
            <g pointerEvents="none">
              <defs>
                <clipPath id={clipId}><circle cx={lx} cy={ly} r={r} /></clipPath>
              </defs>
              <g clipPath={`url(#${clipId})`}>
                <rect x={lx - r} y={ly - r} width={2 * r} height={2 * r} fill="#111" />
                <g transform={`translate(${lx - p.x * z} ${ly - p.y * z}) scale(${z})`}>
                  <image href={url} width={width} height={height} />
                  <polygon points={quad.map((q) => `${q.x},${q.y}`).join(' ')} fill="none" stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
                </g>
                <line x1={lx - r} y1={ly} x2={lx + r} y2={ly} className="scan-loupe-cross" />
                <line x1={lx} y1={ly - r} x2={lx} y2={ly + r} className="scan-loupe-cross" />
              </g>
              <circle cx={lx} cy={ly} r={r} className="scan-loupe-ring" />
            </g>
          );
        })()}
      </svg>
    </div>
  );
}

// Desktop camera: a live view and a button to take the picture.
function Webcam({ onClose, onPhoto }: { onClose: () => void; onPhoto: (b: Blob) => void }) {
  // on a phone the page behind holds still
  useLockPageScroll(useIsMobile());
  const video = useRef<HTMLVideoElement>(null);
  const [err, setErr] = useState<string | null>(null);
  useEffect(() => {
    let stream: MediaStream | null = null;
    navigator.mediaDevices.getUserMedia({ video: { facingMode: 'environment', width: { ideal: 1920 }, height: { ideal: 1080 } }, audio: false })
      .then((s) => {
        stream = s;
        if (video.current) video.current.srcObject = s;
      })
      .catch(() => setErr("Couldn't open a camera. Allow camera access in the browser, or choose a photo instead."));
    return () => stream?.getTracks().forEach((t) => t.stop());
  }, []);
  function snap() {
    const v = video.current;
    if (!v || !v.videoWidth) return;
    const c = document.createElement('canvas');
    c.width = v.videoWidth;
    c.height = v.videoHeight;
    c.getContext('2d')!.drawImage(v, 0, 0);
    toBlob(c, 'image/jpeg', 0.92).then(onPhoto).catch(() => setErr('Could not take the picture.'));
  }
  return (
    <div className="overlay" onMouseDown={onClose}>
      <div className="modal wide scan-webcam" role="dialog" aria-label="Camera" onMouseDown={(e) => e.stopPropagation()}>
        <div className="modal-head">
          <h2>Take a photo of the card</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><X size={18} /></button>
        </div>
        <div className="modal-body">
          {err ? <div className="error">{err}</div> : <video ref={video} autoPlay playsInline muted />}
        </div>
        <div className="modal-foot">
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={!!err} onClick={snap}><Camera size={16} /> Take photo</button>
        </div>
      </div>
    </div>
  );
}
