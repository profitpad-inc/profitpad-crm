import '@fontsource/inter/400.css';
import '@fontsource/inter/500.css';
import '@fontsource/inter/600.css';
import '@fontsource/montserrat/700.css';
import './public.css';
import './doc-pages.css';
import { applyTheme } from '../lib/theme';
import { el, keyFromHash, publicApi, type PublicSigning } from './public-api';
import { withFonts } from './doc-fonts';
import { attachSignaturePad } from './signature-pad';
import { injectFormCss, renderForm } from './form-renderer';
import { GMAIL_TYPO_MESSAGE, isGmailTypo } from '../lib/email-typo';

// One signer's page for a signing request: /p/sign/#<their key>
// (api/src/signing.ts). Depending on where the request stands it shows the
// form to fill in, a waiting note, the document to read and sign, or the end
// (with the signed PDF once everyone has signed).

const API_BASE = (import.meta.env.VITE_API_URL ?? '').replace(/\/$/, '');
const api = publicApi(API_BASE);
const root = document.getElementById('root')!;
const key = keyFromHash();

const card = (...children: (HTMLElement | string | null)[]) => el('div', { class: 'pp-card' }, ...children);

function message(text: string): void {
  root.replaceChildren(el('main', { class: 'pp-page' }, el('div', { class: 'pp-card pp-center' }, el('p', {}, text))));
}

const names = (list: string[]) => (list.length <= 1 ? list[0] ?? 'someone else' : `${list.slice(0, -1).join(', ')} and ${list[list.length - 1]}`);

function render(s: PublicSigning): void {
  document.title = s.name ?? 'Sign';
  const title = el('h1', {}, s.name ?? 'Document');
  switch (s.step) {
    case 'form':
      return renderFormStep(s);
    case 'sign':
      return renderSignStep(s);
    case 'review':
      return page(card(title, el('div', { class: 'pp-note wait', role: 'status' },
        'Thank you, we have your answers. We are reviewing them and will send you the document to sign shortly. You can come back to this link at any time.')));
    case 'waiting':
      return page(card(title, el('div', { class: 'pp-note wait', role: 'status' },
        s.waiting_for.length ? `Waiting for ${names(s.waiting_for)}. You will be able to continue here once they are done.` : 'This document is not ready for you yet. Please check back later.')));
    case 'signed':
      return page(card(title, el('div', { class: 'pp-note good', role: 'status' },
        `You have signed. ${s.waiting_for.length ? `We are waiting for ${names(s.waiting_for)}; ` : ''}once everyone has signed you can download the signed document from this link.`)));
    case 'completed':
      return page(card(title,
        el('div', { class: 'pp-note good', role: 'status' }, 'Everyone has signed. The signed document includes a certificate of completion.'),
        s.has_pdf ? el('div', { class: 'pp-actions' }, el('a', { class: 'pp-btn primary', href: api.signingPdfUrl(key), download: '' }, 'Download the signed PDF')) : null));
    case 'declined':
      return page(card(title, el('div', { class: 'pp-note bad', role: 'status' }, 'This document was declined, so it can no longer be signed.')));
    case 'voided':
      return page(card(title, el('div', { class: 'pp-note', role: 'status' }, 'This request was withdrawn by the sender. Contact them if you think this is a mistake.')));
    case 'expired':
      return page(card(title, el('div', { class: 'pp-note', role: 'status' }, 'This link has expired. Ask the person who sent it for a new one.')));
  }
}

function page(...children: HTMLElement[]): void {
  root.replaceChildren(el('main', { class: 'pp-page' }, ...children));
}

function renderFormStep(s: PublicSigning): void {
  injectFormCss();
  const holder = el('div', {});
  page(el('div', { class: 'pp-card pp-form-card' },
    el('h1', {}, s.name ?? 'Form'),
    el('p', { class: 'pp-muted pp-intro' }, 'Fill in the form below. You will be able to read and sign the document after.'),
    s.review_note ? el('div', { class: 'pp-note wait', role: 'status' }, el('strong', {}, 'Please change: '), s.review_note) : null,
    el('div', { class: 'pp-form-body' }, holder)));
  renderForm(holder, {
    apiBase: API_BASE,
    key,
    form: { name: s.name, description: null, definition: s.form!, theme: {} },
    initialValues: s.initial_values,
    lockedFields: s.locked_fields,
    checkPhone: (n) => api.signingPhone(key, n),
    submitLabel: 'Continue',
    onSubmit: async (values) => {
      const res = await api.signingAnswers(key, values);
      render(res.signing);
      window.scrollTo(0, 0);
    }
  });
}

// The document in a sandboxed iframe (no scripts, forms or popups), as on the
// quote page; allow-same-origin only lets this page size the frame.
function documentFrame(html: string, title: string): HTMLElement {
  const frame = el('iframe', { class: 'pp-document', title, sandbox: 'allow-same-origin', srcdoc: withFonts(html) }) as HTMLIFrameElement;
  const fit = () => {
    const doc = frame.contentDocument;
    if (doc?.documentElement) frame.style.height = `${Math.max(400, doc.documentElement.scrollHeight)}px`;
  };
  frame.addEventListener('load', () => {
    fit();
    setTimeout(fit, 300);
    if (typeof ResizeObserver !== 'undefined' && frame.contentDocument?.body) new ResizeObserver(fit).observe(frame.contentDocument.body);
  });
  return frame;
}

function renderSignStep(s: PublicSigning): void {
  const box = el('div', {});
  const signBtn = el('button', { class: 'pp-btn primary', type: 'button' }, 'Sign');
  const declineBtn = el('button', { class: 'pp-btn', type: 'button' }, 'Decline');
  signBtn.addEventListener('click', () => signForm(s, box));
  declineBtn.addEventListener('click', () => declineForm(box));
  root.replaceChildren(el('main', { class: 'pp-page pp-templated' },
    s.document_html
      ? documentFrame(s.document_html, s.name ?? 'Document')
      : el('div', { class: 'pp-card pp-center' }, el('p', {}, 'This document can\'t be shown right now. Please try again later or contact us.')),
    el('div', { class: 'pp-card pp-under' },
      el('div', { class: 'pp-head' }, el('h2', {}, s.name ?? 'Document'), el('span', { class: 'pp-pill sent' }, 'Ready to sign')),
      el('p', { class: 'pp-muted' }, `Read the document above, then sign as ${s.signer.role ?? 'signer'}.`),
      s.document_html ? el('div', { class: 'pp-actions' }, signBtn, declineBtn) : null,
      box)));
}

function signForm(s: PublicSigning, box: HTMLElement): void {
  const name = el('input', { type: 'text', name: 'name', autocomplete: 'name', required: true, maxlength: '200' });
  name.value = s.signer.name ?? '';
  const inputs = s.signing_fields.map((f) => ({ field: f, input: el('input', { type: f.type, name: f.key, required: f.required, maxlength: '2000' }) }));
  const canvas = el('canvas', { class: 'pp-sig-canvas', 'aria-label': 'Signature: draw with your mouse or finger' });
  const clear = el('button', { class: 'pp-sig-clear', type: 'button' }, 'Clear');
  const pad = attachSignaturePad(canvas);
  clear.addEventListener('click', () => pad.clear());
  const consent = el('input', { type: 'checkbox', role: 'switch', name: 'consent' });
  const error = el('div', { class: 'pp-error', role: 'alert' });
  const submit = el('button', { class: 'pp-btn primary', type: 'submit' }, 'Sign');
  const cancel = el('button', { class: 'pp-btn', type: 'button' }, 'Cancel');
  cancel.addEventListener('click', () => box.replaceChildren());
  const form = el('form', { class: 'pp-respond pp-panel', novalidate: true },
    el('h2', {}, 'Sign this document'),
    el('label', {}, 'Your full name', name),
    ...inputs.map(({ field, input }) => el('label', {},
      field.required ? field.label : el('span', {}, `${field.label} `, el('span', { class: 'pp-opt' }, '(optional)')), input)),
    el('div', { class: 'pp-sig-box' }, 'Signature', el('div', { class: 'pp-sig-pad' }, canvas),
      el('div', { class: 'pp-sig-row' }, el('span', {}, 'Draw your signature above.'), clear)),
    el('label', { class: 'pp-check' }, consent, el('span', {}, s.consent_text ?? '')),
    error,
    el('div', { class: 'pp-actions' }, submit, cancel));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    error.textContent = '';
    if (!name.value.trim()) {
      error.textContent = 'Enter your full name.';
      name.focus();
      return;
    }
    const missing = inputs.find(({ field, input }) => field.required && !input.value.trim());
    if (missing) {
      error.textContent = `Fill in ${missing.field.label}.`;
      missing.input.focus();
      return;
    }
    const typo = inputs.find(({ field, input }) => field.type === 'email' && isGmailTypo(input.value));
    if (typo) {
      error.textContent = `${typo.field.label}: ${GMAIL_TYPO_MESSAGE}`;
      typo.input.focus();
      return;
    }
    if (pad.isEmpty()) {
      error.textContent = 'Draw your signature to sign.';
      return;
    }
    if (!consent.checked) {
      error.textContent = 'Turn on the agreement to sign electronically to continue.';
      consent.focus();
      return;
    }
    const fields: Record<string, string> = {};
    for (const { field, input } of inputs) if (input.value.trim()) fields[field.key] = input.value.trim();
    submit.disabled = true;
    try {
      const res = await api.signingSign(key, {
        name: name.value.trim(), signature_png: pad.toDataURL(), fields, consent: true, document_sha256: s.document_sha256 ?? ''
      });
      render(res.signing);
      window.scrollTo(0, 0);
    } catch (err) {
      error.textContent = (err as Error).message;
      submit.disabled = false;
    }
  });
  box.replaceChildren(form);
  name.focus();
}

function declineForm(box: HTMLElement): void {
  const reason = el('textarea', { name: 'reason', maxlength: '2000' });
  const error = el('div', { class: 'pp-error', role: 'alert' });
  const submit = el('button', { class: 'pp-btn primary', type: 'submit' }, 'Confirm decline');
  const cancel = el('button', { class: 'pp-btn', type: 'button' }, 'Cancel');
  cancel.addEventListener('click', () => box.replaceChildren());
  const form = el('form', { class: 'pp-respond pp-panel', novalidate: true },
    el('h2', {}, 'Decline to sign'),
    el('p', { class: 'pp-muted' }, 'Declining ends this request for everyone. The sender will be told.'),
    el('label', {}, el('span', {}, 'Reason ', el('span', { class: 'pp-opt' }, '(optional)')), reason),
    error,
    el('div', { class: 'pp-actions' }, submit, cancel));
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    submit.disabled = true;
    try {
      render((await api.signingDecline(key, reason.value.trim())).signing);
    } catch (err) {
      error.textContent = (err as Error).message;
      submit.disabled = false;
    }
  });
  box.replaceChildren(form);
  reason.focus();
}

async function load(): Promise<void> {
  if (!key) return message('This link is missing its key. Check the link you were sent.');
  try {
    const res = await api.signing(key);
    applyTheme(res.theme);
    render(res.signing);
  } catch (err) {
    const status = (err as { status?: number }).status;
    message(status === 404 ? 'This link is not valid or has been replaced. Ask the person who sent it to you for a new link.' : (err as Error).message);
  }
}

applyTheme(undefined);
window.addEventListener('hashchange', () => window.location.reload());
void load();
