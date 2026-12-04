import { mountBooking } from './book-app';
import { applyTheme } from '../lib/theme';
import publicCss from './public.css?inline';
import bookCss from './book.css?inline';

// A booking page drawn inside a shadow root, so the styles around it and its
// own cannot affect each other: on customer websites (embed.js) and under a
// form's thank-you message (a form with territory routing, on the hosted form
// page and in the embed), where the form's button and field styles would
// otherwise land on the calendar. Theme colors are set on the booking's own
// element, never on the page around it.
const BOOKING_CSS = `
:host { display: block; }
/* inherited text styles from the page around it stop here */
.pp-embed { font-family: Inter, system-ui, -apple-system, 'Segoe UI', sans-serif; font-size: 15px; font-weight: 400; font-style: normal;
  line-height: 1.5; letter-spacing: normal; word-spacing: normal; text-transform: none; text-align: left; text-indent: 0;
  white-space: normal; color: var(--text); -webkit-font-smoothing: antialiased; }
.pp-embed .pp-page { max-width: none; padding: 0; }
.pp-embed .pp-card { box-shadow: none; }
/* bare: already inside a card (the hosted form page), so no second frame */
.pp-embed.pp-embed-bare .pp-card { border: 0; border-radius: 0; padding: 0; background: none; }
${publicCss}
${bookCss}`;

// prefill: the answers of the form that sent the visitor here
// bare: no card frame of its own (the page around it already draws one)
export function mountBookingInShadow(container: HTMLElement, opts: { apiBase: string; key: string; prefill?: URLSearchParams; bare?: boolean }): void {
  if (container.dataset.pcrmMounted) return;
  container.dataset.pcrmMounted = 'true';
  const shadow = container.attachShadow({ mode: 'open' });
  const box = document.createElement('div');
  box.className = opts.bare ? 'pp-embed pp-embed-bare' : 'pp-embed';
  const style = document.createElement('style');
  style.textContent = BOOKING_CSS;
  shadow.append(style, box);
  applyTheme(undefined, box);
  mountBooking(box, {
    apiBase: opts.apiBase,
    key: opts.key,
    embedded: true,
    styleTarget: shadow,
    onTheme: (theme) => applyTheme(theme, box),
    ...(opts.prefill ? { prefill: opts.prefill } : {})
  });
}
