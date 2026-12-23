import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Clock, FileText, Paperclip, Send, X } from 'lucide-react';
import { api, type CrmRecord } from '../lib/api';
import { useApp } from '../lib/app-context';
import { formatBytes, uploadFile } from '../lib/files';
import { loadSenders, type SendResult, type Sender } from '../lib/mailbox';
import { RichTextEditor, type RichTextHandle } from './RichTextEditor';
import { DatePicker } from './DatePicker';
import { Select } from './Select';
import { confirmDialog } from './confirm';
import './email-composer.css';
import { Loading } from './Loading';
import { isGmailTypo } from '../lib/email-typo';
import { friendlyDate } from '../lib/date-format';

// Writing and sending an email from a record page, from the user's own
// mailbox or a shared one (Settings → Mailboxes). The email is saved on this
// record and on the contacts it goes to; replies are not brought back.

export interface Recipient { email: string; name: string | null }
export interface Attachable { id: string; name: string | null; size_bytes: number | null }

export interface Attached { id: string; name: string; size: number | null }

// what a view's composeEmail starts the email with (CustomView.tsx), or a reply
// or forward from an email's screen: reply names the email it answers, from the
// addresses to send from if they are the user's (the ones it was sent to)
export interface ComposeStart {
  subject?: string; html?: string; files?: Attached[]; cc?: string[]; from?: string[];
  reply?: { emailId: string; threadId: string; mode: 'reply' | 'forward' };
}

const MAX_BYTES = 25 * 1024 ** 2;
const EMAIL_RE = /^(?!.*\.\.)[^@\s<>(),;:"[\]\\]+@[^@\s<>(),;:"[\]\\]+\.[^@\s<>(),;:"[\]\\]+$/;
// why an address can't be used, or null (same checks as api/src/mailbox/send.ts)
const addressProblem = (a: string) => !EMAIL_RE.test(a) ? `${a} is not an email address` : isGmailTypo(a) ? `${a} looks like a typo, did you mean @gmail.com?` : null;

// "Ana <ana@x.com>", "ana@x.com, bob@y.com" → addresses
function parseAddresses(text: string): string[] {
  return text.split(/[,;\n]+/).map((s) => {
    const m = /<([^>]+)>/.exec(s);
    return (m ? m[1] : s).trim().toLowerCase();
  }).filter(Boolean);
}

// ---- template merge fields ---------------------------------------------------
// Email templates are written for campaigns, in Liquid: {{ contact.first_name
// | default: "there" }}, {{ owner.first_name }}. The render endpoint fills only
// the snippet style fields ({{r.x}}, {{me.x}}), and the one-to-one send does
// not run Liquid at all, so whatever is left would be mailed as raw code. Here
// the composer fills them from the contact and its owner where the data is on
// hand, uses the template's own default where it has one, and otherwise
// leaves a plain marked placeholder ("[Contact first name]") to fill in by hand.

interface MergeData {
  contact: Record<string, unknown> | null;
  owner: Record<string, unknown> | null;
  company: Record<string, unknown> | null;
}

// A property value as text: multi-values ({ value, label } lists) give their
// first value, arrays their first item.
function mergeText(v: unknown): string {
  if (v === null || v === undefined) return '';
  if (Array.isArray(v)) return mergeText(v[0]);
  if (typeof v === 'object') {
    const o = v as Record<string, unknown>;
    return mergeText(o.value ?? o.name ?? o.label ?? '');
  }
  return String(v).trim();
}

const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (ch) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[ch]!);
const unescapeHtml = (s: string) => s.replace(/&quot;|&#34;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// "contact.first_name" → "[Contact first name]"
const placeholderFor = (path: string) => {
  const words = path.replace(/[._]+/g, ' ').trim();
  return `[${words.charAt(0).toUpperCase()}${words.slice(1)}]`;
};

const LIQUID_OUT = /\{\{-?\s*([a-zA-Z_][\w.]*)\s*((?:\|[^}]*)?)-?\}\}/g;
const LIQUID_TAG = /\{%-?[\s\S]*?-?%\}/g;
const DEFAULT_RE = /default\s*:\s*(?:"|'|&quot;|&#34;|&#39;|“|‘)([\s\S]*?)(?:"|'|&quot;|&#34;|&#39;|”|’)/;

function fillMergeFields(text: string, data: MergeData, html: boolean): string {
  const today = new Date().toISOString().slice(0, 10);
  return text
    // {% if %} and other tags cannot be run here; they are dropped so no code shows
    .replace(LIQUID_TAG, '')
    .replace(LIQUID_OUT, (_all, path: string, filters: string) => {
      const [head, ...rest] = path.split('.');
      let value = '';
      if (head === 'today' && !rest.length) value = today;
      else if ((head === 'contact' || head === 'owner' || head === 'company') && rest.length === 1) {
        const src = data[head];
        if (src) {
          value = mergeText(src[rest[0]]);
          // owners have a name but sometimes no first name of their own
          if (!value && head === 'owner' && rest[0] === 'first_name') value = mergeText(src.name).split(/\s+/)[0] ?? '';
        }
      }
      if (value) return html ? escapeHtml(value) : value;
      const fallback = DEFAULT_RE.exec(filters ?? '')?.[1];
      if (fallback !== undefined) return html ? fallback : unescapeHtml(fallback);
      return placeholderFor(path);
    });
}

// The marked placeholders still in a text, for the note under the editor.
const placeholdersIn = (text: string) => [...new Set(text.match(/\[(?:Contact|Owner|Company|Campaign|Unsubscribe|Mailing)[^\]]{0,60}\]/g) ?? [])];

// The last few lines of a template's text end with a sign-off ("Talk soon,"
// then a name, "Best regards"), so the user's signature would sign it twice.
function endsWithSignOff(html: string): boolean {
  const lines = html
    .replace(/<\s*(br|\/p|\/div|\/tr|\/h\d|\/li)[^>]*>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .split('\n').map((l) => unescapeHtml(l).replace(/ /g, ' ').trim()).filter(Boolean);
  return lines.slice(-4).some((l) => /^(talk soon|speak soon|cheers|thanks|thank you|many thanks|best|best wishes|all the best|regards|kind regards|best regards|warm regards|warmly|sincerely|yours|see you soon)\b[\s\S]{0,20}[,.!]?$/i.test(l));
}

// ---- send later ---------------------------------------------------------------

// a local "YYYY-MM-DDTHH:MM", the value the date picker takes
function localStamp(d: Date): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

// The quick choices under "Send at": in an hour, tomorrow at 9, next Monday at 9.
function laterPresets(): { label: string; value: string }[] {
  const hour = new Date(Date.now() + 60 * 60_000);
  hour.setSeconds(0, 0);
  const tomorrow = new Date();
  tomorrow.setDate(tomorrow.getDate() + 1);
  tomorrow.setHours(9, 0, 0, 0);
  const monday = new Date();
  // next Monday, a week out when today is Monday
  monday.setDate(monday.getDate() + (((8 - monday.getDay()) % 7) || 7));
  monday.setHours(9, 0, 0, 0);
  return [
    { label: 'In 1 hour', value: localStamp(hour) },
    { label: 'Tomorrow, 9:00 AM', value: localStamp(tomorrow) },
    { label: 'Monday, 9:00 AM', value: localStamp(monday) }
  ];
}

// The viewer's time zone, named: "Toronto, GMT-5" (the IANA name on hover).
const zoneName = (() => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ''; } })();
const zoneLabel = (() => {
  try {
    const offset = new Intl.DateTimeFormat(undefined, { timeZoneName: 'shortOffset' }).formatToParts(new Date()).find((p) => p.type === 'timeZoneName')?.value ?? '';
    const city = zoneName.split('/').pop()?.replace(/_/g, ' ') ?? '';
    return [city, offset].filter(Boolean).join(', ') || 'this device';
  } catch { return 'this device'; }
})();

function AddressInput({ label, value, onChange, suggestions, autoFocus, single, taken = [] }: {
  label: string; value: string[]; onChange: (v: string[]) => void; suggestions: Recipient[]; autoFocus?: boolean; single?: boolean;
  // addresses already in another field, not suggested again
  taken?: string[];
}) {
  const [text, setText] = useState('');
  const [focused, setFocused] = useState(false);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const q = text.trim().toLowerCase();
  const shown = focused && !(single && value.length)
    ? suggestions.filter((s) => !value.includes(s.email) && !taken.includes(s.email) && (!q || s.email.includes(q) || (s.name ?? '').toLowerCase().includes(q))).slice(0, 6)
    : [];

  const add = (raw: string) => {
    const next = [...value];
    for (const a of parseAddresses(raw)) if (!next.includes(a)) next.push(a);
    onChange(single ? next.slice(-1) : next);
    setText('');
    setActive(0);
  };

  function onKey(e: KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'Escape' && shown.length) {
      e.preventDefault();
      e.stopPropagation();
      setFocused(false);
      return;
    }
    if (shown.length && (e.key === 'ArrowDown' || e.key === 'ArrowUp')) {
      e.preventDefault();
      setActive((a) => (a + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length);
      return;
    }
    if (e.key === 'Enter' || e.key === ',' || e.key === ';' || (e.key === 'Tab' && text.trim())) {
      if (!text.trim() && e.key === 'Enter' && shown[active]) {
        e.preventDefault();
        add(shown[active].email);
        return;
      }
      if (text.trim()) {
        e.preventDefault();
        add(shown.length && !text.includes('@') ? shown[active].email : text);
      }
      return;
    }
    if (e.key === 'Backspace' && !text && value.length) onChange(value.slice(0, -1));
  }

  return (
    <div className="ec-row" onClick={() => input.current?.focus()}>
      <span className="ec-label">{label}</span>
      <div className="ec-chips">
        {value.map((a) => (
          <span key={a} className={`ec-chip${addressProblem(a) ? ' bad' : ''}`} title={addressProblem(a) ?? a}>
            {suggestions.find((s) => s.email === a)?.name ?? a}
            <button type="button" aria-label={`Remove ${a}`} onClick={(e) => { e.stopPropagation(); onChange(value.filter((x) => x !== a)); }}><X size={12} /></button>
          </span>
        ))}
        {!(single && value.length) && (
          <input ref={input} autoFocus={autoFocus} value={text} aria-label={label} type="text" autoComplete="off"
            onChange={(e) => { setText(e.target.value); setActive(0); setFocused(true); }}
            onKeyDown={onKey}
            onFocus={() => setFocused(true)}
            // leaving the box keeps a typed address; a half-typed name stays as text
            onBlur={() => { setFocused(false); if (text.includes('@')) add(text); }}
            onPaste={(e) => {
              const t = e.clipboardData.getData('text');
              if (/[,;\n]/.test(t)) { e.preventDefault(); add(t); }
            }} />
        )}
      </div>
      {shown.length > 0 && (
        <div className="ec-suggest" role="listbox" onMouseDown={(e) => e.preventDefault()}>
          {shown.map((s, i) => (
            <div key={s.email} role="option" aria-selected={i === active} className={`ec-suggest-item${i === active ? ' active' : ''}`} onClick={() => add(s.email)}>
              {s.name && <span className="ec-suggest-name">{s.name}</span>}
              <span className="ec-suggest-email">{s.email}</span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

export function EmailComposer({ page, pageLabel, recipients, prefill, attachable, start, focusKey, hidden, onDirty, onSent, onCancel }: {
  page: { object: string; id: string };
  pageLabel: string;
  // people to suggest in To, Cc and Bcc (the record's contacts)
  recipients: Recipient[];
  // starts in To (a contact page's own address)
  prefill: string[];
  // files associated with the record, offered as attachments
  attachable: Attachable[];
  // a subject, body and attachments to start with (a view's composeEmail)
  start?: ComposeStart;
  focusKey: number;
  hidden?: boolean;
  onDirty?: (dirty: boolean) => void;
  onSent: (result: SendResult) => Promise<void>;
  onCancel: () => void;
}) {
  const { me, toast } = useApp();
  const [senders, setSenders] = useState<Sender[] | null>(null);
  const [senderKey, setSenderKey] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState<string[]>(prefill);
  const [cc, setCc] = useState<string[]>(start?.cc ?? []);
  const [bcc, setBcc] = useState<string[]>([]);
  const [replyTo, setReplyTo] = useState<string[]>([]);
  const [show, setShow] = useState({ cc: !!start?.cc?.length, bcc: false, replyTo: false });
  // the earlier email under a reply (the API adds it); a forward always carries it
  const [quote, setQuote] = useState(true);
  const [subject, setSubject] = useState(start?.subject ?? '');
  const [body, setBody] = useState({ html: start?.html ?? '', empty: !start?.html });
  const [files, setFiles] = useState<Attached[]>(start?.files ?? []);
  const [uploading, setUploading] = useState<string | null>(null);
  const [signature, setSignature] = useState(!!me.user?.email_signature);
  // open and click tracking: on by default, the last choice is remembered
  const [canTrack, setCanTrack] = useState(false);
  const [track, setTrack] = useState(() => {
    try { return localStorage.getItem('pc-email-track') !== '0'; } catch { return true; }
  });
  const [sigTip, setSigTip] = useState(false);
  // the signature's popup closes on a click anywhere else or Escape
  useEffect(() => {
    if (!sigTip) return;
    const down = (e: MouseEvent) => { if (!(e.target as HTMLElement).closest?.('.ec-signature')) setSigTip(false); };
    const key = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') setSigTip(false); };
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => { document.removeEventListener('mousedown', down); document.removeEventListener('keydown', key); };
  }, [sigTip]);
  const [later, setLater] = useState<string | null>(null);
  const [templates, setTemplates] = useState<CrmRecord[] | null>(null);
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);
  const editor = useRef<RichTextHandle>(null);
  const fileInput = useRef<HTMLInputElement>(null);

  useEffect(() => {
    let cancelled = false;
    loadSenders()
      .then(({ senders: list, tracking }) => {
        if (cancelled) return;
        setSenders(list);
        setCanTrack(tracking);
        const first = list[0];
        // a reply goes from the address the email came to, when it is one of theirs
        const wanted = start?.from?.length ? list.flatMap((s) => s.aliases.map((a) => ({ key: s.key, address: a.address }))).find((a) => start.from!.includes(a.address.toLowerCase())) : undefined;
        if (wanted) {
          setSenderKey(wanted.key);
          setFrom(wanted.address);
        } else if (first) {
          setSenderKey(first.key);
          setFrom(first.aliases[0]?.address ?? first.mailbox);
        }
      })
      .catch((err) => !cancelled && setError((err as Error).message));
    api<{ results: CrmRecord[] }>('GET', '/v1/objects/email_templates?limit=200&properties=name,subject')
      .then((r) => !cancelled && setTemplates(r.results))
      .catch(() => !cancelled && setTemplates([]));
    return () => { cancelled = true; };
    // start is what this composer was made with (a new one has its own key)
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    box.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' });
    if (start?.reply && prefill.length) editor.current?.focus();
    else if (prefill.length) box.current?.querySelector<HTMLInputElement>('.ec-subject')?.focus({ preventScroll: true });
    else box.current?.querySelector<HTMLInputElement>('.ec-row input')?.focus({ preventScroll: true });
  }, [focusKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // a reply starts filled in: only what the user changed counts
  const dirty = start?.reply
    ? !body.empty || subject !== (start.subject ?? '') || files.length !== (start.files?.length ?? 0) || to.join() !== prefill.join() || cc.join() !== (start.cc ?? []).join() || bcc.length > 0
    : !!subject.trim() || !body.empty || files.length > 0 || cc.length > 0 || bcc.length > 0;
  useEffect(() => { onDirty?.(dirty); }, [dirty, onDirty]);

  // marked placeholders a template left in the subject or body
  const unfilled = useMemo(() => placeholdersIn(`${subject}\n${body.html}`), [subject, body.html]);

  const sender = senders?.find((s) => s.key === senderKey) ?? null;
  const total = files.reduce((n, f) => n + (f.size ?? 0), 0);
  const badAddress = [...to, ...cc, ...bcc, ...replyTo].find((a) => addressProblem(a));
  const ready = !!sender && !!from && to.length > 0 && !!subject.trim() && (!body.empty || start?.reply?.mode === 'forward') && !badAddress && total <= MAX_BYTES && !uploading;
  const laterDate = later ? new Date(later) : null;
  const laterOk = !laterDate || (!Number.isNaN(laterDate.getTime()) && laterDate.getTime() > Date.now() + 60_000);

  const fromOptions = useMemo(() => (senders ?? []).flatMap((s) => s.aliases.map((a) => ({
    value: `${s.key}|${a.address}`,
    label: `${s.kind === 'shared' ? (s.display_name ?? s.mailbox) : 'You'}: ${a.address}`
  }))), [senders]);

  async function chooseTemplate(id: string) {
    if (!id) return;
    if ((subject.trim() || !body.empty) && !(await confirmDialog('The template replaces the subject and the text you wrote.', { title: 'Use this template?', confirmLabel: 'Replace' }))) return;
    try {
      const [t, data] = await Promise.all([
        api<{ subject: string; body_html: string }>('POST', `/v1/mailboxes/templates/${id}/render`, { object: page.object, record_id: page.id }),
        loadMergeData()
      ]);
      const filledSubject = fillMergeFields(t.subject, data, false);
      const filledBody = fillMergeFields(t.body_html, data, true);
      setSubject(filledSubject);
      editor.current?.setHTML(filledBody);
      // the template signs off itself: one sign-off is enough
      if (signature && me.user?.email_signature && endsWithSignOff(filledBody)) {
        setSignature(false);
        toast('The template ends with its own sign-off, so your signature is off for this email. Turn it back on with the Signature switch.');
      }
    } catch (err) {
      setError((err as Error).message);
    }
  }

  // The contact the email is about (the contact page itself, or the contact
  // whose address is first in To) and that contact's owner, for merge fields.
  // Anything that cannot be read is left out, so its placeholder shows.
  async function loadMergeData(): Promise<MergeData> {
    const data: MergeData = { contact: null, owner: null, company: null };
    try {
      if (page.object === 'contacts') {
        data.contact = (await api<CrmRecord>('GET', `/v1/objects/contacts/${page.id}`)).properties;
      } else if (to[0]) {
        const res = await api<{ results: CrmRecord[] }>('QUERY', '/v1/objects/contacts/search', { query: to[0], limit: 5 });
        const hit = res.results.find((r) => mergeText(r.properties.email).toLowerCase() === to[0]) ?? null;
        data.contact = hit?.properties ?? null;
      }
    } catch { /* placeholders stay */ }
    const ownerId = mergeText(data.contact?.owner);
    if (ownerId && me.user && ownerId === me.user.id) data.owner = me.user as unknown as Record<string, unknown>;
    else if (/^[0-9a-f]{10}$/.test(ownerId)) {
      try {
        data.owner = (await api<CrmRecord>('GET', `/v1/objects/users/${ownerId}`)).properties;
      } catch { /* placeholders stay */ }
    }
    return data;
  }

  async function upload(list: FileList | null) {
    if (!list?.length) return;
    for (const f of [...list]) {
      if (total + f.size > MAX_BYTES) {
        setError(`${f.name} would take the attachments over 25 MB.`);
        break;
      }
      setUploading(f.name);
      try {
        const id = await uploadFile(f, null);
        setFiles((x) => [...x, { id, name: f.name, size: f.size }]);
      } catch (err) {
        setError((err as Error).message);
        break;
      }
    }
    setUploading(null);
    if (fileInput.current) fileInput.current.value = '';
  }

  async function send() {
    if (!ready || sending || !laterOk) return;
    setSending(true);
    setError(null);
    try {
      const result = await api<SendResult>('POST', '/v1/mailboxes/send', {
        record: page,
        sender: senderKey,
        from_address: from,
        to, cc, bcc,
        reply_to: replyTo[0] ?? null,
        subject: subject.trim(),
        body_html: body.html,
        file_ids: files.map((f) => f.id),
        add_signature: signature,
        track: canTrack && track,
        ...(start?.reply ? { reply_to_email_id: start.reply.emailId, reply_mode: start.reply.mode, quote, time_zone: zoneName || null } : {}),
        scheduled_at: laterDate ? laterDate.toISOString() : null
      });
      // a failed email is saved on the record with its own Send again, so the
      // box closes either way (sending this draft again would save a second one)
      toast(result.status === 'failed'
        ? `Not sent: ${result.error ?? 'the provider refused it'}. It is saved on this ${pageLabel.toLowerCase()}: use Send again there.`
        : result.status === 'scheduled' ? `Scheduled for ${friendlyDate(result.scheduled_at!, true)} (${zoneLabel})` : 'Email sent');
      await onSent(result);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setSending(false);
    }
  }

  async function cancel() {
    if (dirty && !(await confirmDialog('What you wrote is not sent or saved.', { title: 'Discard this email?', confirmLabel: 'Discard', danger: true }))) return;
    onCancel();
  }

  const offered = attachable.filter((a) => !files.some((f) => f.id === a.id));

  return (
    <div className="composer email-composer" ref={box} hidden={hidden}
      onKeyDown={(e) => { if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) { e.preventDefault(); void send(); } }}>
      <div className="ec-row">
        <span className="ec-label">From</span>
        {senders === null ? <Loading inline className="muted small" label="Loading your mailboxes…" />
          : senders.length === 0 ? <span className="muted small">No mailbox is set up for you. An admin can set one up in Settings &gt; Mailboxes.</span>
          : (
            <Select className="ec-from" aria-label="From" value={`${senderKey}|${from}`} options={fromOptions}
              onChange={(v) => { const i = v.indexOf('|'); setSenderKey(v.slice(0, i)); setFrom(v.slice(i + 1)); }} />
          )}
        {sender?.error && <span className="ec-note" title={sender.error}>Aliases unavailable</span>}
        <span className="ec-toggles">
          {!show.cc && <button type="button" className="ec-link" onClick={() => setShow({ ...show, cc: true })}>Cc</button>}
          {!show.bcc && <button type="button" className="ec-link" onClick={() => setShow({ ...show, bcc: true })}>Bcc</button>}
          {!show.replyTo && <button type="button" className="ec-link" onClick={() => setShow({ ...show, replyTo: true })}>Reply-to</button>}
        </span>
      </div>
      <AddressInput label="To" value={to} onChange={setTo} suggestions={recipients} taken={[...cc, ...bcc]} />
      {show.cc && <AddressInput label="Cc" value={cc} onChange={setCc} suggestions={recipients} taken={[...to, ...bcc]} autoFocus />}
      {show.bcc && <AddressInput label="Bcc" value={bcc} onChange={setBcc} suggestions={recipients} taken={[...to, ...cc]} autoFocus />}
      {show.replyTo && <AddressInput label="Reply-to" value={replyTo} onChange={setReplyTo} suggestions={[]} autoFocus single />}
      <div className="ec-row">
        <span className="ec-label">Subject</span>
        <input className="ec-subject" aria-label="Subject" value={subject} maxLength={900} onChange={(e) => setSubject(e.target.value)} />
        <Select className="ec-template" aria-label="Use a template" value="" face={<><FileText size={14} /> Template</>} loading={templates === null}
          options={[{ value: '', label: templates?.length ? 'Choose a template' : 'No email templates' },
            ...(templates ?? []).map((t) => ({ value: t.id, label: String(t.properties.name ?? t.properties.subject ?? 'Untitled') }))]}
          onChange={chooseTemplate} />
      </div>
      <div className="ec-body">
        {/* the signature sits on the same page as the body, where the API puts it (withSignature: right under it) */}
        <div className={`ec-page${signature && me.user?.email_signature ? ' with-signature' : ''}`}
          onMouseDown={(e) => {
            // empty space in the box types in the email; the signature itself says what it is
            const t = e.target as HTMLElement;
            if (t.closest('.ec-sig-tip')) return;
            if (t.closest('.ec-signature')) { e.preventDefault(); setSigTip((v) => !v); return; }
            if (t === e.currentTarget) { e.preventDefault(); editor.current?.focus(); }
          }}>
          <RichTextEditor ref={editor} value={start?.html ?? ''} onChange={(html, empty) => setBody({ html, empty })} record={page} ariaLabel="Email body"
            placeholder="Write your email… (# for a snippet)" />
          {signature && me.user?.email_signature && (
            <div className="ec-signature" aria-label="Your signature, added under the email">
              <SignaturePreview html={me.user.email_signature} />
              {sigTip && (
                <div className="ec-sig-tip" role="tooltip">
                  Your signature, added under the email when it is sent. Change it in{' '}
                  <a href="/settings" target="_blank" rel="noopener">Settings &gt; Account</a>, or turn it off with the Signature switch below.
                </div>
              )}
            </div>
          )}
        </div>
      </div>
      {(files.length > 0 || uploading) && (
        <div className="ec-files">
          {files.map((f) => (
            <span key={f.id} className="ec-chip file">
              <Paperclip size={12} /> {f.name} {f.size !== null && <span className="muted">{formatBytes(f.size)}</span>}
              <button type="button" aria-label={`Remove ${f.name}`} onClick={() => setFiles(files.filter((x) => x.id !== f.id))}><X size={12} /></button>
            </span>
          ))}
          {uploading && <span className="ec-chip file muted">Uploading {uploading}…</span>}
          {total > MAX_BYTES && <span className="error small">Attachments are over 25 MB.</span>}
        </div>
      )}
      {start?.reply?.mode === 'forward' && <div className="composer-note muted small">The email you are forwarding goes under what you write.</div>}
      {later !== null && (
        <div className="ec-row ec-later">
          <span className="ec-label">Send at</span>
          <DatePicker withTime noPastDays value={later} onChange={setLater} ariaLabel="Send at" />
          <span className="muted small" title={zoneName}>Your time, {zoneLabel}</span>
          {!laterOk && later && <span className="error small">Pick a time at least a minute from now.</span>}
          <button type="button" className="ec-link" onClick={() => setLater(null)}>Send now instead</button>
        </div>
      )}
      {later !== null && (
        <div className="ec-row ec-later-presets" role="group" aria-label="Quick send times">
          <span className="ec-label" />
          {laterPresets().map((p) => (
            <button key={p.label} type="button" className="btn small" onClick={() => setLater(p.value)}>{p.label}</button>
          ))}
        </div>
      )}
      {unfilled.length > 0 && (
        <div className="composer-note muted small" role="status">
          Fill in {unfilled.join(', ')} before sending: the CRM did not have {unfilled.length === 1 ? 'that value' : 'those values'} for this email.
        </div>
      )}
      {error && <div className="error composer-note" role="alert">{error}</div>}
      {badAddress && <div className="error composer-note">{addressProblem(badAddress)}.</div>}
      <div className="composer-foot">
        <span className="ec-foot-left">
          <input ref={fileInput} type="file" multiple hidden onChange={(e) => upload(e.target.files)} />
          <button type="button" className="btn small" disabled={!!uploading} onClick={() => fileInput.current?.click()}><Paperclip size={14} /> Attach</button>
          {offered.length > 0 && (
            <Select className="ec-attach-crm" aria-label="Attach a file from this record" value="" face={<>Files on this {pageLabel.toLowerCase()}</>}
              options={[{ value: '', label: 'Choose a file' }, ...offered.map((a) => ({ value: a.id, label: `${a.name ?? 'File'}${a.size_bytes !== null ? ` (${formatBytes(a.size_bytes)})` : ''}` }))]}
              onChange={(id) => {
                const a = offered.find((x) => x.id === id);
                if (a) setFiles([...files, { id: a.id, name: a.name ?? 'File', size: a.size_bytes }]);
              }} />
          )}
          {me.user?.email_signature && (
            <label className="ec-switch small"><input type="checkbox" role="switch" checked={signature} onChange={(e) => setSignature(e.target.checked)} /> Signature</label>
          )}
          {start?.reply?.mode === 'reply' && (
            <label className="ec-switch small" title="Put the earlier email under your reply, as mail apps do"><input type="checkbox" role="switch" checked={quote} onChange={(e) => setQuote(e.target.checked)} /> Include earlier email</label>
          )}
          {canTrack && (
            <label className="ec-switch small" title="Count when the email is opened and its links are clicked (shown on the email in the CRM)">
              <input type="checkbox" role="switch" checked={track} onChange={(e) => {
                setTrack(e.target.checked);
                try { localStorage.setItem('pc-email-track', e.target.checked ? '1' : '0'); } catch { /* not kept */ }
              }} /> Track opens and clicks
            </label>
          )}
        </span>
        <span className="composer-buttons">
          <button className="btn small" onClick={cancel} disabled={sending}>Cancel</button>
          {later === null && (
            <button className="btn small" disabled={sending} title="Send later" onClick={() => {
              const d = new Date(Date.now() + 60 * 60_000);
              d.setMinutes(0, 0, 0);
              setLater(localStamp(d));
            }}><Clock size={14} /> Send later</button>
          )}
          <button className="btn primary small" onClick={send} disabled={sending || !ready || !laterOk}>
            <Send size={14} /> {sending ? (later ? 'Scheduling…' : 'Sending…') : later ? 'Schedule' : 'Send'}
          </button>
        </span>
      </div>
    </div>
  );
}

// The signature as it will look, in a sandboxed frame (it is HTML from the
// user's own settings, cleaned by the API, still kept away from this page).
// It follows the app's light or dark mode: a frame whose color-scheme differs
// from the page's is painted on an opaque white backdrop, so the frame's own
// document says the same scheme as the app and takes the app's text color.
function SignaturePreview({ html }: { html: string }) {
  const [height, setHeight] = useState(40);
  const frame = useRef<HTMLIFrameElement>(null);
  const [mode, setMode] = useState(() => document.documentElement.dataset.mode === 'dark' ? 'dark' : 'light');
  useEffect(() => {
    const root = document.documentElement;
    const watch = new MutationObserver(() => setMode(root.dataset.mode === 'dark' ? 'dark' : 'light'));
    watch.observe(root, { attributes: true, attributeFilter: ['data-mode'] });
    return () => watch.disconnect();
  }, []);
  const color = (typeof document !== 'undefined' && getComputedStyle(document.body).color) || (mode === 'dark' ? '#e6e8eb' : '#1f2328');
  const doc = `<!doctype html><html><head><meta charset="utf-8"><meta name="color-scheme" content="${mode}"><style>html,body{margin:0;color-scheme:${mode};background:transparent}body{font:14px/1.55 Inter,system-ui,sans-serif;color:${color}}img{max-width:100%;height:auto}</style></head><body>${html}</body></html>`;
  return (
    <iframe ref={frame} className="ec-signature-frame" title="Signature" sandbox="allow-same-origin" srcDoc={doc} style={{ height }}
      onLoad={() => { const d = frame.current?.contentDocument; if (d) setHeight(Math.min(240, Math.max(24, d.documentElement.scrollHeight))); }} />
  );
}
