// App-wide tooltips. Browsers show a `title` only after a long, fixed delay,
// so this takes over every `title` attribute on the page: while the mouse is
// on the element the title is parked in `data-tip` (so the native one never
// appears) and our own bubble shows after SHOW_DELAY. Once one is showing,
// moving to another titled element shows its tooltip straight away.
// Styles: `.app-tooltip` in styles.css and view-runtime/frame.css.

const SHOW_DELAY = 500;
const WARM_FOR = 300; // ms after a tooltip hides during which the next one shows at once
const GAP = 6;
const EDGE = 8;

export function installTooltips(): void {
  if (typeof document === 'undefined' || (window as { __tooltips?: boolean }).__tooltips) return;
  (window as { __tooltips?: boolean }).__tooltips = true;

  const tip = document.createElement('div');
  tip.className = 'app-tooltip';
  tip.setAttribute('role', 'tooltip');
  tip.hidden = true;

  let target: HTMLElement | SVGElement | null = null;
  let timer = 0;
  let warmUntil = 0;

  const park = (el: HTMLElement | SVGElement) => {
    const t = el.getAttribute('title');
    if (t) {
      el.setAttribute('data-tip', t);
      el.removeAttribute('title');
    }
  };
  const unpark = (el: HTMLElement | SVGElement) => {
    const t = el.getAttribute('data-tip');
    el.removeAttribute('data-tip');
    // if the app set a new title meanwhile, that one wins
    if (t && !el.hasAttribute('title')) el.setAttribute('title', t);
  };

  const show = () => {
    if (!target || !target.isConnected) return hide();
    const text = target.getAttribute('data-tip');
    if (!text) return;
    if (!tip.isConnected) document.body.appendChild(tip);
    tip.textContent = text;
    tip.hidden = false;
    const r = target.getBoundingClientRect();
    const w = tip.offsetWidth;
    const h = tip.offsetHeight;
    const vw = document.documentElement.clientWidth;
    const vh = document.documentElement.clientHeight;
    let top = r.bottom + GAP;
    if (top + h > vh - EDGE && r.top - GAP - h >= EDGE) top = r.top - GAP - h;
    const left = Math.min(Math.max(r.left + r.width / 2 - w / 2, EDGE), Math.max(EDGE, vw - w - EDGE));
    tip.style.left = `${Math.round(left)}px`;
    tip.style.top = `${Math.round(top)}px`;
  };

  const hide = () => {
    window.clearTimeout(timer);
    if (!tip.hidden) warmUntil = Date.now() + WARM_FOR;
    tip.hidden = true;
    if (target) unpark(target);
    target = null;
  };

  // Touch screens get no tooltips: a tap there is reported as a hover too, so
  // the bubble stayed on screen over whatever came next (the phone drawer's
  // first row, a menu). A device that cannot hover (hover: none) never shows
  // one, and any touch or pen pointer hides a showing one.
  const noHover = window.matchMedia?.('(hover: none)');
  document.addEventListener('pointerover', (e) => {
    if (e.pointerType !== 'mouse' || noHover?.matches) {
      dismiss();
      return;
    }
    // the pointer moving onto a frame (a view, a preview) is about to leave this
    // document, which then hears nothing more from it
    if ((e.target as Element | null)?.tagName === 'IFRAME') {
      dismiss();
      return;
    }
    const el = (e.target as Element | null)?.closest?.('[title], [data-tip]') as HTMLElement | SVGElement | null;
    if (el === target) return;
    const wasShowing = !tip.hidden || Date.now() < warmUntil;
    hide();
    if (!el || !(el.getAttribute('title') || el.getAttribute('data-tip'))) return;
    target = el;
    park(el);
    if (wasShowing) show();
    else timer = window.setTimeout(show, SHOW_DELAY);
  }, true);

  document.addEventListener('pointerout', (e) => {
    if (!target) return;
    const to = e.relatedTarget as Node | null;
    if (to && target.contains(to)) return;
    hide();
  }, true);

  function dismiss() { if (target) { hide(); warmUntil = 0; } }
  document.addEventListener('pointerdown', dismiss, true);
  document.addEventListener('keydown', dismiss, true);
  document.addEventListener('scroll', dismiss, true);
  window.addEventListener('blur', dismiss);
  // a page change (Back, Forward) or the element going away or being hidden
  // under the pointer (a menu closing, the page re-rendering) takes the
  // tooltip with it instead of leaving it floating over the next page
  window.addEventListener('popstate', dismiss);
  // the pointer leaving the window (or going into a frame, which some browsers
  // report the same way): a pointerout with nowhere it went to
  document.addEventListener('pointerout', (e) => { if (!e.relatedTarget) dismiss(); }, true);
  // the app moving to another page by a link or code (the router's pushState
  // and replaceState fire no event of their own); a change to the query alone
  // (a search box, a tab) leaves the tooltip be
  for (const name of ['pushState', 'replaceState'] as const) {
    const original = history[name];
    history[name] = function (this: History, ...args: Parameters<History['pushState']>) {
      const before = window.location.pathname;
      const result = original.apply(this, args);
      if (window.location.pathname !== before) dismiss();
      return result;
    };
  }
  window.setInterval(() => {
    if (target && !tip.hidden && (!target.isConnected || target.getClientRects().length === 0)) dismiss();
  }, 400);
}
