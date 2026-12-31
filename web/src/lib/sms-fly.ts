// The Texts tab's movements. A sent text moves out of the message box into its place in the conversation,
// as in Messages, while the texts above make room for it. What moves is a copy
// over the whole tab, since the conversation cuts off what is outside it; the
// real text shows when the copy has landed.

export interface Launch {
  // where the words, the picture or the voice note were in the message box
  x: number; y: number;
  // pictures: the ones shown there, already read. They move, and grow into their bubbles
  pictures: HTMLImageElement[]; width: number; height: number;
  // the last text before this one, and where it was
  above: Element | null; aboveTop: number;
}

const RISE = 'cubic-bezier(0.25, 1.25, 0.4, 1)'; // a little past its place and back
const SLIDE = 'cubic-bezier(0.3, 0.7, 0.2, 1)';
const MS = 420;

export const flies = () => typeof Element.prototype.animate === 'function' && !document.hidden
  && !window.matchMedia('(prefers-reduced-motion: reduce)').matches;

// To the end of the conversation, before a text is sent from further up. The
// distance to the end is what shrinks, so older texts loading above, or
// pictures, do not throw it off. Never takes much longer than its time, also
// when the tab is hidden halfway.
export function glideToEnd(box: HTMLElement): Promise<void> {
  const left = box.scrollHeight - box.scrollTop - box.clientHeight;
  const ms = Math.min(360, 180 + left * 0.2);
  return new Promise((resolve) => {
    const start = performance.now();
    let frame = 0;
    const place = (part: number) => { box.scrollTop = box.scrollHeight - box.clientHeight - left * part; };
    const late = setTimeout(done, ms + 200);
    function done() {
      cancelAnimationFrame(frame);
      clearTimeout(late);
      place(0);
      resolve();
    }
    function step() {
      const t = (performance.now() - start) / ms;
      if (t >= 1) return done();
      place((1 - t) ** 3);
      frame = requestAnimationFrame(step);
    }
    frame = requestAnimationFrame(step);
  });
}

// Before the box is emptied. box: the conversation
export function launchFrom(thread: Element, box: Element): Launch | null {
  if (!flies()) return null;
  const items = box.querySelectorAll('.sms-item');
  const above = items[items.length - 1] ?? null;
  const last = { above, aboveTop: above?.getBoundingClientRect().top ?? 0 };
  const pictures = [...thread.querySelectorAll<HTMLImageElement>('.sms-pictures li:not(.voice) img')];
  const voice = thread.querySelector('.sms-voice .voice-note, .sms-pictures .voice-note');
  if (pictures[0]) {
    const r = pictures[0].getBoundingClientRect();
    return { ...last, x: r.left, y: r.top, width: r.width, height: r.height, pictures };
  }
  const from = voice ?? thread.querySelector('.sms-input textarea');
  if (!from) return null;
  const r = from.getBoundingClientRect();
  const s = getComputedStyle(from);
  // where its contents start: the bubble's contents are put there
  return { ...last, x: r.left + parseFloat(s.paddingLeft), y: r.top + parseFloat(s.paddingTop), width: 0, height: 0, pictures: [] };
}

async function read(row: HTMLElement, ms: number): Promise<void> {
  const unread = [...row.querySelectorAll('img')].filter((i) => !i.complete || !i.naturalWidth);
  if (unread.length) await Promise.race([Promise.allSettled(unread.map((i) => i.decode())), new Promise((r) => setTimeout(r, ms))]);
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
// settle: scrolls to the end, when that is where the conversation was
export async function popIn(box: HTMLElement, rows: HTMLElement[], settle: () => void): Promise<void> {
  const first = rows[0];
  if (!first || !flies()) return;
  rows.forEach((r) => { r.dataset.flying = ''; });
  try {
    // A picture has no height until it is read: until then its text takes no
    // room, so the others move once, when it shows.
    const unread = rows.some((r) => [...r.querySelectorAll('img')].some((i) => !i.naturalWidth));
    if (unread) {
      rows.forEach((r) => { r.closest<HTMLElement>('.sms-item')!.dataset.waiting = ''; });
      settle();
      await Promise.all(rows.map((r) => read(r, 1500)));
      rows.forEach((r) => { delete r.closest<HTMLElement>('.sms-item')?.dataset.waiting; });
      settle();
    }
    if (!first.isConnected) return;
    const above = first.closest('.sms-item')?.previousElementSibling;
    const lane = box.firstElementChild;
    // it was at its end before too, so they moved by what came in below them,
    // or less when all of it still fitted
    if (above && lane && box.scrollHeight - box.scrollTop - box.clientHeight < 2) makeRoom(box, first, Math.min(box.scrollTop, lane.getBoundingClientRect().bottom - above.getBoundingClientRect().bottom));
    rows.forEach((row, i) => {
      const origin = row.classList.contains('out') ? '100% 100%' : '0 100%';
      for (const part of row.querySelectorAll<HTMLElement>(':scope > :is(.sms-bubble, .sms-image, .sms-file)')) {
        const timing = { duration: MS, delay: i * 60, fill: 'backwards' as const };
        part.animate([{ transform: 'translateY(14px) scale(0.5)', transformOrigin: origin }, { transform: 'none', transformOrigin: origin }], { ...timing, easing: RISE });
        part.animate([{ opacity: 0 }, { opacity: 1 }], { ...timing, duration: 140 });
      }
    });
  } finally {
    rows.forEach((r) => { delete r.dataset.flying; delete r.closest<HTMLElement>('.sms-item')?.dataset.waiting; });
  }
}

// Once the text is drawn. row: its .sms-row
export async function flyIn(thread: HTMLElement, box: HTMLElement, row: HTMLElement, from: Launch): Promise<void> {
  row.dataset.flying = '';
  let copy: HTMLElement | null = null;
  try {
    const part = row.querySelector<HTMLElement>('.sms-bubble, .sms-image');
    if (!part || !row.isConnected) return;

    // the texts above were higher up already: from where they were
    const moved = from.above?.isConnected ? from.aboveTop - from.above.getBoundingClientRect().top : 0;
    makeRoom(box, row, moved);

    const at = row.getBoundingClientRect();
    const place = part.getBoundingClientRect();
    const over = thread.getBoundingClientRect();
    const picture = from.pictures.length > 0;
    // the message box shows the middle of a picture, cut to a square
    const scale = picture ? Math.max(from.width / place.width, from.height / place.height) : 1;
    const cut = { x: picture ? place.width - from.width / scale : 0, y: picture ? place.height - from.height / scale : 0 };
    const inside = getComputedStyle(part);
    const x = from.x - (picture ? 0 : parseFloat(inside.paddingLeft)) - at.left - scale * (place.left - at.left + cut.x / 2);
    const y = from.y - (picture ? 0 : parseFloat(inside.paddingTop)) - at.top - scale * (place.top - at.top + cut.y / 2);
    copy = row.cloneNode(true) as HTMLElement;
    copy.removeAttribute('id');
    delete copy.dataset.flying;
    copy.classList.add('sms-flying');
    copy.setAttribute('aria-hidden', 'true');
    copy.inert = true;
    Object.assign(copy.style, { left: `${at.left - over.left - thread.clientLeft}px`, top: `${at.top - over.top - thread.clientTop}px`, width: `${at.width}px` });
    // the pictures from the message box are read already; a copy would start out empty
    const real = row.querySelectorAll<HTMLImageElement>('.sms-image img');
    copy.querySelectorAll('.sms-image img').forEach((img, i) => {
      const own = from.pictures[i];
      const size = real[i]?.getBoundingClientRect();
      if (!own || !size) return;
      Object.assign(own.style, { width: `${size.width}px`, height: `${size.height}px`, aspectRatio: 'auto' });
      img.replaceWith(own);
    });
    thread.append(copy);
    if (picture) {
      const round = parseFloat(getComputedStyle(real[0]!).borderTopLeftRadius) || 0;
      copy.querySelector('.sms-image img')?.animate([
        { clipPath: `inset(${cut.y / 2}px ${cut.x / 2}px round ${12 / scale}px)` }, { clipPath: `inset(0px 0px round ${round}px)` }
      ], { duration: MS * 0.8, easing: SLIDE, fill: 'backwards' });
    }
    // up with a little spring, across without one
    copy.animate([{ translate: `${x}px 0` }, { translate: '0 0' }], { duration: MS * 0.8, easing: SLIDE, fill: 'backwards' });
    await copy.animate([{ transform: `translateY(${y}px) scale(${scale})` }, { transform: 'none' }], { duration: MS, easing: RISE, fill: 'backwards' }).finished;
    await read(row, 300);
  } catch {
    // stopped: it shows in its place
  } finally {
    delete row.dataset.flying;
    copy?.remove();
  }
}
