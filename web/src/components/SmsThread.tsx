import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUp, MessageCircle, Paperclip } from 'lucide-react';
import { API_BASE, api, can } from '../lib/api';
import { useApp } from '../lib/app-context';
import { useLiveStamp } from '../lib/live';
import { displayPhone } from '../lib/phone-display';
import { labelText } from '../lib/multi-values';
import { useSandbox } from '../lib/sandbox';
import { TextArea } from '../lib/snippets';
import { useMediaQuery } from '../lib/use-mobile';
import { Loading } from './Loading';
import { Select } from './Select';
import { EmptyState } from './settings';
import './sms-thread.css';

// A contact's text messages (the SMS tab on their page), drawn like a phone's
// messages app. The API (api/src/sms/) sends and receives through Twilio and
// tells the page about each new or changed text through the contact's live
// updates, so the newest page is simply read again.

interface SmsMessage {
  id: string;
  direction: 'inbound' | 'outbound';
  body: string | null;
  status: 'queued' | 'sent' | 'delivered' | 'failed' | 'received';
  error: string | null;
  from_number: string | null;
  to_number: string | null;
  sent_at: string;
  delivered_at: string | null;
  sender: { id: string; name: string | null } | null;
  media: { index: number; content_type: string }[];
}
interface SmsNumber { value: string; label: string | null; ok: boolean; reason: string | null }
interface SmsPage {
  results: SmsMessage[]; // oldest first; the first page is the newest messages
  next: string | null;
  numbers: SmsNumber[];
  opted_out: boolean;
  ready: boolean;
  can_send: boolean;
  from: string | null;
}
// A text on its way to the API, or one the API never took (error).
// known: the texts on screen when it was sent, so its own record is recognised
interface Pending { key: number; body: string; to: string; at: string; error: string | null; known: Set<string> }

const PAGE = 50;
const MAX_CHARS = 1600;
const COUNT_FROM = 1400;
// a pause this long gets a new time heading
const GAP_MS = 60 * 60_000;

// what was typed but not sent, per contact, so looking at another tab keeps it
const drafts = new Map<string, string>();

const timeFmt = new Intl.DateTimeFormat(undefined, { hour: 'numeric', minute: '2-digit' });
const weekdayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'long' });
const dayFmt = new Intl.DateTimeFormat(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
const yearDayFmt = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
const dayStart = (d: Date) => new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();

// "Today", "Yesterday", "Monday", "Tue, Dec 2", "Dec 2, 2025"
function dayName(d: Date): string {
  const now = new Date();
  const days = Math.round((dayStart(now) - dayStart(d)) / 86_400_000);
  if (days === 0) return 'Today';
  if (days === 1) return 'Yesterday';
  if (days > 1 && days < 7) return weekdayFmt.format(d);
  return d.getFullYear() === now.getFullYear() ? dayFmt.format(d) : yearDayFmt.format(d);
}

const newHeading = (prev: string | undefined, at: string) => {
  if (!prev) return true;
  const a = new Date(prev);
  const b = new Date(at);
  return dayStart(a) !== dayStart(b) || b.getTime() - a.getTime() > GAP_MS;
};

// web addresses in a text open in a new tab
function TextWithLinks({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]}'])/g).map((part, i) => (i % 2 === 1
        ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a>
        : part))}
    </>
  );
}

function Media({ message, onLoad }: { message: SmsMessage; onLoad: () => void }) {
  const [broken, setBroken] = useState<Set<number>>(new Set());
  return (
    <>
      {message.media.map((m) => {
        const url = `${API_BASE}/v1/sms/messages/${encodeURIComponent(message.id)}/media/${m.index}`;
        const image = /^image\/(jpe?g|png|gif|webp)$/i.test(m.content_type) && !broken.has(m.index);
        return image ? (
          <a key={m.index} className="sms-image" href={url} target="_blank" rel="noopener noreferrer">
            <img src={url} alt="Picture in this text" onLoad={onLoad} onError={() => setBroken((s) => new Set(s).add(m.index))} />
          </a>
        ) : (
          <a key={m.index} className="sms-file" href={url} target="_blank" rel="noopener noreferrer">
            <Paperclip size={14} aria-hidden /> Open attachment
          </a>
        );
      })}
    </>
  );
}

export function SmsThread({ contactId, contactName, archived, highlight, onSent }: {
  contactId: string;
  contactName: string;
  archived: boolean;
  // a text opened from a link: scrolled to and marked, when it is on the first page
  highlight?: string | null;
  // after a text was sent, for the tab's count
  onSent?: () => void;
}) {
  const { me } = useApp();
  const sandbox = useSandbox();
  const stamp = useLiveStamp();
  // no Shift key on a phone's keyboard: there Enter adds a line, as in Messages
  const touch = useMediaQuery('(pointer: coarse)');

  const [page, setPage] = useState<SmsPage | null>(null);
  const [messages, setMessages] = useState<SmsMessage[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [text, setTextState] = useState(() => drafts.get(contactId) ?? '');
  const [to, setTo] = useState('');
  const setText = (v: string) => {
    setTextState(v);
    if (v) drafts.set(contactId, v);
    else drafts.delete(contactId);
  };

  const box = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(true);
  // the height before older texts went in above, so the view stays where it was
  const heightBefore = useRef<number | null>(null);
  const loadingOlder = useRef(false);
  const [showOlderSpinner, setShowOlderSpinner] = useState(false);
  const keys = useRef(0);
  const current = useRef<{ messages: SmsMessage[]; contactId: string }>({ messages: [], contactId });
  current.current = { messages, contactId };

  const url = `/v1/contacts/${encodeURIComponent(contactId)}/sms`;

  // The newest page over what is loaded. When the two do not meet (many new
  // texts at once) it starts again from the newest page, so nothing is skipped.
  const takeNewest = useCallback((p: SmsPage) => {
    setPage(p);
    const old = current.current.messages;
    const fresh = new Set(p.results.map((m) => m.id));
    const first = old.findIndex((m) => fresh.has(m.id));
    if (first === -1) {
      setMessages(p.results);
      setNext(p.next);
    } else {
      // older texts loaded before stay, with their own cursor
      setMessages([...old.slice(0, first).filter((m) => !fresh.has(m.id)), ...p.results]);
      if (first === 0) setNext(p.next);
    }
  }, []);

  useEffect(() => {
    let live = true;
    api<SmsPage>('GET', `${url}?limit=${PAGE}`)
      .then((p) => { if (live) { takeNewest(p); setError(null); } })
      .catch((err) => { if (live) setError((err as Error).message); });
    return () => { live = false; };
  }, [url, stamp, takeNewest]);

  async function loadOlder() {
    if (!next || loadingOlder.current) return;
    loadingOlder.current = true;
    setShowOlderSpinner(true);
    setOlderError(null);
    try {
      const p = await api<SmsPage>('GET', `${url}?limit=${PAGE}&before=${encodeURIComponent(next)}`);
      heightBefore.current = box.current ? box.current.scrollHeight - box.current.scrollTop : null;
      setMessages((old) => {
        const have = new Set(old.map((m) => m.id));
        return [...p.results.filter((m) => !have.has(m.id)), ...old];
      });
      setNext(p.next);
    } catch (err) {
      setOlderError((err as Error).message);
    } finally {
      loadingOlder.current = false;
      setShowOlderSpinner(false);
    }
  }

  const toBottom = () => { if (box.current) box.current.scrollTop = box.current.scrollHeight; };
  // a picture that finishes loading makes the thread taller
  const onMedia = useCallback(() => { if (atBottom.current) toBottom(); }, []);

  const shownHighlight = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (heightBefore.current !== null) {
      el.scrollTop = el.scrollHeight - heightBefore.current;
      heightBefore.current = null;
      return;
    }
    if (highlight && shownHighlight.current !== highlight) {
      const bubble = document.getElementById(`sms-${highlight}`);
      if (bubble) {
        shownHighlight.current = highlight;
        // only the thread scrolls, never the page
        el.scrollTop += bubble.getBoundingClientRect().top - el.getBoundingClientRect().top - el.clientHeight / 2;
        atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
        return;
      }
    }
    if (atBottom.current) toBottom();
  }, [messages, pending, highlight, page]);

  function onScroll() {
    const el = box.current;
    if (!el) return;
    atBottom.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40;
    if (el.scrollTop < 200 && !olderError) void loadOlder();
  }

  const usable = useMemo(() => (page?.numbers ?? []).filter((n) => n.ok), [page]);
  // the number the conversation is on: the one picked, else the last one used, else the first
  const lastUsed = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      const n = m.direction === 'inbound' ? m.from_number : m.to_number;
      if (n && usable.some((u) => u.value === n)) return n;
    }
    return null;
  })();
  const target = (usable.some((n) => n.value === to) ? to : null) ?? lastUsed ?? usable[0]?.value ?? '';

  async function send(body: string, number: string) {
    const item: Pending = { key: ++keys.current, body, to: number, at: new Date().toISOString(), error: null, known: new Set(current.current.messages.map((m) => m.id)) };
    atBottom.current = true;
    setPending((l) => [...l, item]);
    try {
      const sent = await api<SmsMessage>('POST', url, { body, to: number });
      setPending((l) => l.filter((x) => x.key !== item.key));
      // live updates may have brought it already, perhaps with a newer status
      setMessages((old) => (old.some((m) => m.id === sent.id) ? old : [...old, sent]));
      onSent?.();
    } catch (err) {
      setPending((l) => l.map((x) => (x.key === item.key ? { ...x, error: (err as Error).message } : x)));
    }
  }

  const body = text.trim();
  const tooLong = body.length > MAX_CHARS;
  const blocked = !page || archived || page.opted_out || !page.ready || !page.can_send || usable.length === 0;
  const ready = !blocked && !!body && !tooLong && !!target;

  function submit() {
    if (!ready) return;
    setText('');
    void send(body, target);
    input.current?.focus();
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (e.shiftKey || (touch && !e.metaKey && !e.ctrlKey)) return;
    e.preventDefault();
    submit();
  }

  if (!page) {
    return error ? <div className="error">{error}</div> : <Loading />;
  }

  // the record the API made for a text still being sent can arrive first: one bubble, not two
  const shownPending = pending.filter((p) => p.error || !messages.some((m) => m.direction === 'outbound' && m.body === p.body && !p.known.has(m.id)));
  type Row = { key: string; out: boolean; at: string; who: string; message?: SmsMessage; pending?: Pending };
  const rows: Row[] = [
    ...messages.map((m) => ({ key: m.id, out: m.direction === 'outbound', at: m.sent_at, who: m.direction === 'outbound' ? m.sender?.id ?? 'crm' : 'them', message: m })),
    ...shownPending.map((p) => ({ key: `pending-${p.key}`, out: true, at: p.at, who: me.user?.id ?? 'crm', pending: p }))
  ];
  const lastOut = [...rows].reverse().find((r) => r.out)?.key;
  const senderName = (r: Row) => (!r.out ? contactName : r.pending || r.message?.sender?.id === me.user?.id ? 'You' : r.message?.sender?.name ?? 'Sent automatically');

  const canSetUp = can(me, 'integrations');
  const settingsLink = canSetUp && !sandbox ? <Link to="/settings/text-messages">Settings &gt; Text messages</Link> : null;
  const first = contactName || 'This contact';
  const why = archived ? 'This contact is archived. Restore it to send a text.'
    : !page.ready ? (sandbox ? 'Texting is off in the sandbox.'
      : settingsLink ? <>Texting is not set up yet. Set it up in {settingsLink}.</> : 'Texting is not set up yet. Ask an admin to set it up.')
    : page.opted_out ? `${first} opted out of text messages, so texts to them are blocked.`
    : !page.can_send ? 'Your role cannot send text messages.'
    : usable.length === 0 ? (page.numbers.length === 0 ? 'Add a phone number to this contact to send a text.'
      : `No number here can get texts. ${page.numbers.map((n) => `${displayPhone(n.value)}: ${n.reason ?? 'not usable'}`).join('. ')}`)
    : null;

  return (
    <section className="sms-thread" aria-label={`Text messages with ${first}`}>
      <div className="sms-scroll" ref={box} onScroll={onScroll} role="log" aria-label="Messages" aria-live="polite" tabIndex={0}>
        {showOlderSpinner && <Loading label="Loading older messages" />}
        {olderError && <div className="sms-older-error"><span className="error">{olderError}</span> <button type="button" className="btn small" onClick={() => void loadOlder()}>Try again</button></div>}
        {/* a short thread cannot be scrolled up, so older texts need a button */}
        {next && !showOlderSpinner && !olderError && <div className="sms-older"><button type="button" className="btn small ghost" onClick={() => void loadOlder()}>Show older messages</button></div>}
        {rows.length === 0 ? (
          <EmptyState icon={<MessageCircle size={18} />} title="No text messages yet">
            {why ? 'Texts with this contact show here.' : `Write the first text to ${first} below.`}
          </EmptyState>
        ) : rows.map((r, i) => {
          const prev = rows[i - 1];
          const after = rows[i + 1];
          const heading = newHeading(prev?.at, r.at);
          const starts = heading || prev?.who !== r.who;
          const ends = !after || after.who !== r.who || newHeading(r.at, after.at);
          const m = r.message;
          const status = r.pending ? (r.pending.error ? 'failed' : 'queued') : m!.status;
          const failed = r.out && status === 'failed';
          const reason = r.pending?.error ?? m?.error;
          const words = r.pending?.body ?? m?.body ?? '';
          const at = new Date(r.at);
          // a colleague's or an automation's texts say so above their run
          const named = r.out && starts && senderName(r) !== 'You';
          const retryTo = r.pending?.to ?? m?.to_number ?? '';
          return (
            <div key={r.key} className="sms-item">
              {heading && <div className="sms-heading"><strong>{dayName(at)}</strong> {timeFmt.format(at)}</div>}
              <div id={m ? `sms-${m.id}` : undefined}
                className={`sms-row ${r.out ? 'out' : 'in'}${starts ? ' starts' : ''}${ends ? ' ends' : ''}${m && m.id === highlight ? ' marked' : ''}`}>
                {named && <div className="sms-sender">{senderName(r)}</div>}
                <span className="sr-only">{senderName(r)}, {timeFmt.format(at)}: </span>
                {m && m.media.length > 0 && <Media message={m} onLoad={onMedia} />}
                {(words || !m?.media.length) && (
                  <div className={`sms-bubble${failed ? ' failed' : ''}${status === 'queued' && r.pending ? ' sending' : ''}`} title={`${senderName(r)}, ${timeFmt.format(at)}`}>
                    <span className="sms-words">{words ? <TextWithLinks text={words} /> : 'Empty message'}</span>
                  </div>
                )}
                {failed ? (
                  <div className="sms-status failed">
                    <span><strong>Not delivered.</strong>{reason ? ` ${reason}` : ''}</span>
                    {!blocked && words && usable.some((n) => n.value === retryTo) && (
                      <button type="button" className="sms-retry" onClick={() => {
                        if (r.pending) setPending((l) => l.filter((x) => x.key !== r.pending!.key));
                        void send(words, retryTo);
                      }}>Try again</button>
                    )}
                    {r.pending && (
                      <button type="button" className="sms-retry" onClick={() => {
                        const p = r.pending!;
                        setPending((l) => l.filter((x) => x.key !== p.key));
                        setText(text.trim() ? `${text}\n${p.body}` : p.body);
                        input.current?.focus();
                      }}>Edit</button>
                    )}
                  </div>
                ) : r.key === lastOut && (
                  <div className="sms-status">{status === 'delivered' ? 'Delivered' : status === 'sent' ? 'Sent' : 'Sending…'}</div>
                )}
              </div>
            </div>
          );
        })}
      </div>
      {error && <div className="error sms-note">{error}</div>}
      {why ? <div className="sms-note" role="note">{why}</div> : (
        <div className="sms-compose">
          {usable.length > 1 && (
            <div className="sms-to">
              <span id="sms-to-label">To</span>
              <Select value={target} onChange={setTo} aria-label="Number to text"
                options={usable.map((n) => ({ value: n.value, label: displayPhone(n.value), hint: n.label ? labelText(n.label) : undefined }))} />
            </div>
          )}
          <div className="sms-input">
            <TextArea ref={input} grow rows={1} placeholder="Text message" aria-label={`Text message to ${first}`} aria-describedby={body.length >= COUNT_FROM ? 'sms-count' : undefined}
              aria-invalid={tooLong || undefined} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} />
            <button type="button" className="sms-send" onClick={submit} disabled={!ready} aria-label="Send text message" title="Send">
              <ArrowUp size={17} strokeWidth={2.75} aria-hidden />
            </button>
          </div>
          {body.length >= COUNT_FROM && (
            <div id="sms-count" className={`sms-count${tooLong ? ' over' : ''}`}>
              {body.length.toLocaleString()} of {MAX_CHARS.toLocaleString()} characters{tooLong ? '. Shorten it to send.' : ''}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
