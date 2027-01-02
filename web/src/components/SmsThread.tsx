import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent } from 'react';
import { Link } from 'react-router-dom';
import { ArrowUp, ChevronDown, Clock, FileText, ImagePlus, MessageCircle, Mic, Paperclip, Square, X, Smile } from 'lucide-react';
import { API_BASE, api, can } from '../lib/api';
import { useApp } from '../lib/app-context';
import { useLiveStamp } from '../lib/live';
import { flies, flyIn, glideToEnd, launchFrom, popIn, type Launch } from '../lib/sms-fly';
import { bigEmoji, EMOJI_RUN } from '../lib/big-emoji';
import { displayPhone } from '../lib/phone-display';
import { labelText } from '../lib/multi-values';
import { useSandbox } from '../lib/sandbox';
import { alertDialog } from './confirm';
import { TextArea } from '../lib/snippets';
import { dropPicture, isPdf, MAX_PICTURE_BYTES, MAX_PICTURES, preparePicture, sizeOf, uploadPictures, type TextPicture, voiceNote } from '../lib/text-pictures';
import { canRecord, MAX_SECONDS, startRecording, type Recording } from '../lib/voice-note';
import { useMediaQuery } from '../lib/use-mobile';
import { Loading } from './Loading';
import { EmojiPicker } from './EmojiPicker';
import { PhotoViewer } from './PhotoViewer';
import { SmsAddNumber } from './SmsAddNumber';
import { SmsSurveyButton } from './SmsSurveyButton';
import { SmsVideo } from './SmsVideo';
import { type ScheduledText, SendAt, SmsScheduled } from './SmsScheduled';
import { laterOk, localStamp } from '../lib/send-later';
import { Select } from './Select';
import { WhatsAppTemplate, type FilledTemplate } from './WhatsAppTemplate';
import { CHANNEL_NAMES, forWhatsApp, messageWord, type Channel } from '../lib/message-channels';
import { clock, RecordingWave, VoiceNote } from './VoiceNote';
import { EmptyState } from './settings';
import './sms-thread.css';

// A contact's text messages (the Texts tab on their page), drawn like a phone's
// messages app, with their WhatsApp and Signal messages when those are set up.
// The API (api/src/sms/) sends and receives through Twilio and signal-cli, and
// tells the page about each new or changed text through the contact's live
// updates, so the newest page is simply read again.

interface SmsMessage {
  id: string;
  channel: Channel;
  direction: 'inbound' | 'outbound';
  body: string | null;
  status: 'queued' | 'sent' | 'delivered' | 'failed' | 'received';
  error: string | null;
  from_number: string | null;
  to_number: string | null;
  sent_at: string;
  delivered_at: string | null;
  read_at: string | null;
  sender: { id: string; name: string | null } | null;
  media: { index: number; content_type: string; file_id?: string }[];
}
interface SmsNumber { value: string; label: string | null; ok: boolean; reason: string | null; shared_with?: { id: string; name: string | null }[]; first_text?: boolean; window_until?: string | null }
interface ChannelToUse { channel: Channel; numbers: SmsNumber[]; opted_out: boolean; used: boolean; ask?: boolean; paused?: string | null }
interface SmsPage {
  results: SmsMessage[]; // oldest first; the first page is the newest messages
  next: string | null;
  // what is set up here, and the channel to start on
  channels: ChannelToUse[];
  channel: Channel;
  // a reply seems to ask for no more texts, and whether this person may decide
  stop_asked: boolean;
  can_decide: boolean;
  can_send: boolean;
  can_send_pictures: boolean;
  from: string | null;
  // texts that wait for their time; with the newest page only
  scheduled?: ScheduledText[];
}
// A text on its way to the API, or one the API never took (error).
// known: the texts on screen when it was sent, so its own record is recognised
interface Pending { key: number; channel: Channel; template?: FilledTemplate; body: string; pictures: TextPicture[]; to: string; at: string; error: string | null; known: Set<string> }

// What of the attachments shows in the bubble. By SMS a PDF is a link under the words
const inBubble = (p: { channel: Channel; pictures: TextPicture[] }) => p.pictures.filter((x) => p.channel !== 'sms' || x.kind !== 'pdf');
const typeOf = (x: TextPicture) => (x.kind === 'audio' ? 'audio/mpeg' : x.kind === 'pdf' ? 'application/pdf' : 'image/jpeg');

const PAGE = 50;
const MAX_CHARS = 1600;
const COUNT_FROM = 1400;
// what the API ends the first text to someone with (api/src/sms/opt-out.ts)
const STOP_LINE = 'Reply STOP to opt out.';
const saysHowToStop = (body: string) => /\b(reply|text|send|txt)\W{1,3}STOP\b/i.test(body);
const withStopLine = (body: string) => (body ? `${body}\n${STOP_LINE}` : STOP_LINE);
// how far the conversation moves to show the times (px)
const TIME_PULL = 72;
// they move a third as far as the fingers; sms-thread.css has the same for trackpads
const PULL_RATIO = 1 / 3;
// a pause this long gets a new time heading
const GAP_MS = 60 * 60_000;

// what was typed but not sent, per contact, so looking at another tab keeps it
const drafts = new Map<string, string>();
const pictureDrafts = new Map<string, TextPicture[]>();

// Where someone had scrolled to when they left a contact's Texts tab. Back
// within three minutes, they find it there; otherwise it opens at its end.
// id, offset: the text at the top of the box, and how far it was from it
interface Place { at: number; id: string; offset: number; messages: SmsMessage[]; next: string | null }
const KEEP_PLACE_MS = 3 * 60_000;
const places = new Map<string, Place>();
function placeOf(contactId: string): Place | null {
  const p = places.get(contactId);
  places.delete(contactId);
  return p && Date.now() - p.at < KEEP_PLACE_MS ? p : null;
}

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

// one to three emojis on their own are drawn big, without the bubble
export const emojiClass = (words: string) => {
  const n = bigEmoji(words);
  return n ? ` emoji${n === 1 ? ' one' : ''}` : '';
};

// web addresses in a text open in a new tab
export function TextWithLinks({ text }: { text: string }) {
  return (
    <>
      {text.split(/(https?:\/\/[^\s<>"]*[^\s<>".,;:!?)\]}'])/g).map((part, i) => (i % 2 === 1
        ? <a key={i} href={part} target="_blank" rel="noopener noreferrer">{part}</a>
        : part.split(EMOJI_RUN).map((x, k) => (k % 2 === 1 ? <span key={`${i}-${k}`} className="sms-emoji">{x}</span> : x))))}
    </>
  );
}

const mediaUrl = (messageId: string, index: number) => `${API_BASE}/v1/sms/messages/${encodeURIComponent(messageId)}/media/${index}`;

// A picture as big as it gets in its bubble (sms-thread.css), so its place is
// there before it is read
const sized = (p: TextPicture | undefined) => {
  if (!p?.width || !p.height) return undefined;
  const k = Math.min(1, 320 / p.width, 320 / p.height);
  return { width: `${p.width * k}px`, aspectRatio: `${p.width} / ${p.height}` };
};

// mine: the pictures as they were sent from here. They stay in the bubble when
// the saved text comes back, so nothing is read or drawn again. id is null
// while the text is still being sent
export function Media({ message, onLoad, mine, sending }: { message: { id: string | null; media: SmsMessage['media'] }; onLoad?: () => void; mine?: TextPicture[]; sending?: boolean }) {
  const [broken, setBroken] = useState<Set<number>>(new Set());
  const [photo, setPhoto] = useState<{ src: string; thumb: HTMLImageElement } | null>(null);
  return (
    <>
      {photo && <PhotoViewer {...photo} onClose={() => setPhoto(null)} />}
      {message.media.map((m, i) => {
        const own = mine?.[i];
        const link = message.id ? mediaUrl(message.id, m.index) : undefined;
        const url = own?.url ?? link ?? '';
        // some kinds of sound do not play in every browser (an iPhone's amr): those open as a file
        const audio = /^audio\//i.test(m.content_type) && !broken.has(m.index);
        if (audio) {
          return <VoiceNote key={m.index} className={`sms-bubble${sending ? ' sending' : ''}`} src={url} file={own?.file} label="Voice note" onError={() => setBroken((s) => new Set(s).add(m.index))} />;
        }
        // the API gives a phone's 3GPP and QuickTime videos as MP4
        const video = /^video\//i.test(m.content_type) && !broken.has(m.index);
        if (video) {
          // an address of its own: a browser may have kept the original, which does not play
          return <SmsVideo key={m.index} src={`${url}?as=mp4`} onLoad={onLoad} onError={() => setBroken((x) => new Set(x).add(m.index))} />;
        }
        const image = /^image\/(jpe?g|png|gif|webp)$/i.test(m.content_type) && !broken.has(m.index);
        return image ? (
          <a key={m.index} className={`sms-image${sending ? ' sending' : ''}`} href={link ?? url} target="_blank" rel="noopener noreferrer" aria-haspopup="dialog" onClick={(e) => {
            const thumb = e.currentTarget.querySelector('img');
            // with a key held it opens in a new tab, like any link
            if (!thumb || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) return;
            e.preventDefault();
            // the phone's keyboard goes, and does not come back when the picture closes
            if (document.activeElement instanceof HTMLElement && document.activeElement.matches('input, textarea')) document.activeElement.blur();
            // tapped while it still loads: as soon as it is there
            if (thumb.naturalWidth) setPhoto({ src: url, thumb });
            else thumb.decode().then(() => { if (thumb.isConnected) setPhoto({ src: url, thumb }); }, () => undefined);
          }}>
            <img src={url} alt="Picture in this text" style={sized(own)} onLoad={onLoad} onError={() => setBroken((s) => new Set(s).add(m.index))} />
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

export function SmsThread({ contactId, contactName, about, archived, highlight, highlightTop, onSent }: {
  contactId: string;
  contactName: string;
  // the record this is the Texts tab of, when that is not the contact: a survey texted here is about it
  about?: { object: string; id: string };
  archived: boolean;
  // a text opened from a link: scrolled to and marked, older texts loaded until it is there
  highlight?: string | null;
  // at the top of the box (where a conversation in Activity starts), not in the middle
  highlightTop?: boolean;
  // after a text was sent, for the tab's count
  onSent?: () => void;
}) {
  const { me } = useApp();
  const sandbox = useSandbox();
  const stamp = useLiveStamp();
  // no Shift key on a phone's keyboard: there Enter adds a line, as in Messages
  const touch = useMediaQuery('(pointer: coarse)');

  const [page, setPage] = useState<SmsPage | null>(null);
  // the place to go back to; a text opened from a link comes first
  const [place] = useState(() => (highlight ? null : placeOf(contactId)));
  const [messages, setMessages] = useState<SmsMessage[]>(place?.messages ?? []);
  const [next, setNext] = useState<string | null>(place?.next ?? null);
  const [error, setError] = useState<string | null>(null);
  const [olderError, setOlderError] = useState<string | null>(null);
  const [pending, setPending] = useState<Pending[]>([]);
  const [readAgain, setReadAgain] = useState(0);
  const focusInput = useRef(false);
  const [text, setTextState] = useState(() => drafts.get(contactId) ?? '');
  const [pictures, setPicturesState] = useState<TextPicture[]>(() => pictureDrafts.get(contactId) ?? []);
  const [preparing, setPreparing] = useState(0);
  const [pictureError, setPictureError] = useState<string | null>(null);
  const [to, setTo] = useState('');
  // when to send what is in the message box; null: now
  const [later, setLater] = useState<string | null>(null);
  const [scheduling, setScheduling] = useState(false);
  const setText = (v: string) => {
    setTextState(v);
    if (v) drafts.set(contactId, v);
    else drafts.delete(contactId);
  };

  // the latest list, for pictures that get ready one after another
  const picturesRef = useRef(pictures);
  const setPictures = (list: TextPicture[]) => {
    picturesRef.current = list;
    setPicturesState(list);
    if (list.length) pictureDrafts.set(contactId, list);
    else pictureDrafts.delete(contactId);
  };
  const picker = useRef<HTMLInputElement>(null);

  const box = useRef<HTMLDivElement>(null);
  // a text just sent, on its way out of the message box (lib/sms-fly.ts)
  const launch = useRef<Launch | null>(null);
  // a text keeps the key it had while it was sent, so its bubble is not drawn anew
  const sentKeys = useRef(new Map<string, string>());
  const sentPictures = useRef(new Map<string, TextPicture[]>());
  useEffect(() => {
    const sent = sentPictures.current;
    return () => { for (const list of sent.values()) list.forEach(dropPicture); };
  }, []);
  const input = useRef<HTMLTextAreaElement>(null);
  const atBottom = useRef(!place);
  // held at that place while pictures load, until the person scrolls
  const holding = useRef<Pick<Place, 'id' | 'offset'> | null>(place);
  // the box's height, its contents' height, and how far from the end it was, when last looked at
  const seen = useRef({ height: 0, all: 0, fromEnd: 0 });
  // far enough from the end for the button that goes there
  const [away, setAway] = useState(false);
  // the height before older texts went in above, so the view stays where it was
  const heightBefore = useRef<number | null>(null);
  const loadingOlder = useRef(false);
  const [showOlderSpinner, setShowOlderSpinner] = useState(false);
  const keys = useRef(0);
  const current = useRef<{ messages: SmsMessage[]; contactId: string }>({ messages: [], contactId });
  current.current = { messages, contactId };
  const nextRef = useRef(next);
  nextRef.current = next;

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
  }, [url, stamp, takeNewest, readAgain]);
  // a number was just added: on to writing the text
  useEffect(() => {
    if (!focusInput.current || !page?.channels.some((c) => c.numbers.length)) return;
    focusInput.current = false;
    input.current?.focus({ preventScroll: true });
  }, [page]);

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
  // Keeps the thread where it belongs as it gets taller: at its end, or at the
  // place someone came back to.
  const settle = useCallback(() => {
    const el = box.current;
    const h = holding.current;
    if (!el) return;
    const look = () => { seen.current = { height: el.clientHeight, all: el.scrollHeight, fromEnd: el.scrollHeight - el.scrollTop - el.clientHeight }; };
    // The box itself got shorter or taller (the keyboard, pictures to send):
    // the texts at its bottom stay there, wherever it was scrolled to.
    if (seen.current.height && el.clientHeight !== seen.current.height) {
      el.scrollTop = el.scrollHeight - el.clientHeight - (atBottom.current ? 0 : seen.current.fromEnd);
      const text = h && document.getElementById(`sms-${h.id}`);
      if (text) h.offset = text.getBoundingClientRect().top - el.getBoundingClientRect().top;
      look();
      return;
    }
    if (h) {
      const text = document.getElementById(`sms-${h.id}`);
      if (text) {
        el.scrollTop += text.getBoundingClientRect().top - el.getBoundingClientRect().top - h.offset;
        look();
        return;
      }
      holding.current = null; // it is gone: the end, as on a first visit
      atBottom.current = true;
    }
    if (atBottom.current) toBottom();
    look();
  }, []);
  const onMedia = settle;
  // whether the message box had the keyboard open when the button was pressed
  const typing = useRef(false);
  function toEnd() {
    const el = box.current;
    if (!el) return;
    holding.current = null;
    el.scrollTo({ top: el.scrollHeight, behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
    if (!touch || typing.current) input.current?.focus({ preventScroll: true });
  }

  // On a phone the tab fills the screen and only the conversation scrolls
  // (sms-thread.css). Small screens, and any phone while its keyboard is open,
  // get a one-line header; with the keyboard open that is only the name, there
  // are no tabs, and the page is only as tall as
  // what is left above it, so the message box stays in sight.
  const small = useMediaQuery('(max-width: 359px), (max-width: 767px) and (max-height: 600px)');
  const phone = useMediaQuery('(max-width: 767px)');
  useLayoutEffect(() => {
    if (!phone) return;
    const root = document.documentElement;
    const vv = window.visualViewport;
    // The keyboard is open when a box here has focus and the screen is much
    // shorter than its tallest at this width. Compared with that, not with the
    // window's height: some browsers shrink the window for the keyboard too.
    let width = window.innerWidth;
    let was = false;
    let tallest = Math.max(window.innerHeight, vv?.height ?? 0);
    const fit = () => {
      if (window.innerWidth !== width) { // turned on its side
        width = window.innerWidth;
        tallest = 0;
      }
      tallest = Math.max(tallest, window.innerHeight, vv?.height ?? 0);
      const at = document.activeElement;
      const typing = !!vv && vv.scale < 1.05 && tallest - vv.height > 120 && !!at?.matches('.sms-thread :is(textarea, input)');
      root.classList.toggle('sms-typing', typing);
      root.classList.toggle('sms-compact', small || typing);
      const closed = was && !typing;
      was = typing;
      if (closed && window.scrollY !== 0) window.scrollTo(0, 0);
      if (!typing) return;
      root.style.setProperty('--sms-room', `${Math.round(vv.height)}px`);
      // iOS moves the whole page up for the keyboard: back to the top
      if (window.scrollY !== 0) window.scrollTo(0, 0);
    };
    fit();
    vv?.addEventListener('resize', fit);
    vv?.addEventListener('scroll', fit);
    window.addEventListener('scroll', fit);
    document.addEventListener('focusin', fit);
    return () => {
      vv?.removeEventListener('resize', fit);
      vv?.removeEventListener('scroll', fit);
      window.removeEventListener('scroll', fit);
      document.removeEventListener('focusin', fit);
      root.classList.remove('sms-typing', 'sms-compact');
      root.style.removeProperty('--sms-room');
    };
  }, [phone, small]);

  const shownHighlight = useRef<string | null>(null);
  // the newest text when last looked; null before the first
  const lastSeen = useRef<string | null>(null);
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    // A new text: someone at the end goes along with it, wherever they came
    // from; anyone further up stays where they are.
    if (page && lastSeen.current !== null && (messages[messages.length - 1]?.id ?? '') !== lastSeen.current) {
      if (seen.current.fromEnd < 40) {
        holding.current = null;
        atBottom.current = true;
      } else if (!pending.length) atBottom.current = false;
    }
    if (heightBefore.current !== null) {
      el.scrollTop = el.scrollHeight - heightBefore.current;
      heightBefore.current = null;
      if (!highlight || shownHighlight.current === highlight) return;
    }
    if (highlight && shownHighlight.current !== highlight) {
      const bubble = document.getElementById(`sms-${highlight}`);
      if (bubble) {
        shownHighlight.current = highlight;
        // only the thread scrolls, never the page
        const topOf = (x: Element) => x.getBoundingClientRect().top - el.getBoundingClientRect().top;
        // its day, when it is the first of one, is above it in the same item
        el.scrollTop += highlightTop ? topOf(bubble.closest('.sms-item') ?? bubble) - 8 : topOf(bubble) - el.clientHeight / 2;
        // held there while the pictures above it load
        holding.current = { id: highlight, offset: topOf(bubble) };
        atBottom.current = false;
        settle();
        return;
      }
    }
    settle();
  }, [messages, pending, highlight, highlightTop, page, settle]);
  useLayoutEffect(() => {
    const from = launch.current;
    const el = box.current;
    if (!from || !el || !pending.length) return;
    launch.current = null;
    const rows = el.querySelectorAll<HTMLElement>('.sms-row');
    const thread = el.closest<HTMLElement>('.sms-thread');
    if (thread && rows.length) void flyIn(thread, el, rows[rows.length - 1]!, from);
  }, [pending]);
  // texts that came in while the conversation is open and at its end
  useLayoutEffect(() => {
    const el = box.current;
    const before = lastSeen.current;
    if (!page) return; // what was kept from the last visit, not read again yet
    lastSeen.current = messages[messages.length - 1]?.id ?? '';
    if (!el || before === null || !atBottom.current || holding.current) return;
    const from = before ? messages.findIndex((m) => m.id === before) + 1 : 0;
    if (before && !from) return;
    const rows = messages.slice(from).slice(-5).filter((m) => !sentKeys.current.has(m.id))
      .map((m) => document.getElementById(`sms-${m.id}`)).filter((r) => r !== null);
    if (rows.length) void popIn(el, rows, settle);
  }, [messages, page, settle]);
  // the text to show is older than what is loaded: on to the page before, up to a thousand texts
  const looked = useRef(0);
  useEffect(() => {
    if (!highlight || !page || !next || olderError || shownHighlight.current === highlight || looked.current >= 20) return;
    looked.current += 1;
    void loadOlder();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [highlight, page, next, olderError]);

  function onScroll() {
    const el = box.current;
    if (!el) return;
    // the keyboard resizing the box is not the person scrolling
    if (seen.current.height && el.clientHeight !== seen.current.height) return settle();
    // nor is a picture that loads, or is drawn again, at the end
    if (atBottom.current && !holding.current && el.scrollHeight !== seen.current.all) return settle();
    const left = el.scrollHeight - el.scrollTop - el.clientHeight;
    seen.current = { height: el.clientHeight, all: el.scrollHeight, fromEnd: left };
    atBottom.current = !holding.current && left < 40;
    setAway(left > 160);
    if (el.scrollTop < 200 && !olderError) void loadOlder();
  }

  // The channel stays while something is typed, also when they write on another
  // one meanwhile: nobody sends it somewhere they did not mean to.
  const [picked, setPicked] = useState<Channel | null>(null);
  const [held, setHeld] = useState<Channel | null>(null);
  const has = (c: Channel | null) => page?.channels.find((x) => x.channel === c);
  const via = has(picked) ?? has(held) ?? has(page?.channel ?? null) ?? page?.channels[0];
  const channel: Channel = via?.channel ?? 'sms';
  const drafting = !!text || pictures.length > 0;
  useEffect(() => { setHeld(drafting ? channel : null); }, [drafting, channel]);
  const numbers = via?.numbers;
  const usable = useMemo(() => (numbers ?? []).filter((n) => n.ok), [numbers]);
  // whether something can go out on a channel, to a number of theirs
  const reaches = (c: Channel, number: string) => !!has(c) && !has(c)!.opted_out && has(c)!.numbers.some((n) => n.ok && n.value === number);
  // the number the conversation is on: the one picked, else the last one used, else the first
  const lastUsed = (() => {
    for (let i = messages.length - 1; i >= 0; i--) {
      const m = messages[i]!;
      if (m.channel !== channel) continue;
      const n = m.direction === 'inbound' ? m.from_number : m.to_number;
      if (n && usable.some((u) => u.value === n)) return n;
    }
    return null;
  })();
  const target = (usable.some((n) => n.value === to) ? to : null) ?? lastUsed ?? usable[0]?.value ?? '';

  async function addPictures(files: File[]) {
    setPictureError(null);
    setPreparing((n) => n + 1);
    try {
      for (const file of files) {
        if (picturesRef.current.length >= MAX_PICTURES) throw new Error(`A text can have at most ${MAX_PICTURES} attachments.`);
        const p = await preparePicture(file);
        if (sizeOf([...picturesRef.current, p]) > MAX_PICTURE_BYTES) {
          dropPicture(p);
          throw new Error(`${file.name || 'This picture'} does not fit: the pictures in one text can be 5 MB in all.`);
        }
        setPictures([...picturesRef.current, p]);
      }
    } catch (err) {
      setPictureError((err as Error).message);
    } finally {
      setPreparing((n) => n - 1);
      input.current?.focus();
    }
  }

  function removePicture(p: TextPicture) {
    dropPicture(p);
    setPictures(picturesRef.current.filter((x) => x.key !== p.key));
    setPictureError(null);
    input.current?.focus();
  }

  const imagesIn = (d: DataTransfer | null) => [...(d?.files ?? [])].filter((f) => f.type.startsWith('image/') || isPdf(f));
  function onPaste(e: ClipboardEvent<HTMLTextAreaElement>) {
    const files = imagesIn(e.clipboardData);
    if (!files.length || !page?.can_send_pictures) return;
    e.preventDefault();
    void addPictures(files);
  }
  // ---- a voice note ----
  const [recording, setRecording] = useState<'starting' | 'on' | null>(null);
  const [seconds, setSeconds] = useState(0);
  const recorder = useRef<Recording | null>(null);
  const gone = useRef(false);
  // the microphone never stays on after leaving the tab
  useEffect(() => {
    gone.current = false;
    return () => {
      gone.current = true;
      recorder.current?.cancel();
      recorder.current = null;
    };
  }, []);

  async function record() {
    setPictureError(null);
    setSeconds(0);
    setRecording('starting');
    try {
      const r = await startRecording(() => void finishRecording());
      if (gone.current) return r.cancel();
      recorder.current = r;
      setRecording('on');
    } catch (err) {
      setRecording(null);
      setPictureError((err as Error).message);
    }
  }

  function cancelRecording() {
    recorder.current?.cancel();
    recorder.current = null;
    setRecording(null);
    input.current?.focus();
  }

  async function finishRecording() {
    const r = recorder.current;
    if (!r) return;
    recorder.current = null;
    setRecording(null);
    setPreparing((n) => n + 1);
    try {
      const file = await r.stop();
      if (!file) throw new Error('Nothing was recorded.');
      const note = voiceNote(file);
      if (picturesRef.current.length >= MAX_PICTURES || sizeOf([...picturesRef.current, note]) > MAX_PICTURE_BYTES) {
        dropPicture(note);
        throw new Error('The voice note does not fit in this text. Remove a picture first.');
      }
      setPictures([...picturesRef.current, note]);
    } catch (err) {
      setPictureError((err as Error).message);
    } finally {
      setPreparing((n) => n - 1);
      input.current?.focus();
    }
  }

  const finishRef = useRef(finishRecording);
  finishRef.current = finishRecording;
  useEffect(() => {
    if (recording !== 'on') return;
    const began = Date.now();
    const t = setInterval(() => {
      const s = Math.floor((Date.now() - began) / 1000);
      setSeconds(Math.min(s, MAX_SECONDS));
      if (s >= MAX_SECONDS) void finishRef.current();
    }, 250);
    return () => clearInterval(t);
  }, [recording]);

  // ---- the times ----
  // Pulling the conversation to the left shows when each text was sent, as in
  // Messages: two fingers on a trackpad, one on a touch screen. It goes back
  // by itself.
  // With a trackpad the times are out for as long as the fingers are down. A
  // page is not told when they lift, but the browser's own scrolling knows: so
  // the times are a real scroll to the side that springs back (scroll snap in
  // the stylesheet), and what stays in place is moved along with it.
  const springs = !touch && typeof CSS !== 'undefined' && CSS.supports('animation-timeline: scroll(nearest x)');
  const loaded = !!page;
  // the newest text stays in sight when the box gets shorter (the keyboard, pictures added)
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const o = new ResizeObserver(settle);
    o.observe(el);
    if (el.firstElementChild) o.observe(el.firstElementChild);
    const moved = () => { holding.current = null; };
    const by = ['wheel', 'touchstart', 'pointerdown', 'keydown'] as const;
    by.forEach((e) => el.addEventListener(e, moved, { passive: true }));
    return () => {
      o.disconnect();
      by.forEach((e) => el.removeEventListener(e, moved));
    };
  }, [loaded, settle]);
  // A finger swiped down from the conversation onto the message box puts the
  // keyboard away, as in Messages. There it follows the finger; a page can only
  // close it, so it goes as soon as the finger is over the box.
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let last = 0;
    const start = (e: TouchEvent) => { last = e.touches[0]!.clientY; };
    const move = (e: TouchEvent) => {
      const y = e.touches[0]!.clientY;
      const down = y > last;
      last = y;
      const at = document.activeElement;
      if (down && e.touches.length === 1 && y >= el.getBoundingClientRect().bottom && at instanceof HTMLElement
        && at.matches('textarea, input') && el.parentElement?.contains(at)) at.blur();
    };
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    return () => {
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
    };
  }, [loaded]);
  // On a phone a drag on the message box does nothing: iOS would slide the
  // whole page under the keyboard. A draft too long for the box still scrolls
  // inside it, as do the emojis and the pictures to send.
  const [compose, setCompose] = useState<HTMLDivElement | null>(null);
  useEffect(() => {
    if (!compose || !phone) return;
    let last = 0;
    const start = (e: TouchEvent) => { last = e.touches[0]!.clientY; };
    const move = (e: TouchEvent) => {
      const y = e.touches[0]!.clientY;
      const by = y - last;
      last = y;
      if (!e.cancelable) return; // already scrolling the draft
      const at = e.target instanceof Element ? e.target : null;
      if (at?.closest('.emoji-picker, .sms-pictures')) return;
      if (at instanceof HTMLTextAreaElement && (by > 0 ? at.scrollTop > 0 : by < 0 && at.scrollTop + at.clientHeight < at.scrollHeight - 1)) return;
      e.preventDefault();
    };
    compose.addEventListener('touchstart', start, { passive: true });
    compose.addEventListener('touchmove', move, { passive: false });
    return () => {
      compose.removeEventListener('touchstart', start);
      compose.removeEventListener('touchmove', move);
    };
  }, [compose, phone]);
  // leaving the tab: remember the place, unless it was the end
  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    return () => {
      if (el.scrollHeight - el.scrollTop - el.clientHeight < 40) return;
      const top = el.getBoundingClientRect().top;
      const text = [...el.querySelectorAll<HTMLElement>('.sms-row[id]')].find((t) => t.getBoundingClientRect().bottom > top);
      if (text) places.set(contactId, { at: Date.now(), id: text.id.slice(4), offset: text.getBoundingClientRect().top - top, messages: current.current.messages, next: nextRef.current });
    };
  }, [loaded, contactId]);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    let pull = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const show = (px: number, dragging: boolean) => {
      pull = Math.max(0, Math.min(TIME_PULL, px));
      el.classList.toggle('pulling', dragging);
      el.style.setProperty('--pull', `${pull}px`);
    };

    // A trackpad where the browser cannot do it (springs, below): sideways pulls and up and down scrolls, in one movement.
    const wheel = (e: WheelEvent) => {
      if (springs || e.ctrlKey || e.deltaMode !== 0) return; // zooming, or a mouse wheel in lines
      const starts = e.deltaX > 0 && e.deltaX > Math.abs(e.deltaY) * 0.6;
      if (pull === 0 && !starts) return;
      // Stopped, or the browser may go forward or back a page; then the up and
      // down part is ours too. Once it scrolls by itself it cannot be stopped.
      if (e.cancelable) {
        e.preventDefault();
        el.scrollTop += e.deltaY;
      }
      show(pull + e.deltaX * PULL_RATIO, true);
      clearTimeout(timer);
      timer = setTimeout(() => show(0, false), 600);
    };

    // Touch: the browser scrolls when the finger starts up or down (it says so
    // with pointercancel) and the sideways part is read along with it. When it
    // starts sideways the browser leaves it all to us (touch-action: pan-y), so
    // up and down is done here, gliding on after the finger lifts.
    // x0, y0: where it started. zero: where the pull began, once there is one.
    // y, at, speed: the last move, for scrolling and gliding on
    let finger: { id: number; x0: number; y0: number; zero: number | null; y: number; at: number; speed: number } | null = null;
    let byBrowser = false;
    let glide = 0;
    const touchOf = (e: TouchEvent) => [...e.changedTouches].find((t) => t.identifier === finger?.id);
    const start = (e: TouchEvent) => {
      cancelAnimationFrame(glide);
      if (e.touches.length > 1) return end();
      // on a voice note the finger picks where to play from, so the times stay put
      if (e.target instanceof Element && e.target.closest('.voice-note')) return;
      const t = e.changedTouches[0]!;
      byBrowser = false;
      finger = { id: t.identifier, x0: t.clientX, y0: t.clientY, zero: null, y: t.clientY, at: e.timeStamp, speed: 0 };
    };
    const taken = (e: PointerEvent) => { if (e.pointerType === 'touch') byBrowser = true; };
    const move = (e: TouchEvent) => {
      const f = finger;
      const t = f && touchOf(e);
      if (!f || !t) return;
      const down = t.clientY - f.y;
      const ms = Math.max(1, e.timeStamp - f.at);
      f.y = t.clientY;
      f.at = e.timeStamp;
      if (f.zero === null) {
        f.x0 = Math.max(f.x0, t.clientX);
        const left = f.x0 - t.clientX;
        // a scroll that drifts a little to the side is only a scroll
        if (left < (byBrowser ? 24 : 8) || (!byBrowser && left < Math.abs(t.clientY - f.y0))) return;
        f.zero = t.clientX;
      }
      show((f.zero - t.clientX) * PULL_RATIO, true);
      if (byBrowser) return;
      el.scrollTop -= down;
      f.speed = f.speed * 0.6 - (down / ms) * 0.4;
    };
    const end = (e?: TouchEvent) => {
      if (!finger || (e && !touchOf(e))) return;
      let speed = !byBrowser && finger.zero !== null && e && e.timeStamp - finger.at < 80 ? finger.speed : 0;
      finger = null;
      show(0, false);
      let last = performance.now();
      const step = (now: number) => {
        const ms = now - last;
        last = now;
        el.scrollTop += speed * ms;
        speed *= 0.996 ** ms;
        if (Math.abs(speed) > 0.02) glide = requestAnimationFrame(step);
      };
      if (Math.abs(speed) > 0.1) glide = requestAnimationFrame(step);
    };
    el.addEventListener('wheel', wheel, { passive: false });
    el.addEventListener('touchstart', start, { passive: true });
    el.addEventListener('touchmove', move, { passive: true });
    el.addEventListener('touchend', end);
    el.addEventListener('touchcancel', end);
    el.addEventListener('pointercancel', taken);
    return () => {
      clearTimeout(timer);
      cancelAnimationFrame(glide);
      el.removeEventListener('wheel', wheel);
      el.removeEventListener('touchstart', start);
      el.removeEventListener('touchmove', move);
      el.removeEventListener('touchend', end);
      el.removeEventListener('touchcancel', end);
      el.removeEventListener('pointercancel', taken);
    };
  }, [loaded, springs]);

  const [dropping, setDropping] = useState(false);
  function onDragOver(e: DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault(); // else the browser leaves the page to open the file
    if (canPicture) setDropping(true);
  }
  function onDrop(e: DragEvent) {
    if (!e.dataTransfer.types.includes('Files')) return;
    e.preventDefault();
    setDropping(false);
    if (!canPicture) return;
    const files = imagesIn(e.dataTransfer);
    if (files.length) void addPictures(files);
    else setPictureError('Only pictures, GIFs and PDFs can be dropped here.');
  }

  const [emojis, setEmojis] = useState(false);
  // where the emoji went in, to put the cursor after it once it is drawn
  const caret = useRef<number | null>(null);
  function addEmoji(emoji: string, keepOpen: boolean) {
    const el = input.current;
    const from = el?.selectionStart ?? text.length;
    const till = el?.selectionEnd ?? from;
    setText(text.slice(0, from) + emoji + text.slice(till));
    caret.current = from + emoji.length;
    if (!keepOpen) closeEmojis();
  }
  // a survey's link, apart from the words before it
  function addLink(url: string) {
    const at = input.current?.selectionStart ?? text.length;
    const link = `${at > 0 && !/\s/.test(text[at - 1]!) ? ' ' : ''}${url}`;
    setText(text.slice(0, at) + link + text.slice(at));
    caret.current = at + link.length;
    input.current?.focus();
  }
  function closeEmojis() {
    setEmojis(false);
    input.current?.focus();
  }
  useLayoutEffect(() => {
    if (caret.current === null) return;
    input.current?.setSelectionRange(caret.current, caret.current);
    caret.current = null;
  }, [text]);

  // sending goes to the end
  async function send(on: Channel, body: string, number: string, pics: TextPicture[] = [], template?: FilledTemplate) {
    const item: Pending = { key: ++keys.current, channel: on, template, body, pictures: pics, to: number, at: new Date().toISOString(), error: null, known: new Set(current.current.messages.map((m) => m.id)) };
    holding.current = null;
    atBottom.current = true;
    setPending((l) => [...l, item]);
    try {
      const files = await uploadPictures(pics, contactId);
      const sent = await api<SmsMessage>('POST', url, { ...(template ? { template: { sid: template.sid, variables: template.variables }, ...(template.agreed ? { agreed: true } : {}) } : { body }), to: number, channel: on, ...(files.length ? { files } : {}) });
      sentKeys.current.set(sent.id, `pending-${item.key}`);
      sentPictures.current.set(sent.id, inBubble(item)); // dropped when the tab closes
      setPending((l) => l.filter((x) => x.key !== item.key));
      // live updates may have brought it already, perhaps with a newer status
      setMessages((old) => (old.some((m) => m.id === sent.id) ? old : [...old, sent]));
      onSent?.();
    } catch (err) {
      setPending((l) => l.map((x) => (x.key === item.key ? { ...x, error: (err as Error).message } : x)));
    }
  }

  // other contacts with the number being texted: its texts show on their Texts tab too
  const shared = usable.find((n) => n.value === target)?.shared_with ?? [];

  const body = text.trim();
  // the first text to a number gets a line on how to opt out
  const addsStop = !!usable.find((n) => n.value === target)?.first_text && !saysHowToStop(body);
  const maxChars = addsStop ? MAX_CHARS - STOP_LINE.length - 1 : MAX_CHARS;
  const tooLong = body.length > maxChars;
  const blocked = !page || archived || !via || via.opted_out || !page.can_send || usable.length === 0;
  // WhatsApp takes free words for 24 hours after their last message, then only templates
  const until = usable.find((n) => n.value === target)?.window_until;
  const templateOnly = channel === 'whatsapp' && !blocked && !(until && new Date(until) > new Date());
  const gifs = channel === 'whatsapp' && pictures.some((x) => x.file?.type === 'image/gif');
  const ready = !blocked && (!!body || pictures.length > 0) && !preparing && !tooLong && !!target && !gifs && !templateOnly && !scheduling && (later === null || laterOk(later));
  // a voice note on its own takes the place of the message box, as in Messages
  const voice = pictures.length === 1 && pictures[0]!.kind === 'audio' && !text && !preparing ? pictures[0]! : null;
  const canPicture = !blocked && !templateOnly && !!page?.can_send_pictures;

  // on its way to the end, before the text leaves the message box
  const gliding = useRef(false);
  // It waits on the server; the message box keeps it when that fails.
  async function schedule(at: string) {
    const pics = pictures;
    setScheduling(true);
    setPictureError(null);
    try {
      const files = await uploadPictures(pics, contactId);
      await api('POST', `${url}/scheduled`, { body, to: target, channel, send_at: new Date(at).toISOString(), ...(files.length ? { files } : {}) });
      const now = drafts.get(contactId) ?? '';
      if (gone.current) { // left the tab meanwhile: only its draft is left to clear
        if (now === text) drafts.delete(contactId);
        pictureDrafts.delete(contactId);
        return;
      }
      setText(now.startsWith(text) ? now.slice(text.length) : now);
      setPictures(picturesRef.current.filter((p) => !pics.includes(p)));
      pics.forEach(dropPicture);
      setLater(null);
      holding.current = null;
      atBottom.current = true;
      setReadAgain((n) => n + 1);
    } catch (err) {
      setPictureError((err as Error).message);
    } finally {
      setScheduling(false);
      input.current?.focus({ preventScroll: true });
    }
  }

  async function submit() {
    if (!ready || gliding.current) return;
    if (later !== null) return schedule(later);
    const el = box.current;
    // now, not after the scroll: a phone opens its keyboard only for a tap
    input.current?.focus({ preventScroll: true });
    if (el && flies() && el.scrollHeight - el.scrollTop - el.clientHeight > 2) {
      gliding.current = true;
      holding.current = null;
      await glideToEnd(el);
      gliding.current = false;
    }
    launch.current = el?.parentElement ? launchFrom(el.parentElement, el) : null;
    const shown = [...(el?.parentElement?.querySelectorAll<HTMLImageElement>('.sms-pictures li:not(.voice) img') ?? [])];
    pictures.filter((p) => p.kind === 'image').forEach((p, i) => { p.width = shown[i]?.naturalWidth; p.height = shown[i]?.naturalHeight; });
    // what was typed or added during the scroll stays, for the next text
    const now = drafts.get(contactId) ?? '';
    setText(now.startsWith(text) ? now.slice(text.length) : '');
    setPictures(picturesRef.current.filter((p) => !pictures.includes(p)));
    setPictureError(null);
    const parts = channel === 'whatsapp' ? forWhatsApp(body, pictures) : [{ body, pictures }];
    void (async () => { for (const x of parts) await send(channel, x.body, target, x.pictures); })();
    input.current?.focus({ preventScroll: true });
  }

  const [deciding, setDeciding] = useState(false);
  async function decide(optOut: boolean) {
    setDeciding(true);
    try {
      await api('POST', `${url}/stop-asked`, { opt_out: optOut });
      setError(null);
      setReadAgain((n) => n + 1);
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setDeciding(false);
    }
  }

  function onKeyDown(e: KeyboardEvent<HTMLTextAreaElement>) {
    if (e.key !== 'Enter' || e.defaultPrevented || e.nativeEvent.isComposing) return;
    if (e.shiftKey || (touch && !e.metaKey && !e.ctrlKey)) return;
    e.preventDefault();
    void submit();
  }

  if (!page) {
    return error ? <div className="error">{error}</div> : <Loading />;
  }

  // the record the API made for a text still being sent can arrive first: one bubble, not two
  const shownPending = pending.filter((p) => {
    if (p.error) return true;
    const made = messages.find((m) => m.direction === 'outbound' && !p.known.has(m.id) && m.channel === p.channel && m.media.length === inBubble(p).length
      // a PDF is a link under the words by then
      && (p.channel === 'sms' && p.pictures.some((x) => x.kind === 'pdf') ? (m.body ?? '').startsWith(p.body) && (m.body ?? '').includes('/files/') : (m.body ?? '') === p.body || (m.body ?? '') === withStopLine(p.body)));
    if (made && !sentKeys.current.has(made.id) && ![...sentKeys.current.values()].includes(`pending-${p.key}`)) {
      sentKeys.current.set(made.id, `pending-${p.key}`);
      sentPictures.current.set(made.id, inBubble(p));
    }
    return !made;
  });
  type Row = { key: string; channel: Channel; out: boolean; at: string; who: string; message?: SmsMessage; pending?: Pending };
  const rows: Row[] = [
    ...messages.map((m) => ({ key: sentKeys.current.get(m.id) ?? m.id, channel: m.channel, out: m.direction === 'outbound', at: m.sent_at, who: m.direction === 'outbound' ? m.sender?.id ?? 'crm' : 'them', message: m })),
    ...shownPending.map((p) => ({ key: `pending-${p.key}`, channel: p.channel, out: true, at: p.at, who: me.user?.id ?? 'crm', pending: p }))
  ];
  const lastOut = [...rows].reverse().find((r) => r.out)?.key;
  const senderName = (r: Row) => (!r.out ? contactName : r.pending || r.message?.sender?.id === me.user?.id ? 'You' : r.message?.sender?.name
    // nothing automatic goes out on Signal: one without a sender was written on the linked phone
    ?? (r.channel === 'signal' ? 'Sent from the phone' : 'Sent automatically'));

  function numberSaved() {
    focusInput.current = !touch;
    setReadAgain((n) => n + 1);
  }
  const canSetUp = can(me, 'integrations');
  const settingsLink = canSetUp && !sandbox ? <Link to="/settings/text-messages">Settings &gt; Text messages</Link> : null;
  const first = contactName || 'This contact';
  const why = archived ? 'This contact is archived. Restore it to send a text.'
    : !via ? (sandbox ? 'Texting is off in the sandbox.'
      : settingsLink ? <>Texting is not set up yet. Set it up in {settingsLink}.</> : 'Texting is not set up yet. Ask an admin to set it up.')
    : via.opted_out ? `${first} opted out of ${channel === 'sms' ? 'text' : CHANNEL_NAMES[channel]} messages, so ${channel === 'sms' ? 'texts' : 'messages'} to them are blocked.`
    : !page.can_send ? 'Your role cannot send text messages.'
    : usable.length === 0 ? (via.numbers.length === 0 ? <SmsAddNumber contactId={contactId} contactName={contactName} onSaved={numberSaved} />
      : `No number here can get ${channel === 'sms' ? 'texts' : `${CHANNEL_NAMES[channel]} messages`}. ${via.numbers.map((n) => `${displayPhone(n.value)}: ${n.reason ?? 'not usable'}`).join('. ')}`)
    : null;

  const laterButton = channel !== 'signal' && (
    <button type="button" className={`sms-attach${later === null ? '' : ' on'}`} aria-pressed={later !== null} aria-label={later === null ? 'Send later' : 'Send now instead'} title={later === null ? 'Send later' : 'Send now instead'}
      onMouseDown={(e) => e.preventDefault() /* the message box keeps the focus, and a phone its keyboard */}
      onClick={() => {
        if (later !== null) return setLater(null);
        setLater(localStamp(new Date(Date.now() + 60 * 60_000)));
      }}><Clock size={18} aria-hidden /></button>
  );

  // why is then the form that adds one
  const noNumber = !archived && !!via && !via.opted_out && page.can_send && via.numbers.length === 0;

  const channelPicker = page.channels.length > 1 && page.can_send && !archived && (
    <Select className="sms-pick-channel" value={channel} aria-label="Send by" title="Send by" onChange={(v) => {
      setPicked(v as Channel);
      setTo('');
      if (v === 'signal') setLater(null); // only by hand
    }} options={page.channels.map((c) => ({
      value: c.channel, label: CHANNEL_NAMES[c.channel], disabled: c.channel !== channel && (c.opted_out || !c.numbers.some((n) => n.ok)),
      hint: c.opted_out ? 'Opted out' : !c.numbers.some((n) => n.ok) ? 'No number' : c.used ? 'They wrote here' : undefined
    }))} />
  );
  const channelRow = channelPicker && <div className="sms-to">{channelPicker}</div>;

  return (
    <section className={`sms-thread${dropping ? ' dropping' : ''}`} aria-label={`Text messages with ${first}`}
      onDragOver={onDragOver} onDrop={onDrop} onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDropping(false); }}>
      <div className={`sms-scroll${springs ? ' springs' : ''}`} ref={box} onScroll={onScroll} role="log" aria-label="Messages" aria-live="polite" tabIndex={-1}>
        <div className="sms-lane">
        {showOlderSpinner && <Loading label="Loading older messages" />}
        {olderError && <div className="sms-older-error"><span className="error">{olderError}</span> <button type="button" className="btn small" onClick={() => void loadOlder()}>Try again</button></div>}
        {/* a short thread cannot be scrolled up, so older texts need a button */}
        {next && !showOlderSpinner && !olderError && <div className="sms-older"><button type="button" className="btn small ghost" onClick={() => void loadOlder()}>Show older messages</button></div>}
        {rows.length === 0 && page.scheduled?.length ? null : rows.length === 0 ? (
          <EmptyState icon={<MessageCircle size={18} />} title="No text messages yet">
            {why ? 'Texts with this contact show here.' : `Write the first text to ${first} below.`}
          </EmptyState>
        ) : rows.map((r, i) => {
          const prev = rows[i - 1];
          const after = rows[i + 1];
          const heading = newHeading(prev?.at, r.at);
          const starts = heading || prev?.who !== r.who || prev.channel !== r.channel;
          // named where it changes; texts alone need no name
          const channelStarts = prev ? prev.channel !== r.channel : r.channel !== 'sms';
          const ends = !after || after.who !== r.who || after.channel !== r.channel || newHeading(r.at, after.at);
          const m = r.message;
          const status = r.pending ? (r.pending.error ? 'failed' : 'queued') : m!.status;
          const failed = r.out && status === 'failed';
          const reason = r.pending?.error ?? m?.error;
          const words = r.pending?.body ?? m?.body ?? '';
          const at = new Date(r.at);
          // a colleague's or an automation's texts say so above their run
          const named = r.out && starts && senderName(r) !== 'You';
          // a sent text's pictures are CRM files, so they can go out again
          const retryPictures: TextPicture[] = r.pending ? r.pending.pictures
            : (m?.media ?? []).filter((x) => x.file_id).map((x) => ({ key: `${m!.id}-${x.index}`, kind: x.content_type.startsWith('audio/') ? 'audio' as const : x.content_type === 'application/pdf' ? 'pdf' as const : 'image' as const, url: mediaUrl(m!.id, x.index), fileId: x.file_id }));
          const retryTo = r.pending?.to ?? m?.to_number ?? '';
          return (
            <div key={r.key} className="sms-item">
              {heading && <div className="sms-heading"><strong>{dayName(at)}</strong> {timeFmt.format(at)}</div>}
              {channelStarts && <div className="sms-channel">{CHANNEL_NAMES[r.channel]}</div>}
              <div id={m ? `sms-${m.id}` : undefined}
                className={`sms-row ${r.out ? 'out' : 'in'} via-${r.channel}${starts ? ' starts' : ''}${ends ? ' ends' : ''}${m && m.id === highlight ? ' marked' : ''}`}>
                {named && <div className="sms-sender">{senderName(r)}</div>}
                <span className="sr-only">{senderName(r)}, {timeFmt.format(at)}: </span>
                {(m ? m.media : inBubble(r.pending!)).length > 0 && (
                  <Media onLoad={onMedia} sending={!!r.pending && !failed} mine={(r.pending && inBubble(r.pending)) ?? sentPictures.current.get(m!.id)}
                    message={m ?? { id: null, media: inBubble(r.pending!).map((x, index) => ({ index, content_type: typeOf(x) })) }} />
                )}
                <span className="sms-time" aria-hidden>{timeFmt.format(at)}</span>
                {r.pending?.channel === 'sms' && r.pending.pictures.filter((x) => x.kind === 'pdf').map((x) => (
                  <span key={x.key} className={`sms-file${failed ? '' : ' sending'}`}><FileText size={14} aria-hidden /> {x.file?.name ?? 'PDF'}</span>
                ))}
                {(words || !(m?.media.length || r.pending?.pictures.length)) && (
                  <div className={`sms-bubble${emojiClass(words)}${failed ? ' failed' : ''}${status === 'queued' && r.pending ? ' sending' : ''}`} title={`${senderName(r)}, ${timeFmt.format(at)}`}>
                    <span className="sms-words">{words ? <TextWithLinks text={words} /> : 'Empty message'}</span>
                  </div>
                )}
                {failed ? (
                  <div className="sms-status failed">
                    <span><strong>Not delivered.</strong>{reason ? ` ${reason}` : ''}</span>
                    {page.can_send && !archived && (words || retryPictures.length > 0) && reaches(r.channel, retryTo) && (
                      <button type="button" className="sms-retry" onClick={() => {
                        if (r.pending) setPending((l) => l.filter((x) => x.key !== r.pending!.key));
                        void send(r.channel, words, retryTo, retryPictures, r.pending?.template);
                      }}>Try again</button>
                    )}
                    {r.pending && !r.pending.template && (
                      <button type="button" className="sms-retry" onClick={() => {
                        const p = r.pending!;
                        setPending((l) => l.filter((x) => x.key !== p.key));
                        setText(text.trim() && p.body ? `${text}\n${p.body}` : text.trim() ? text : p.body);
                        setPictures([...picturesRef.current, ...p.pictures].slice(0, MAX_PICTURES));
                        input.current?.focus();
                      }}>Edit</button>
                    )}
                  </div>
                ) : r.key === lastOut && (
                  <div className="sms-status">{m?.read_at ? 'Read' : status === 'delivered' ? 'Delivered' : status === 'sent' ? 'Sent' : 'Sending…'}</div>
                )}
              </div>
            </div>
          );
        })}
        {!!page.scheduled?.length && (
          <SmsScheduled texts={page.scheduled} meId={me.user?.id ?? null} canChange={page.can_send && page.channels.length > 0} maxChars={MAX_CHARS}
            onChanged={() => { setReadAgain((n) => n + 1); onSent?.(); }} />
        )}
        </div>
      </div>
      {rows.length > 0 && (
        <div className={`sms-down${away ? ' shown' : ''}`}><button type="button" onClick={toEnd} onPointerDown={() => { typing.current = document.activeElement === input.current; }}
          onMouseDown={(e) => e.preventDefault() /* or the box loses focus, and a phone closes its keyboard */} aria-label="Go to the newest texts" title="Newest texts"><ChevronDown size={20} aria-hidden /></button></div>
      )}
      {error && <div className="error sms-note">{error}</div>}
      {page.stop_asked && !archived && (
        <div className="sms-note sms-asked" role="note">
          <span>{first} may have asked to stop getting texts. Automated and scheduled texts are paused.{page.can_decide ? '' : ' Ask someone who can edit this contact to check.'}</span>
          {page.can_decide && <>
            <button type="button" className="btn small" disabled={deciding} onClick={() => void decide(true)}>Opt out</button>
            <button type="button" className="btn small ghost" disabled={deciding} onClick={() => void decide(false)}>Keep texting</button>
          </>}
        </div>
      )}
      {why ? (noNumber ? why : <div className="sms-note" role="note">{channelRow}{why}</div>) : templateOnly ? (
        <div className="sms-compose via-whatsapp">
          {channelRow}
          <WhatsAppTemplate first={first} used={!!via?.used} ask={!!via?.ask} paused={via?.paused ?? null} to={target} canSetUp={canSetUp} onSend={(t) => {
            holding.current = null;
            atBottom.current = true;
            void send('whatsapp', t.body, target, [], t);
          }} />
        </div>
      ) : (
        <div className={`sms-compose via-${channel}`} ref={setCompose}>
          {emojis && !touch && !recording && <EmojiPicker onPick={addEmoji} onClose={closeEmojis} />}
          {/* one line that reads "Signal to +1 613-555-0100" */}
          {(channelPicker || usable.length > 1) && (
            <div className="sms-to">
              {channelPicker}
              {usable.length > 1 && <>
                <span>{channelPicker ? 'to' : 'To'}</span>
                <Select value={target} onChange={setTo} aria-label="Number to text" title="Number to text"
                  options={usable.map((n) => ({ value: n.value, label: displayPhone(n.value), hint: n.label ? labelText(n.label) : undefined }))} />
              </>}
            </div>
          )}
          {shared.length > 0 && (
            <div className="sms-shared">
              {/* the API lists three at most */}
              Also shows on {shared.length > 2 ? 'other contacts with this number' : shared.map((c, i) => <span key={c.id}>{i > 0 && ' and '}<Link to={`/objects/contacts/${c.id}`}>{c.name ?? 'another contact'}</Link></span>)}
            </div>
          )}
          {addsStop && <div className="sms-shared">Your first text to this number will end with “{STOP_LINE}”</div>}
          {sandbox && <div className="sms-shared">Text your own phone. The sandbox allows a few short texts a day, without links or pictures, and replies don’t show here.</div>}
          {(pictures.length > 0 || preparing > 0) && !voice && (
            <ul className="sms-pictures" aria-label="Attachments to send">
              {pictures.map((x, i) => (
                <li key={x.key} className={x.kind === 'image' ? undefined : x.kind === 'audio' ? 'voice' : 'pdf'}>
                  {x.kind === 'audio' ? <VoiceNote src={x.url} file={x.file} label="Voice note to send" />
                    : x.kind === 'pdf' ? <span className="sms-pdf" title={`${x.file?.name ?? 'PDF'}${channel === 'sms' ? ', sent as a link' : ''}`}><FileText size={16} aria-hidden /> <span>{x.file?.name ?? 'PDF'}</span></span>
                    : <img src={x.url} alt={`Picture ${i + 1} to send`} />}
                  <button type="button" onClick={() => removePicture(x)} aria-label={x.kind === 'audio' ? 'Remove the voice note' : x.kind === 'pdf' ? `Remove ${x.file?.name ?? 'the PDF'}` : `Remove picture ${i + 1}`} title="Remove"><X size={13} strokeWidth={2.75} aria-hidden /></button>
                </li>
              ))}
              {preparing > 0 && <li className="wait"><Loading inline label="Preparing the attachment" /></li>}
            </ul>
          )}
          {gifs && <div className="error sms-picture-error" role="alert">WhatsApp does not take GIFs. Remove it, or send it another way.</div>}
          {channel === 'sms' && pictures.some((x) => x.kind === 'pdf') && <div className="sms-shared">PDFs are sent as a link. Anyone with the link can open it.</div>}
          {pictureError && <div className="error sms-picture-error" role="alert">{pictureError}</div>}
          {later !== null && !recording && <SendAt value={later} onChange={setLater} />}
          {recording ? (
            <div className="sms-voice" role="group" aria-label="Recording a voice note">
              <button type="button" className="sms-discard" onClick={cancelRecording} disabled={recording === 'starting'} aria-label="Cancel the voice note" title="Cancel"><X size={18} aria-hidden /></button>
              <div className="sms-input">
                {recording === 'starting' ? <span className="sms-recording">Waiting for the microphone…</span> : <>
                  <RecordingWave recorder={recorder} />
                  <span className="sms-rec-time" title={`Up to ${clock(MAX_SECONDS)}`}>{clock(seconds)}</span>
                  <span className="sr-only">Recording</span>
                </>}
                <button type="button" className="sms-send stop" autoFocus={recording === 'on'} onClick={() => void finishRecording()} disabled={recording === 'starting'} aria-label="Stop recording" title="Stop"><Square size={12} fill="currentColor" aria-hidden /></button>
              </div>
            </div>
          ) : voice ? (
            <div className="sms-voice" role="group" aria-label="Voice note to send">
              <button type="button" className="sms-discard" onClick={() => removePicture(voice)} aria-label="Remove the voice note" title="Remove"><X size={18} aria-hidden /></button>
              <div className="sms-input">
                <VoiceNote key={voice.key} src={voice.url} file={voice.file} label="Voice note" />
                {laterButton}
                <button type="button" className="sms-send" autoFocus onClick={() => void submit()} disabled={!ready} aria-label={later === null ? 'Send voice note' : 'Schedule voice note'} title={later === null ? 'Send' : 'Schedule'}>{later === null ? <ArrowUp size={17} strokeWidth={2.75} aria-hidden /> : <Clock size={16} strokeWidth={2.5} aria-hidden />}</button>
              </div>
            </div>
          ) : <div className="sms-input">
            {page.can_send_pictures && (
              <>
                <input ref={picker} type="file" accept="image/*,application/pdf" multiple hidden tabIndex={-1} onChange={(e) => {
                  const files = [...(e.target.files ?? [])];
                  e.target.value = ''; // so the same picture can be picked again
                  if (files.length) void addPictures(files);
                }} />
                <button type="button" className="sms-attach" onClick={() => picker.current?.click()} disabled={pictures.length >= MAX_PICTURES} aria-label="Add pictures, GIFs or PDFs" title="Add pictures, GIFs or PDFs">
                  <ImagePlus size={18} aria-hidden />
                </button>
              </>
            )}
            {/* the sandbox sends words only: its buttons say what the regular CRM does */}
            {sandbox && !page.can_send_pictures && (
              <button type="button" className="sms-attach" aria-haspopup="dialog" aria-label="Add pictures or GIFs" title="Add pictures or GIFs"
                onClick={() => void alertDialog('You can text pictures and GIFs in the regular CRM, just not in the sandbox.', { title: 'Pictures are off in the sandbox' })}>
                <ImagePlus size={18} aria-hidden />
              </button>
            )}
            {/* a phone's keyboard has its own */}
            {!touch && (
              <button type="button" className="sms-attach" data-emoji-button onClick={() => (emojis ? closeEmojis() : setEmojis(true))} aria-label="Add an emoji" aria-haspopup="dialog" aria-expanded={emojis} title="Add an emoji">
                <Smile size={18} aria-hidden />
              </button>
            )}
            <SmsSurveyButton contactId={contactId} contactName={first} about={about} onPick={addLink} onError={setError} />
            <TextArea ref={input} grow rows={1} placeholder={messageWord(channel)} aria-label={`${messageWord(channel)} to ${first}`} aria-describedby={body.length >= COUNT_FROM ? 'sms-count' : undefined}
              aria-invalid={tooLong || undefined} value={text} onChange={(e) => setText(e.target.value)} onKeyDown={onKeyDown} onPaste={onPaste} />
            {canPicture && !text && !pictures.length && !preparing && canRecord() ? (
              // as in Messages: the microphone until there is something to send
              <button type="button" className="sms-attach" onClick={() => void record()} aria-label="Record a voice note" title="Record a voice note"><Mic size={18} aria-hidden /></button>
            ) : sandbox && !page.can_send_pictures && !text ? (
              <button type="button" className="sms-attach" aria-haspopup="dialog" aria-label="Record a voice note" title="Record a voice note"
                onClick={() => void alertDialog('You can record and text voice notes in the regular CRM, just not in the sandbox.', { title: 'Voice notes are off in the sandbox' })}>
                <Mic size={18} aria-hidden />
              </button>
            ) : (
              <>
                {laterButton}
                <button type="button" className="sms-send" onClick={() => void submit()} disabled={!ready} aria-label={later === null ? 'Send text message' : 'Schedule text message'} title={later === null ? 'Send' : 'Schedule'}>
                  {later === null ? <ArrowUp size={17} strokeWidth={2.75} aria-hidden /> : <Clock size={16} strokeWidth={2.5} aria-hidden />}
                </button>
              </>
            )}
          </div>}
          {body.length >= COUNT_FROM && (
            <div id="sms-count" className={`sms-count${tooLong ? ' over' : ''}`}>
              {body.length.toLocaleString()} of {maxChars.toLocaleString()} characters{tooLong ? '. Shorten it to send.' : ''}
            </div>
          )}
        </div>
      )}
    </section>
  );
}
