import { el, publicApi } from './public-api';
import { injectFormCss, renderForm } from './form-renderer';
import { mountBookingInShadow } from './booking-shadow';

// Embed snippet for customer websites, built as one classic script
// (vite.embed.config.ts) served at /p/embed.js:
//
//   <div data-pcrm-form="FORM_KEY"></div>
//   <script src="https://crm.profitpad.com/p/embed.js" async></script>
//
// The website's origin must be listed in Settings -> Embed domains, or the API refuses
// the submission. Forms are rendered in the page itself (not an iframe) so the
// API can see which website sent them.
//
// Inside the CRM's own landing pages (/p/page/) the page's helper script loads
// this file and passes its API calls to the page shell, which makes them on
// the CRM's origin (api/src/landing-pages.ts, src/public/page.ts), so those
// need no Embed domains entry.
//
// Booking pages work the same way, on the same list of websites:
//
//   <div data-pcrm-booking="intro-call"></div>
//   <script src="https://crm.profitpad.com/p/embed.js" async></script>

// Without VITE_API_URL (local builds) the API is assumed to sit behind the
// same origin that served this script.
const script = document.currentScript as HTMLScriptElement | null;
const API_BASE = (import.meta.env.VITE_API_URL || (script?.src ? new URL(script.src).origin : '')).replace(/\/$/, '');
// Booking pages render inside a shadow root (booking-shadow.ts), so the
// website's styles and ours cannot affect each other.
// prefill: the answers of the form that sent the visitor here (a form with
// territory routing shows the lead's booking page under its thank-you message)
function mountBooking(container: HTMLElement, prefill?: URLSearchParams): void {
  mountBookingInShadow(container, { apiBase: API_BASE, key: container.dataset.pcrmBooking ?? '', ...(prefill ? { prefill } : {}) });
}

async function mount(container: HTMLElement): Promise<void> {
  if (container.dataset.pcrmMounted) return;
  container.dataset.pcrmMounted = 'true';
  const key = container.dataset.pcrmForm ?? '';
  try {
    const form = await publicApi(API_BASE).form(key);
    renderForm(container, {
      apiBase: API_BASE, key, form,
      onNext: (next, holder, prefill) => {
        holder.dataset.pcrmBooking = next.booking_key;
        mountBooking(holder, prefill);
      }
    });
  } catch {
    container.classList.add('pcrm-form');
    container.replaceChildren(el('p', { class: 'pcrm-muted' }, 'This form is not available right now.'));
  }
}

function mountAll(): void {
  injectFormCss();
  document.querySelectorAll<HTMLElement>('[data-pcrm-form]').forEach((c) => void mount(c));
  document.querySelectorAll<HTMLElement>('[data-pcrm-booking]').forEach((c) => mountBooking(c));
}

if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', mountAll);
else mountAll();
