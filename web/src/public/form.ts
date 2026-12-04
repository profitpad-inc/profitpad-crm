import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/montserrat/700.css';
import './public.css';
import './book.css';
import { applyTheme } from '../lib/theme';
import { el, keyFromHash, publicApi, queryParamsFromLocation } from './public-api';
import { injectFormCss, renderForm } from './form-renderer';
import { mountBookingInShadow } from './booking-shadow';

// Hosted form page: /p/form/#<form key>. Embedded forms use embed.js instead.

const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
const root = document.getElementById('root')!;
const key = keyFromHash();

function message(text: string): void {
  root.replaceChildren(el('main', { class: 'pp-page' }, el('div', { class: 'pp-card pp-center' }, el('p', {}, text))));
}

async function load(): Promise<void> {
  if (!key) return message('This link is missing its form key.');
  try {
    // a survey's personal link carries ?t=<token> (api/src/survey-links.ts)
    const token = queryParamsFromLocation().get('t');
    const form = await publicApi(API_BASE).form(key, token);
    applyTheme(form.theme);
    document.title = form.name ?? 'Form';
    injectFormCss();
    const holder = el('div', {});
    const personal = form.personal;
    // inside the survey's re-survey window: only a thank-you
    const already = personal?.answered_at
      ? el('div', { class: 'pcrm-form' }, el('div', { class: 'pcrm-done', role: 'status' },
        `We already have your answer from ${new Date(personal.answered_at).toLocaleDateString(undefined, { dateStyle: 'long' })}. Thank you!`))
      : null;
    const card = el('div', { class: 'pp-card pp-form-card' },
        el('h1', {}, form.name ?? 'Form'),
        personal?.first_name && !already ? el('p', { class: 'pp-intro' }, `Hi ${personal.first_name},`) : null,
        form.description && !already ? el('p', { class: 'pp-muted pp-intro' }, form.description) : null,
        el('div', { class: 'pp-form-body' }, already ?? holder));
    const main = el('main', { class: 'pp-page' }, card);
    root.replaceChildren(main);
    if (!already) {
      renderForm(holder, {
        apiBase: API_BASE, key, form, token,
        // a form with territory routing: the lead's booking page, under the
        // thank-you message, in a shadow root so the form's button and field
        // styles stay off the calendar; the card widens to fit it, and the
        // booking draws no second card inside it
        onNext: (next, nextHolder, prefill) => {
          main.classList.add('pp-page-booking');
          card.classList.add('pp-form-card-booking');
          mountBookingInShadow(nextHolder, { apiBase: API_BASE, key: next.booking_key, prefill, bare: true });
        }
      });
    }
  } catch (err) {
    const status = (err as { status?: number }).status;
    message(status === 404 ? 'This form is not available.' : (err as Error).message);
  }
}

applyTheme(undefined);
window.addEventListener('hashchange', () => window.location.reload());
void load();
