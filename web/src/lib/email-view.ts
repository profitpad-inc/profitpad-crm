// Reading emails like Gmail does: the quoted earlier conversation under a
// reply is hidden behind "•••", inline pictures that were never synced are
// left out, and address lines are split into people.

// Quote markers, by the clients that write them: Outlook on the web,
// new Outlook, Gmail, Apple Mail and Thunderbird, Yahoo.
const QUOTE_SELECTOR = [
  '#appendonsend', '#divRplyFwdMsg', '#mail-editor-reference-message-container',
  'div.gmail_quote', 'blockquote[type="cite"]', '.moz-cite-prefix', '.yahoo_quoted'
].join(', ');

export interface EmailHtml {
  // the body with the quoted reply removed (the whole body when there was none)
  trimmed: string;
  // the whole body, for "•••"
  full: string;
  // a quote was found and removed
  cut: boolean;
  // inline pictures with no address (cid: links Outlook never synced), left out
  missingImages: number;
}

// Pictures whose src is empty or a cid: link cannot load: drop them and count them.
function dropMissingImages(doc: Document): number {
  let n = 0;
  doc.querySelectorAll('img').forEach((img) => {
    const src = (img.getAttribute('src') ?? '').trim();
    if (!src || /^cid:/i.test(src)) {
      img.remove();
      n++;
    }
  });
  return n;
}

// The earliest quote marker in the document, or null.
function quoteStart(body: HTMLElement): Element | null {
  const found: Element[] = [];
  const q = body.querySelector(QUOTE_SELECTOR);
  if (q) found.push(q);
  // Outlook desktop: a div with a border-top whose text starts "From:"
  for (const div of body.querySelectorAll('div')) {
    if (/border-top/i.test(div.getAttribute('style') ?? '') && /^\s*from:/i.test(div.textContent ?? '')) {
      found.push(div);
      break;
    }
  }
  // anything: a short element starting "-----Original Message-----"
  for (const el of body.querySelectorAll('div, p, span')) {
    const t = el.textContent ?? '';
    if (t.length < 200 && /^\s*-{2,}\s*original message\s*-{2,}/i.test(t)) {
      found.push(el);
      break;
    }
  }
  if (!found.length) return null;
  return found.reduce((a, c) => (a.compareDocumentPosition(c) & Node.DOCUMENT_POSITION_PRECEDING ? c : a));
}

// Everything from the node to the end of the document, at every level up to <body>.
function cutFrom(body: HTMLElement, node: Element) {
  const prev = node.previousElementSibling;
  if (prev && prev.tagName === 'HR') prev.remove(); // Outlook's divider line
  for (let n: Node | null = node; n && n !== body; n = n.parentNode) {
    while (n.nextSibling) n.parentNode!.removeChild(n.nextSibling);
  }
  node.remove();
  // blank lines left at the end (Gmail puts a <br> before its quote), at every level
  for (let el: Element | null = body; el; ) {
    let last: ChildNode | null = el.lastChild;
    while (last && ((last.nodeType === Node.TEXT_NODE && !(last.textContent ?? '').trim())
      || (last instanceof Element && (last.tagName === 'BR' || (!(last.textContent ?? '').trim() && !last.querySelector('img, table, video, hr') && last.tagName !== 'IMG'))))) {
      last.remove();
      last = el.lastChild;
    }
    el = last instanceof Element ? last : null;
  }
}

const hasContent = (body: HTMLElement) => (body.textContent ?? '').trim() !== '' || !!body.querySelector('img, table, video');

// An HTML email body, read with DOMParser (inert: no scripts run, nothing
// loads). If the cut would leave nothing, the whole body is shown.
export function readEmailHtml(html: string): EmailHtml {
  if (typeof DOMParser === 'undefined') return { trimmed: html, full: html, cut: false, missingImages: 0 };
  const whole = /^\s*(<!doctype|<html)/i.test(html);
  const doc = new DOMParser().parseFromString(html, 'text/html');
  const missingImages = dropMissingImages(doc);
  const out = (d: Document) => (whole ? `<!doctype html>${d.documentElement.outerHTML}` : d.body.innerHTML);
  const full = missingImages ? out(doc) : html;
  const start = quoteStart(doc.body);
  if (!start) return { trimmed: full, full, cut: false, missingImages };
  cutFrom(doc.body, start);
  if (!hasContent(doc.body)) return { trimmed: full, full, cut: false, missingImages };
  return { trimmed: out(doc), full, cut: true, missingImages };
}

// A plain-text body: cut at "-----Original Message-----", an Outlook
// "From: ... Sent:" header, or "On ... wrote:".
export function trimEmailText(text: string): { trimmed: string; cut: boolean } {
  const marks = [
    /^\s*-{2,}\s*original message\s*-{2,}/im,
    /^\s*from:.*\n(?:.*\n){0,2}\s*sent:/im,
    /^\s*on\b[^\n]{0,200}\bwrote:\s*$/im,
    /^\s*>/m
  ];
  let at = -1;
  for (const re of marks) {
    const m = re.exec(text);
    if (m && (at < 0 || m.index < at)) at = m.index;
  }
  if (at < 0) return { trimmed: text, cut: false };
  const trimmed = text.slice(0, at).trimEnd();
  return trimmed ? { trimmed, cut: true } : { trimmed: text, cut: false };
}

export interface Person { name: string; email: string }

// "Ana Li <ana@x.com>, \"Cox, Dave\" <dave@y.com>, kim@z.com" -> people.
// Commas inside quotes or angle brackets do not split.
export function parseAddresses(value: unknown): Person[] {
  const s = typeof value === 'string' ? value : Array.isArray(value) ? value.join(', ') : '';
  const parts: string[] = [];
  let cur = '';
  let quoted = false;
  let angle = false;
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    else if (ch === '<') angle = true;
    else if (ch === '>') angle = false;
    if ((ch === ',' || ch === ';') && !quoted && !angle) {
      parts.push(cur);
      cur = '';
    } else {
      cur += ch;
    }
  }
  parts.push(cur);
  return parts.map((p) => p.trim()).filter(Boolean).map((p) => {
    const m = p.match(/^"?([^"<]*?)"?\s*<([^>]+)>\s*$/);
    if (m) return { name: m[1]!.trim(), email: m[2]!.trim() };
    return { name: '', email: p.replace(/^<|>$/g, '').trim() };
  });
}

// What to call a person: their name, else the address before the @.
export const personLabel = (p: Person) => p.name || p.email;
export const shortLabel = (p: Person) => (p.name ? p.name.split(/\s+/)[0]! : p.email.split('@')[0] || p.email);

// The avatar's letter and colour, the same for the same person every time.
export function avatarOf(label: string): { letter: string; color: string } {
  const letter = (label.match(/[\p{L}\p{N}]/u)?.[0] ?? '?').toUpperCase();
  let h = 0;
  for (const ch of label.toLowerCase()) h = (h * 31 + ch.codePointAt(0)!) >>> 0;
  return { letter, color: `hsl(${h % 360}, 45%, 42%)` };
}
