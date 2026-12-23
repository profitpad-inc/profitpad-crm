// The SMS tab's movements. A sent text moves out of the message box into its place in the conversation,
// as in Messages, while the texts above make room for it. What moves is a copy
// over the whole tab, since the conversation cuts off what is outside it; the
// real text shows when the copy has landed.

export interface Launch {
  // where the words, the picture or the voice note were in the message box
  x: number; y: number;
  // a picture's width there: it grows into its bubble
  width: number | null;
  // the last text before this one, and where it was
  above: Element | null; aboveTop: number;
}

const RISE = 'cubic-bezier(0.25, 1.25, 0.4, 1)'; // a little past its place and back
const SLIDE = 'cubic-bezier(0.3, 0.7, 0.2, 1)';
const MS = 420;

export const flies = () => typeof Element.prototype.animate === 'function' && !document.hidden
  && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// Before the box is emptied. box: the conversation
export function launchFrom(thread: Element, box: Element): Launch | null {
  if (!flies()) return null;
  const items = box.querySelectorAll('.sms-item');
  const above = items[items.length - 1] ?? null;
  const last = { above, aboveTop: above?.getBoundingClientRect().top ?? 0 };
  const picture = thread.querySelector('.sms-pictures li:not(.voice) img');
  const voice = thread.querySelector('.sms-voice .voice-note, .sms-pictures .voice-note');
  if (picture) {
    const r = picture.getBoundingClientRect();
    return { ...last, x: r.left, y: r.top, width: r.width };
  }
  const from = voice ?? thread.querySelector('.sms-input textarea');
  if (!from) return null;
  const r = from.getBoundingClientRect();
  const s = getComputedStyle(from);
  // where its contents start: the bubble's contents are put there
  return { ...last, x: r.left + parseFloat(s.paddingLeft), y: r.top + parseFloat(s.paddingTop), width: null };
}

// a picture has no height until it is read; true when there was one to wait for
async function pictures(row: HTMLElement, ms: number): Promise<boolean> {
  const unread = [...row.querySelectorAll('img')].filter((i) => !i.complete || !i.naturalWidth);
  if (unread.length) await Promise.race([Promise.allSettled(unread.map((i) => i.decode())), new Promise((r) => setTimeout(r, ms))]);
  return unread.length > 0;
}

// The texts above row, which are moved px higher than they were, slide there.
function makeRoom(box: HTMLElement, row: HTMLElement, moved: number): void {
  if (Math.abs(moved) <= 1 || moved >= box.clientHeight) return;
  const edge = box.getBoundingClientRect();
  for (const item of box.querySelectorAll('.sms-item')) {
    if (item.contains(row)) return;
    const r = item.getBoundingClientRect();
    if (r.bottom + Math.max(0, moved) < edge.top || r.top > edge.bottom) continue;
    // added to one still going on, when texts come quickly after each other
    item.animate([{ transform: `translateY(${moved}px)` }, { transform: 'translateY(0)' }], { duration: MS, easing: SLIDE, composite: 'add' });
  }
}

// New texts at the end of a conversation shown to its end: each grows out of
// its tail's corner, while the texts above make room. rows: their .sms-row
export async function popIn(box: HTMLElement, rows: HTMLElement[]): Promise<void> {
  const first = rows[0];
  if (!first || !flies()) return;
  rows.forEach((r) => { r.dataset.flying = ''; });
  try {
    const waited = (await Promise.all(rows.map((r) => pictures(r, 800)))).some(Boolean);
    if (!first.isConnected) return;
    const above = first.closest('.sms-item')?.previousElementSibling;
    const lane = box.firstElementChild;
    // it was at its end before too, so they moved by what came in below them,
    // or less when all of it still fitted
    if (!waited && above && lane) makeRoom(box, first, Math.min(box.scrollTop, lane.getBoundingClientRect().bottom - above.getBoundingClientRect().bottom));
    rows.forEach((row, i) => {
      const origin = row.classList.contains('out') ? '100% 100%' : '0 100%';
      for (const part of row.querySelectorAll<HTMLElement>(':scope > :is(.sms-bubble, .sms-image, .sms-file)')) {
        const timing = { duration: MS, delay: i * 60, fill: 'backwards' as const };
        part.animate([{ transform: 'translateY(14px) scale(0.5)', transformOrigin: origin }, { transform: 'none', transformOrigin: origin }], { ...timing, easing: RISE });
        part.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, duration: 140 });
      }
    });
  } finally {
    rows.forEach((r) => { delete r.dataset.flying; });
  }
}

// Once the text is drawn. row: its .sms-row
export async function flyIn(thread: HTMLElement, box: HTMLElement, row: HTMLElement, from: Launch): Promise<void> {
  row.dataset.flying = '';
  let copy: HTMLElement | null = null;
  try {
    const waited = await pictures(row, 300);
    const part = row.querySelector<HTMLElement>('.sms-bubble, .sms-image');
    if (!part || !row.isConnected) return;

    // the texts above were higher up already: from where they were
    const moved = !waited && from.above?.isConnected ? from.aboveTop - from.above.getBoundingClientRect().top : 0;
    makeRoom(box, row, moved);

    const at = row.getBoundingClientRect();
    const place = part.getBoundingClientRect();
    const over = thread.getBoundingClientRect();
    const scale = from.width ? Math.min(1, from.width / place.width) : 1;
    const inside = getComputedStyle(part);
    const x = from.x - (from.width ? 0 : parseFloat(inside.paddingLeft)) - at.left - scale * (place.left - at.left);
    const y = from.y - (from.width ? 0 : parseFloat(inside.paddingTop)) - at.top - scale * (place.top - at.top);
    copy = row.cloneNode(true) as HTMLElement;
    copy.removeAttribute('id');
    delete copy.dataset.flying;
    copy.classList.add('sms-flying');
    copy.setAttribute('aria-hidden', 'true');
    copy.inert = true;
    Object.assign(copy.style, { left: `${at.left - over.left - thread.clientLeft}px`, top: `${at.top - over.top - thread.clientTop}px`, width: `${at.width}px` });
    thread.append(copy);
    // up with a little spring, across without one
    copy.animate([{ translate: `${x}px 0` }, { translate: '0 0' }], { duration: MS * 0.8, easing: SLIDE, fill: 'backwards' });
    await copy.animate([{ transform: `translateY(${y}px) scale(${scale})` }, { transform: 'none' }], { duration: MS, easing: RISE, fill: 'backwards' }).finished;
  } catch {
    // stopped: it shows in its place
  } finally {
    delete row.dataset.flying;
    copy?.remove();
  }
}
