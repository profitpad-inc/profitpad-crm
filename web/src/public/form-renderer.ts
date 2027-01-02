import { el, publicApi, PublicApiError, pageUrlWith, queryParamsFromLocation, type AddressBlock, type AddressSuggestion, type FormField, type PhoneResult, type PickedAddress, type PublicForm } from './public-api';
import { visibleFields } from './conditions';
import { CARET, composePhone, loadPhoneRegions, regionForNumber, regionLabel, regionShort, type PhoneRegion } from './phone-regions';
import { DROPDOWN_CSS, enhanceSelect, type Dropdown } from './dropdown';
import { formKeys } from './form-keys';
import { isGmailTypo } from '../lib/email-typo';
import { patternMatches } from './pattern-check';
import { visitorField } from './visitor';

// Renders a published form into a container and submits it. Shared by the
// hosted page (/p/form/), embed.js and the builder's preview, so it uses plain
// DOM and styles scoped to .pcrm-form (FORM_CSS) that cannot clash with the
// host website. Fields with conditions show and hide as answers change.
//
// - Any field whose key is a query parameter of the page URL starts with that
//   value (?topic=Sales). Fields marked from_url are never shown: their value
//   comes only from the URL (?utm_source=newsletter).
// - When the form has custom HTML, that markup is used instead of generated
//   fields. Controls are found by name (the field key); [data-field=key] is
//   the element shown or hidden by conditions, [data-error=key] (optional)
//   shows that field's error and [data-error=_form] the form's.

export const FORM_CSS = `
.pcrm-form { --pcrm-primary: #1f7a74; --pcrm-text: #1f2328; --pcrm-muted: #5f6672; --pcrm-border: #d0d4da; --pcrm-field: #fff;
  font-family: Inter, system-ui, -apple-system, 'Segoe UI', sans-serif; font-size: 15px; font-weight: 400; line-height: 1.5;
  letter-spacing: normal; text-transform: none; text-align: left; color: var(--pcrm-text); max-width: 560px; box-sizing: border-box; }
.pcrm-form *, .pcrm-form *::before, .pcrm-form *::after { box-sizing: border-box; }
.pcrm-form form { display: flex; flex-direction: column; gap: 18px; margin: 0; padding: 0; }
.pcrm-form .pcrm-field { display: flex; flex-direction: column; gap: 6px; border: 0; padding: 0; margin: 0; min-width: 0; }
.pcrm-form [hidden] { display: none !important; }
/* one address asked as one question: its parts are lines under the address's name */
.pcrm-form .pcrm-address { display: flex; flex-direction: column; gap: 10px; border: 0; padding: 0; margin: 0; min-width: 0; }
.pcrm-form .pcrm-address > legend { display: block; font-weight: 600; font-size: 14px; line-height: 1.4; padding: 0; margin: 0 0 4px; float: none; }
.pcrm-form .pcrm-address .pcrm-field > .pcrm-label { font-weight: 400; font-size: 13px; color: var(--pcrm-muted); }
.pcrm-form .pcrm-label { display: block; font-weight: 600; font-size: 14px; line-height: 1.4; padding: 0; margin: 0; color: inherit; float: none; }
.pcrm-form .pcrm-help { color: var(--pcrm-muted); font-size: 13px; margin-top: -2px; }
.pcrm-form .pcrm-req { color: #b42318; margin-left: 3px; }
.pcrm-form input[type=text], .pcrm-form input[type=email], .pcrm-form input[type=tel], .pcrm-form input[type=url], .pcrm-form input[type=number],
.pcrm-form input[type=date], .pcrm-form input[type=datetime-local],
.pcrm-form select, .pcrm-form .pcrm-dd-face, .pcrm-form textarea { display: block; width: 100%; max-width: none; height: auto; min-height: 42px; font: inherit; font-size: 16px; line-height: 1.4; color: inherit;
  background-color: var(--pcrm-field); border: 1px solid var(--pcrm-border); border-radius: 8px; padding: 10px 12px; margin: 0; box-shadow: none;
  transition: border-color .15s, box-shadow .15s; }
.pcrm-form select:not([multiple]), .pcrm-form .pcrm-dd-face { -webkit-appearance: none; appearance: none; padding-right: 36px;
  background-image: ${CARET}; background-repeat: no-repeat; background-position: right 14px center; background-size: 12px; }
.pcrm-form input:hover, .pcrm-form select:hover, .pcrm-form .pcrm-dd-face:hover, .pcrm-form textarea:hover { border-color: color-mix(in srgb, var(--pcrm-text) 30%, var(--pcrm-border)); }
.pcrm-form input::placeholder, .pcrm-form textarea::placeholder { color: var(--pcrm-muted); opacity: 1; }
.pcrm-form textarea { min-height: 112px; resize: vertical; }
.pcrm-form .pcrm-phone { display: flex; gap: 6px; }
.pcrm-form .pcrm-phone input { flex: 1; min-width: 0; }
.pcrm-form .pcrm-phone .pcrm-dd { flex: none; }
.pcrm-form .pcrm-entry { display: flex; flex-direction: column; gap: 6px; min-width: 0; }
.pcrm-form .pcrm-entry-row { display: flex; flex-wrap: wrap; gap: 6px; }
.pcrm-form .pcrm-entry-row > input, .pcrm-form .pcrm-entry-row > .pcrm-phone { flex: 1 1 220px; min-width: 0; }
.pcrm-form .pcrm-entry-row > .pcrm-dd { flex: 0 0 140px; }
.pcrm-form input:focus, .pcrm-form select:focus, .pcrm-form .pcrm-dd-face:focus, .pcrm-form textarea:focus { outline: 2px solid transparent; outline-offset: 0; border-color: var(--pcrm-primary);
  box-shadow: 0 0 0 3px color-mix(in srgb, var(--pcrm-primary) 22%, transparent); }
.pcrm-form .pcrm-check { display: flex; gap: 10px; align-items: flex-start; font-weight: 400; font-size: 15px; line-height: 1.45; margin: 0; cursor: pointer; }
.pcrm-form .pcrm-check input { appearance: none; -webkit-appearance: none; position: relative; flex: none; width: 28px; height: 16px; margin: 0; padding: 0; border: 0; border-radius: 999px;
  background: var(--pcrm-border); cursor: pointer; vertical-align: middle; transition: background 0.15s; }
.pcrm-form .pcrm-check input::before { content: ''; position: absolute; top: 2px; left: 2px; width: 12px; height: 12px; border-radius: 50%; background: #fff; box-shadow: 0 1px 2px rgb(0 0 0 / 0.25); transition: transform 0.15s; }
.pcrm-form .pcrm-check input:checked { background: var(--pcrm-primary); }
.pcrm-form .pcrm-check input:checked::before { transform: translateX(12px); }
.pcrm-form .pcrm-check input:indeterminate { background: color-mix(in srgb, var(--pcrm-primary) 55%, var(--pcrm-border)); }
.pcrm-form .pcrm-check input:indeterminate::before { transform: translateX(6px); }
.pcrm-form .pcrm-check input:focus { box-shadow: none; }
.pcrm-form .pcrm-check input:focus-visible { outline: 2px solid var(--pcrm-primary); outline-offset: 2px; }
.pcrm-form .pcrm-check input:disabled { opacity: 0.5; cursor: default; }
.pcrm-form .pcrm-check input { margin-top: 3px; }
.pcrm-form .pcrm-check a { color: var(--pcrm-primary); text-decoration: underline; }
.pcrm-form .pcrm-choices { display: flex; flex-direction: column; gap: 8px; }
.pcrm-form .pcrm-invalid input, .pcrm-form .pcrm-invalid select, .pcrm-form .pcrm-invalid textarea, .pcrm-form .pcrm-invalid .pcrm-dd-face,
.pcrm-form input.pcrm-invalid, .pcrm-form select.pcrm-invalid, .pcrm-form textarea.pcrm-invalid { border-color: #b42318; }
.pcrm-form .pcrm-error { color: #b42318; font-size: 13px; line-height: 1.4; }
.pcrm-form .pcrm-error:empty { display: none; }
.pcrm-form button { align-self: flex-start; width: auto; height: auto; font: inherit; font-weight: 600; line-height: 1.25; letter-spacing: normal; text-transform: none;
  color: #fff; background: var(--pcrm-primary); border: 1px solid var(--pcrm-primary); border-radius: 8px; padding: 11px 22px; margin: 4px 0 0;
  box-shadow: none; cursor: pointer; transition: background-color .15s, border-color .15s; }
.pcrm-form button:hover { background: color-mix(in srgb, var(--pcrm-primary) 86%, #000); border-color: color-mix(in srgb, var(--pcrm-primary) 86%, #000); }
.pcrm-form button:focus-visible { outline: 2px solid var(--pcrm-primary); outline-offset: 2px; }
.pcrm-form button:disabled { opacity: .6; cursor: default; }
.pcrm-form .pcrm-hp { position: absolute !important; left: -10000px !important; width: 1px; height: 1px; overflow: hidden; }
.pcrm-form .pcrm-next { margin-top: 28px; }
/* a booking page under the thank-you message takes the full width it is given */
.pcrm-form.pcrm-has-next { max-width: none; }
.pcrm-form .pcrm-address { position: relative; }
.pcrm-form .pcrm-address-list { position: absolute; z-index: 20; left: 0; right: 0; top: calc(100% + 4px); margin: 0; padding: 4px; list-style: none; max-height: 260px; overflow-y: auto; background: var(--pcrm-bg, #fff); color: var(--pcrm-text, #111); border: 1px solid var(--pcrm-border, #d1d5db); border-radius: 8px; box-shadow: 0 8px 24px rgb(0 0 0 / 0.12); }
.pcrm-form .pcrm-address-list li { padding: 8px 10px; border-radius: 6px; cursor: pointer; font-size: 15px; line-height: 1.3; }
.pcrm-form .pcrm-address-list li[aria-selected='true'], .pcrm-form .pcrm-address-list li:hover { background: color-mix(in srgb, var(--pcrm-text, #111) 8%, transparent); }
.pcrm-form .pcrm-address-list small { display: block; opacity: 0.7; font-size: 13px; }
.pcrm-form .pcrm-done { padding: 16px 18px; border-radius: 8px; background: #ecfdf3; border-left: 3px solid #17b26a; color: #05603a; white-space: pre-line; }
.pcrm-form .pcrm-muted { color: var(--pcrm-muted); }
.pcrm-form .pcrm-rating { display: flex; flex-wrap: wrap; gap: 6px; }
.pcrm-form .pcrm-rate { position: relative; flex: 1 1 0; min-width: 40px; max-width: 64px; margin: 0; cursor: pointer; }
.pcrm-form .pcrm-rate input { position: absolute; inset: 0; width: 100%; height: 100%; margin: 0; opacity: 0; cursor: pointer; }
.pcrm-form .pcrm-rate span { display: flex; align-items: center; justify-content: center; min-height: 44px; border: 1px solid var(--pcrm-border); border-radius: 8px;
  background: var(--pcrm-field); font-weight: 600; font-size: 16px; line-height: 1; transition: background-color .15s, border-color .15s, color .15s; }
.pcrm-form .pcrm-rate:hover span { border-color: var(--pcrm-primary); }
.pcrm-form .pcrm-rate input:checked + span { background: var(--pcrm-primary); border-color: var(--pcrm-primary); color: #fff; }
.pcrm-form .pcrm-rate input:focus-visible + span { outline: 2px solid var(--pcrm-primary); outline-offset: 2px; }
.pcrm-form .pcrm-rating-stars .pcrm-rate, .pcrm-form .pcrm-rating-faces .pcrm-rate { flex: 0 0 auto; min-width: 48px; }
.pcrm-form .pcrm-rating-stars .pcrm-rate span { border: 0; background: none; font-size: 32px; color: var(--pcrm-border); min-height: 44px; }
.pcrm-form .pcrm-rating-stars .pcrm-rate.pcrm-on span, .pcrm-form .pcrm-rating-stars .pcrm-rate input:checked + span { background: none; color: #f5b301; }
.pcrm-form .pcrm-rating-faces .pcrm-rate span { font-size: 28px; filter: grayscale(1); opacity: .6; }
.pcrm-form .pcrm-rating-faces .pcrm-rate input:checked + span { filter: none; opacity: 1; background: color-mix(in srgb, var(--pcrm-primary) 14%, var(--pcrm-field)); color: inherit; }
.pcrm-form .pcrm-rating-ends { display: flex; justify-content: space-between; gap: 12px; color: var(--pcrm-muted); font-size: 13px; }
.pcrm-form .pcrm-greeting { margin: 0 0 14px; }
@media (max-width: 480px) { .pcrm-form .pcrm-rating-numbers .pcrm-rate { flex: 0 0 calc((100% - 30px) / 6); } }
.pcrm-form .pcrm-draft-note { margin: 0 0 14px; padding: 8px 12px; border-radius: 8px; font-size: 13px; line-height: 1.4; background: #fffaeb; border-left: 3px solid #f79009; color: #93370d; }
@media (prefers-reduced-motion: reduce) { .pcrm-form *, .pcrm-form *::before, .pcrm-form *::after { transition: none !important; } }
${DROPDOWN_CSS}`;

// target: the page, or a shadow root (embedded booking pages)
export function injectFormCss(target: Document | ShadowRoot = document): void {
  if (target.getElementById('pcrm-form-css')) return;
  (target instanceof Document ? target.head : target).append(el('style', { id: 'pcrm-form-css' }, FORM_CSS));
}

// Email boxes are plain text with the email keyboard: browsers turn off text
// replacement (macOS Text Replacements such as "pma" -> an address) and
// autocorrect in type=email boxes. The address is still checked (formatProblem).
const INPUT_TYPE: Record<string, string> = { phone: 'tel', url: 'url' };

// A survey score: radio buttons drawn as a row of numbers, stars or faces.
const FACES = ['\u{1F61E}', '\u{1F641}', '\u{1F610}', '\u{1F642}', '\u{1F604}'];
const FACE_WORDS = ['Very dissatisfied', 'Dissatisfied', 'Neutral', 'Satisfied', 'Very satisfied'];
function ratingControl(f: FormField, id: string): HTMLElement {
  const { min, max } = f.scale ?? { min: 0, max: 10 };
  const style = f.style ?? 'numbers';
  const options: HTMLElement[] = [];
  for (let n = min; n <= max; n++) {
    const face = style === 'faces' ? FACES[n - min] ?? String(n) : null;
    const words = style === 'faces' ? FACE_WORDS[n - min] : style === 'stars' ? `${n} of ${max} stars` : String(n);
    options.push(el('label', { class: 'pcrm-rate', for: `${id}-${n}` },
      el('input', { type: 'radio', id: `${id}-${n}`, name: f.name, value: String(n), 'aria-label': words }),
      el('span', { 'aria-hidden': 'true' }, style === 'stars' ? '\u2605' : face ?? String(n))));
  }
  const ends = f.low_label || f.high_label
    ? el('div', { class: 'pcrm-rating-ends', 'aria-hidden': 'true' }, el('span', {}, f.low_label ?? ''), el('span', {}, f.high_label ?? ''))
    : null;
  return el('div', {}, el('div', { class: `pcrm-rating pcrm-rating-${style}` }, ...options), ends);
}

function control(f: FormField, id: string): HTMLElement {
  const common = { id, name: f.name, required: f.required, placeholder: f.placeholder };
  switch (f.type) {
    case 'rating':
      return ratingControl(f, id);
    case 'textarea':
      return el('textarea', { ...common, maxlength: '5000' });
    case 'select':
      return el('select', common, el('option', { value: '' }, f.required ? 'Choose...' : ''), ...(f.options ?? []).map((o) => el('option', { value: o.value }, o.label)));
    case 'multiselect':
      return el('div', { class: 'pcrm-choices' }, ...(f.options ?? []).map((o, i) =>
        el('label', { class: 'pcrm-check', for: `${id}-${i}` }, el('input', { type: 'checkbox', id: `${id}-${i}`, name: f.name, value: o.value }), el('span', {}, o.label))));
    case 'checkbox':
      return el('input', { ...common, type: 'checkbox', value: 'true' });
    case 'number':
      return el('input', { ...common, type: 'number', step: 'any' });
    case 'date':
      return el('input', { ...common, type: 'date' });
    case 'datetime':
      return el('input', { ...common, type: 'datetime-local' });
    default:
      return el('input', {
        ...common,
        type: INPUT_TYPE[f.format ?? ''] ?? 'text',
        autocomplete: f.format === 'email' ? 'email' : f.format === 'phone' ? 'tel' : undefined,
        ...(f.format === 'email' ? { inputmode: 'email', autocapitalize: 'off' } : {}),
        maxlength: '500'
      });
  }
}

// The submit button's words: a form left on the generic "Submit" says what
// it does instead ("Send"); any other wording the builder chose is kept.
const submitText = (label: string | undefined) => (!label?.trim() || label.trim().toLowerCase() === 'submit' ? 'Send' : label);

// A label's words, with the links it names (a consent box's terms and policy)
function labelOf(f: FormField): (Node | string)[] {
  const out: (Node | string)[] = [];
  let rest = f.label;
  for (const l of f.links ?? []) {
    const at = rest.lastIndexOf(l.label);
    if (at < 0) continue;
    out.push(rest.slice(0, at), el('a', { href: l.url, target: '_blank', rel: 'noopener' }, l.label));
    rest = rest.slice(at + l.label.length);
  }
  return [...out, rest];
}

const noticeOf = (f: FormField) => el('div', { class: 'pcrm-help' }, f.notice!);

// Generated markup for the fields the form asks. The builder's "Customize
// HTML" starts from the same structure (see formHtml).
function generatedField(f: FormField, id: string): HTMLElement {
  const input = control(f, id);
  const error = el('div', { class: 'pcrm-error', role: 'alert', 'data-error': f.name });
  const req = f.required ? el('span', { class: 'pcrm-req', 'aria-hidden': 'true' }, '*') : null;
  const help = f.help ? el('div', { class: 'pcrm-help' }, f.help) : null;
  if (f.type === 'checkbox') {
    return el('div', { class: 'pcrm-field', 'data-field': f.name }, el('label', { class: 'pcrm-check', for: id }, input, el('span', {}, ...labelOf(f), req)), help, error);
  }
  if (f.type === 'multiselect' || f.type === 'rating') {
    return el('fieldset', { class: 'pcrm-field', 'data-field': f.name }, el('legend', { class: 'pcrm-label' }, f.label, req), help, input, error);
  }
  return el('div', { class: 'pcrm-field', 'data-field': f.name }, el('label', { class: 'pcrm-label', for: id }, f.label, req), help, input, error, f.notice ? noticeOf(f) : null);
}

// The same structure as an HTML string, for the builder's "Customize HTML".
// Fields of one address (blocks) go inside one fieldset with the address's
// name as its legend, one line per part; everything else stays as it is.
function withAddressBlocks(fields: FormField[], render: (f: FormField) => HTMLElement, blocks: AddressBlock[] = []): HTMLElement[] {
  const out: HTMLElement[] = [];
  let open: { block: AddressBlock; set: HTMLElement } | null = null;
  for (const f of fields) {
    const block = blocks.find((b) => b.fields.includes(f.name));
    if (!block) { open = null; out.push(render(f)); continue; }
    if (!open || open.block !== block) {
      open = { block, set: el('fieldset', { class: 'pcrm-address' }, el('legend', {}, block.label)) };
      out.push(open.set);
    }
    open.set.append(render(f));
  }
  return out;
}

export function formHtml(def: PublicForm['definition'], blocks?: AddressBlock[]): string {
  const box = document.createElement('div');
  const form = el('form', {}, ...withAddressBlocks(def.fields.filter((f) => !f.from_url), (f) => generatedField(f, `f-${f.name}`), blocks),
    el('div', { class: 'pcrm-error', 'data-error': '_form' }), el('button', { type: 'submit' }, submitText(def.submit_label)));
  box.append(form);
  return box.innerHTML.replace(/></g, '>\n<');
}

// The answer key that carries a labelable field's label (api/src/forms.ts).
const labelKey = (name: string) => `${name}__label`;

// one token per address search, so Google bills the typing and the pick together
function newAddressSession(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  return [...bytes].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const controlsNamed = (form: HTMLFormElement, name: string) =>
  [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement>('input, select, textarea')].filter((c) => c.name === name);

// The answer to one asked field as the API wants it.
function readValue(form: HTMLFormElement, f: FormField): unknown {
  const controls = controlsNamed(form, f.name);
  const checked = (c: HTMLElement) => (c as HTMLInputElement).checked;
  switch (f.type) {
    case 'checkbox':
      return controls.some((c) => c instanceof HTMLInputElement && checked(c));
    case 'multiselect':
      return controls.flatMap((c) => (c instanceof HTMLSelectElement ? [...c.selectedOptions].map((o) => o.value) : checked(c) ? [c.value] : []));
    case 'select': {
      const radios = controls.filter((c) => c instanceof HTMLInputElement && c.type === 'radio');
      return radios.length ? (radios.find(checked)?.value ?? '') : (controls[0]?.value ?? '');
    }
    case 'rating': {
      const picked = controls.find((c) => c instanceof HTMLInputElement && c.type === 'radio' ? checked(c) : !!c.value);
      const n = picked ? Number(picked.value) : NaN;
      return Number.isInteger(n) ? n : '';
    }
    case 'datetime': {
      const v = controls[0]?.value ?? '';
      // datetime-local is the visitor's local time; send an exact instant
      return v ? new Date(v).toISOString() : '';
    }
    default:
      return (controls[0]?.value ?? '').trim();
  }
}

const TRUE = ['true', '1', 'yes', 'on'];

// A from_url field's value, or a prefill for an asked field.
function fromParams(params: URLSearchParams, f: FormField): unknown {
  if (!params.has(f.name)) return undefined;
  const all = params.getAll(f.name);
  if (f.type === 'multiselect') return all.flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);
  if (f.type === 'checkbox') return TRUE.includes((all[0] ?? '').toLowerCase());
  return (all[0] ?? '').trim();
}

function prefill(form: HTMLFormElement, f: FormField, value: unknown): void {
  for (const c of controlsNamed(form, f.name)) {
    if (c instanceof HTMLInputElement && (c.type === 'checkbox' || c.type === 'radio')) {
      c.checked = f.type === 'checkbox' ? value === true : Array.isArray(value) ? value.includes(c.value) : c.value === value;
    } else if (c instanceof HTMLSelectElement && c.multiple) {
      for (const o of c.options) o.selected = Array.isArray(value) && value.includes(o.value);
    } else if (typeof value === 'string') {
      c.value = f.type === 'datetime' ? value.slice(0, 16) : value;
    }
  }
}

const isEmpty = (v: unknown) => v === undefined || v === '' || v === false || (Array.isArray(v) && v.length === 0);


// Same checks as the API (api/src/forms.ts cleanValue), for quicker feedback.
// matches: the custom pattern's result (pattern-check.ts).
function formatProblem(f: FormField, v: unknown, matches: boolean | null = null): string | null {
  if (typeof v !== 'string' || !v) return null;
  if (f.format === 'email' && !/^(?!.*\.\.)[^\s@]+@[^\s@]+\.[^\s@]+$/.test(v)) return `${f.label} must be an email address.`;
  if (f.format === 'email' && isGmailTypo(v)) return `${f.label}: did you mean @gmail.com? Please check the address.`;
  if (f.format === 'url' && !/^https?:\/\/\S+$/.test(v)) return `${f.label} must be a web address starting with http:// or https://.`;
  if (f.format === 'regex' && matches === false) return f.pattern_message ?? `${f.label} is not in the expected format.`;
  return null;
}

const hasPattern = (f: FormField) => f.format === 'regex' && Boolean(f.pattern);

let counter = 0;

const DRAFT_NOTE = 'Draft form: it will accept answers once it is published.';

// preview: the builder's preview; checks answers but sends nothing.
// params: query parameters to use instead of the page's (the preview).
// checkPhone: how phone answers are checked (default: the form's public
// endpoint; the builder's preview uses the signed-in API).
// onSubmit: hands the checked answers to the caller instead of submitting
// the form (booking pages send them with the booking); errors it throws show
// on the form like the API's. submitLabel replaces the form's button text and
// initialValues refills answers given earlier (going back a step).
export function renderForm(container: HTMLElement, opts: {
  apiBase: string; key: string; form: PublicForm; preview?: boolean; params?: URLSearchParams;
  checkPhone?: (number: string) => Promise<PhoneResult>;
  onSubmit?: (values: Record<string, unknown>, bot: { hp: string; elapsed: number }) => Promise<void>;
  submitLabel?: string;
  initialValues?: Record<string, unknown>;
  // fields shown with their initial value but not editable (a signing
  // request's answers staff filled in and locked; the API keeps their values)
  lockedFields?: string[];
  // a survey's personal link token (?t=): sent with the answers; with a
  // ?score= in the link, that score is sent as soon as the form opens and the
  // rest of the answers complete it
  token?: string | null;
  // a form with territory routing: after the answers are sent, the API names
  // the booking page for this lead. The caller draws it in `holder`, under the
  // thank-you message; `prefill` carries the answers by field name, so the
  // booking page does not ask for the name and email again.
  onNext?: (next: { booking_key: string }, holder: HTMLElement, prefill: URLSearchParams) => void;
}): void {
  const definition = opts.form.definition;
  const skip = new Set(opts.form.personal?.skip ?? []);
  const asked = definition.fields.filter((f) => !f.from_url && !skip.has(f.name));
  const fromUrl = definition.fields.filter((f) => f.from_url);
  const params = opts.params ?? queryParamsFromLocation();
  const api = publicApi(opts.apiBase);
  const shownAt = Date.now();
  const prefix = `pcrm-${++counter}`;
  container.classList.add('pcrm-form');
  if (opts.form.theme.primary) container.style.setProperty('--pcrm-primary', opts.form.theme.primary);
  container.replaceChildren();

  let form: HTMLFormElement;
  if (opts.form.html) {
    container.innerHTML = opts.form.html; // cleaned by the API (no scripts or handlers)
    const found = container.querySelector('form');
    if (!found) {
      container.replaceChildren(el('p', { class: 'pcrm-muted' }, 'This form is not set up correctly.'));
      return;
    }
    form = found;
    // custom HTML without the consent boxes gets them before its button
    const beforeButton = (box: HTMLElement) => {
      const submit = form.querySelector('button[type=submit], button:not([type]), input[type=submit]');
      if (submit) submit.before(box);
      else form.append(box);
    };
    for (const f of asked.filter((x) => x.notice && controlsNamed(form, x.name).length)) beforeButton(noticeOf(f));
    for (const consent of asked.filter((f) => f.consent)) {
      if (controlsNamed(form, consent.name).length) continue;
      beforeButton(generatedField(consent, `${prefix}-${consent.name}`));
    }
  } else {
    form = el('form', {}, ...withAddressBlocks(asked, (f) => generatedField(f, `${prefix}-${f.name}`), opts.form.address_blocks),
      el('div', { class: 'pcrm-error', role: 'alert', 'data-error': '_form' }),
      el('button', { type: 'submit' }, opts.submitLabel ?? submitText(definition.submit_label)));
    container.append(form);
  }
  form.noValidate = true;
  form.removeAttribute('action');
  // a draft form inside a landing page's draft: shown to be checked, not sent
  if (opts.form.draft) container.prepend(el('p', { class: 'pcrm-draft-note', role: 'note' }, DRAFT_NOTE));
  // Enter / Shift+Enter move between fields, Cmd/Ctrl+Enter sends (form-keys.ts)
  formKeys(form);
  // every single-choice select opens the CRM's dropdown list
  const dropdowns: Dropdown[] = [...form.querySelectorAll('select')].filter((s) => !s.multiple).map((s) => enhanceSelect(s));

  // Email and phone properties can carry a label (work, personal). Visitors
  // are not asked for it: that is CRM bookkeeping, so no label menu is added
  // beside the box. Custom HTML that has its own "<name>__label" control still
  // sends what the visitor picked there.
  const labelOf = new Map<string, () => string>();
  for (const f of asked) {
    if (!f.can_label || (f.format !== 'email' && f.format !== 'phone')) continue;
    const own = controlsNamed(form, labelKey(f.name));
    if (!own.length) continue;
    labelOf.set(f.name, () => {
      const radios = own.filter((c) => c instanceof HTMLInputElement && c.type === 'radio') as HTMLInputElement[];
      return (radios.length ? (radios.find((r) => r.checked)?.value ?? '') : own[0].value).trim();
    });
  }

  // where each field shows, hides and reports errors
  const wrappers = new Map<string, HTMLElement[]>();
  const errors = new Map<string, HTMLElement>();
  for (const f of asked) {
    const controls = controlsNamed(form, f.name);
    const wrapper = form.querySelector<HTMLElement>(`[data-field="${f.name}"]`) ?? controls[0]?.closest<HTMLElement>('.pcrm-field');
    const parts = wrapper ? [wrapper] : [...controls.map((c) => c.closest<HTMLElement>('.pcrm-entry') ?? c.closest<HTMLElement>('.pcrm-dd') ?? c), ...controls.flatMap((c) => (c.id ? [...form.querySelectorAll<HTMLElement>(`label[for="${c.id}"]`)] : []))];
    wrappers.set(f.name, parts);
    let error = form.querySelector<HTMLElement>(`[data-error="${f.name}"]`);
    if (!error) {
      error = el('div', { class: 'pcrm-error', role: 'alert' });
      if (wrapper) wrapper.append(error);
      else controls[controls.length - 1]?.after(error);
    }
    errors.set(f.name, error);
  }
  let formError = form.querySelector<HTMLElement>('[data-error="_form"]');
  if (!formError) {
    formError = el('div', { class: 'pcrm-error', role: 'alert' });
    const submit = form.querySelector('button[type=submit], button:not([type]), input[type=submit]');
    if (submit) submit.before(formError);
    else form.append(formError);
  }
  // honeypot: hidden from people, filled by bots
  const hp = el('input', { type: 'text', name: '_hp', tabindex: '-1', autocomplete: 'off', 'aria-hidden': 'true' });
  form.append(el('div', { class: 'pcrm-hp' }, hp));

  for (const f of asked) {
    // consent is the visitor's own tick: never from the page address or the HTML
    const v = opts.initialValues?.[f.name] ?? (f.consent ? false : fromParams(params, f));
    if (v !== undefined) prefill(form, f, v);
  }
  for (const name of opts.lockedFields ?? []) {
    if (opts.initialValues?.[name] === undefined) continue;
    for (const c of controlsNamed(form, name)) {
      c.disabled = true;
      c.setAttribute('aria-readonly', 'true');
    }
  }
  for (const d of dropdowns) d.refresh();

  // Address lookup (the form's own switch, Settings > Google Maps): the street
  // box of an address suggests addresses as the visitor types, and a picked
  // one fills the address's other questions on the form. Typing on without
  // picking is always allowed.
  const addressParts = opts.preview ? undefined : opts.form.address_fields;
  if (addressParts) {
    const set = (f: FormField, value: string) => {
      const c = controlsNamed(form, f.name)[0];
      if (!c) return;
      if (c instanceof HTMLSelectElement) {
        const want = value.toLowerCase();
        const option = [...c.options].find((o) => o.value.toLowerCase() === want) ?? [...c.options].find((o) => o.text.trim().toLowerCase() === want);
        if (!option) return;
        c.value = option.value;
      } else {
        c.value = value;
      }
      c.dispatchEvent(new Event('input', { bubbles: true }));
      c.dispatchEvent(new Event('change', { bubbles: true }));
    };
    const fill = (group: number, a: PickedAddress) => {
      for (const f of asked) {
        const p = addressParts[f.name];
        if (!p || p.group !== group) continue;
        const isSelect = controlsNamed(form, f.name)[0] instanceof HTMLSelectElement;
        if (p.part === 'street_1') set(f, a.street_1);
        else if (p.part === 'street_2') set(f, a.street_2);
        else if (p.part === 'city') set(f, a.city);
        else if (p.part === 'postal_code') set(f, a.postal_code);
        else if (p.part === 'county') set(f, a.county ?? '');
        else if (p.part === 'province') { set(f, a.province_code); if (isSelect) set(f, a.province_name); }
        else if (p.part === 'country') { if (isSelect) set(f, a.country_code); set(f, a.country_name); }
      }
      for (const d of dropdowns) d.refresh();
    };
    for (const f of asked) {
      const part = addressParts[f.name];
      const input = controlsNamed(form, f.name)[0];
      if (part?.part !== 'street_1' || !(input instanceof HTMLInputElement) || input.readOnly) continue;
      const holder = el('div', { class: 'pcrm-address' });
      input.replaceWith(holder);
      holder.append(input);
      input.setAttribute('autocomplete', 'off');
      input.setAttribute('role', 'combobox');
      input.setAttribute('aria-autocomplete', 'list');
      input.setAttribute('aria-expanded', 'false');
      const list = el('ul', { class: 'pcrm-address-list', role: 'listbox', id: `${prefix}-address-${f.name}` });
      input.setAttribute('aria-controls', list.id);
      let session = newAddressSession();
      let shown: AddressSuggestion[] = [];
      let active = -1;
      let timer: ReturnType<typeof setTimeout> | undefined;
      let asked_ = 0;
      let off = false; // the lookup is not available: the box stays a plain box
      const close = () => { shown = []; active = -1; list.remove(); input.setAttribute('aria-expanded', 'false'); };
      const draw = () => {
        list.replaceChildren(...shown.map((s, i) => {
          const li = el('li', { role: 'option', 'aria-selected': String(i === active) }, s.main || s.label);
          if (s.secondary) li.append(el('small', {}, s.secondary));
          // mousedown: before the box loses focus
          li.addEventListener('mousedown', (e) => { e.preventDefault(); void pick(s); });
          return li;
        }));
        if (shown.length) { holder.append(list); input.setAttribute('aria-expanded', 'true'); } else close();
      };
      const pick = async (s: AddressSuggestion) => {
        close();
        try {
          const { address } = await api.addressDetails(opts.key, s.place_id, session);
          fill(part.group, address);
        } catch {
          input.value = s.main || s.label; // the rest is typed by hand
        }
        session = newAddressSession();
      };
      input.addEventListener('input', (e) => {
        // (filling the box from a picked address also fires input)
        if (!e.isTrusted || off) return;
        clearTimeout(timer);
        const query = input.value.trim();
        if (query.length < 4) return close();
        timer = setTimeout(async () => {
          const mine = ++asked_;
          try {
            const { suggestions } = await api.addressSuggest(opts.key, query, session);
            if (mine !== asked_) return;
            shown = suggestions.slice(0, 6);
            active = -1;
            draw();
          } catch (err) {
            // not set up, not allowed here, or too many requests: stop asking
            if (err instanceof PublicApiError && err.status !== 502) off = true;
            close();
          }
        }, 280);
      });
      input.addEventListener('keydown', (e) => {
        if (!shown.length) return;
        if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
          e.preventDefault();
          active = (active + (e.key === 'ArrowDown' ? 1 : -1) + shown.length) % shown.length;
          draw();
        } else if (e.key === 'Enter' && active >= 0) {
          e.preventDefault();
          e.stopPropagation();
          void pick(shown[active]);
        } else if (e.key === 'Escape') {
          e.stopPropagation();
          close();
        }
      }, true);
      input.addEventListener('blur', () => setTimeout(close, 120));
    }
  }
  const urlValues = Object.fromEntries(fromUrl.map((f) => [f.name, fromParams(params, f)]).filter(([, v]) => !isEmpty(v)));

  // Country pickers in front of phone inputs (added once the region list
  // arrives; until then numbers without + are read as the API's default).
  const phoneFields = asked.filter((f) => f.format === 'phone');
  const pickers = new Map<string, HTMLSelectElement>();
  const pickerFaces = new Map<string, Dropdown>();
  const setRegion = (name: string, region: string) => {
    const select = pickers.get(name);
    if (!select) return;
    select.value = region;
    pickerFaces.get(name)!.refresh();
  };
  let regionList: PhoneRegion[] = [];
  const regionOf = (name: string) => regionList.find((r) => r.region === pickers.get(name)?.value);
  const answerOf = (f: FormField) => {
    const v = readValue(form, f);
    return f.format === 'phone' && typeof v === 'string' ? composePhone(v, regionOf(f.name)) : v;
  };
  const answers = (): Record<string, unknown> => ({ ...urlValues, ...Object.fromEntries(asked.map((f) => [f.name, answerOf(f)])) });
  const setInvalid = (name: string, on: boolean) => {
    for (const w of wrappers.get(name) ?? []) w.classList.toggle('pcrm-invalid', on);
  };
  const update = () => {
    const shown = visibleFields(definition.fields, answers());
    for (const [name, parts] of wrappers) for (const p of parts) p.hidden = !shown.has(name);
    return shown;
  };
  form.addEventListener('input', update);
  form.addEventListener('change', update);
  update();

  // star ratings light up every star up to the one picked
  const paintStars = () => {
    for (const group of form.querySelectorAll<HTMLElement>('.pcrm-rating-stars')) {
      const radios = [...group.querySelectorAll<HTMLInputElement>('input[type=radio]')];
      const at = radios.findIndex((r) => r.checked);
      radios.forEach((r, i) => r.closest('.pcrm-rate')?.classList.toggle('pcrm-on', at >= 0 && i <= at));
    }
  };
  form.addEventListener('change', paintStars);
  paintStars();

  // A personal survey link with a score (the buttons in an email): the score
  // is sent at once, so it counts even if the page is closed; the rest of the
  // answers are added to the same answer (edit token) when they press Send.
  let editToken: string | null = null;
  const token = opts.token && opts.form.personal ? opts.token : null;
  const scoreField = definition.survey ? asked.find((f) => f.type === 'rating') : undefined;
  const oneClick = token && scoreField && !opts.preview && !opts.form.draft && !opts.onSubmit ? readValue(form, scoreField) : '';
  let oneClickSent: Promise<void> | null = null;
  if (oneClick !== '') {
    oneClickSent = api.submit(opts.key, {
      values: { ...urlValues, [scoreField!.name]: oneClick },
      page_url: pageUrlWith(params),
      ...visitorField(),
      token: token!,
      one_click: true,
      _hp: '',
      _elapsed: 0
    }).then((res) => {
      if (res.already_answered) container.replaceChildren(el('div', { class: 'pcrm-done', role: 'status' }, res.message));
      else editToken = res.edit_token ?? null;
    }).catch(() => {
      // sent again with the rest of the answers
    });
  }

  // Formats are checked when the visitor leaves a field; while an error
  // shows, it clears as soon as the answer becomes valid. Phone answers are
  // checked by the API and, when valid, rewritten as +1 888-234-5678 ext9.
  const fieldOf = (target: EventTarget | null) => {
    const name = (target as HTMLInputElement | null)?.name;
    return name ? asked.find((f) => f.name === name && f.format) : undefined;
  };
  const checkPhone = opts.checkPhone ?? ((number: string) => api.phone(opts.key, number));
  // last answer per phone field: the text it was given for, and the result
  const phones = new Map<string, { input: string; result: PhoneResult }>();
  const phoneError = (f: FormField, r: PhoneResult) => `${f.label} must be a valid phone number${r.reason ? ` (${r.reason})` : ''}.`;
  // The number stays as typed when it is not valid; it is just not sent.
  async function checkPhoneField(f: FormField, c: HTMLInputElement) {
    const typed = c.value.trim();
    const input = composePhone(typed, regionOf(f.name));
    if (!input) return;
    let result: PhoneResult;
    try {
      result = await checkPhone(input);
    } catch {
      return; // offline or refused: the API checks again on submit
    }
    if (c.value.trim() !== typed) return; // changed while we asked
    if (result.valid && result.display) {
      c.value = result.display;
      const picker = pickers.get(f.name);
      if (picker && result.region && regionList.some((r) => r.region === result.region)) setRegion(f.name, result.region);
      phones.set(f.name, { input: result.display, result });
      errors.get(f.name)!.textContent = '';
      setInvalid(f.name, false);
      update();
    } else {
      phones.set(f.name, { input, result });
      errors.get(f.name)!.textContent = phoneError(f, result);
      setInvalid(f.name, true);
    }
  }

  if (phoneFields.length) {
    loadPhoneRegions(opts.apiBase).then(({ regions, default: fallback }) => {
      regionList = regions;
      for (const f of phoneFields) {
        const input = controlsNamed(form, f.name).find((c): c is HTMLInputElement => c instanceof HTMLInputElement);
        if (!input || pickers.has(f.name)) continue;
        const select = el('select', { class: 'pcrm-phone-country', 'aria-label': `${f.label} country` },
          ...regions.map((r) => el('option', { value: r.region }, regionLabel(r))));
        const box = el('div', { class: 'pcrm-phone' });
        input.before(box);
        box.append(select, input);
        pickers.set(f.name, select);
        // the closed picker shows the flag; the open list has the names
        pickerFaces.set(f.name, enhanceSelect(select, { face: (s) => regionShort(regionList.find((r) => r.region === s.value)) }));
        setRegion(f.name, regionForNumber(input.value, regions, fallback) ?? fallback);
        select.addEventListener('change', () => {
          setRegion(f.name, select.value);
          errors.get(f.name)!.textContent = '';
          setInvalid(f.name, false);
          void checkPhoneField(f, input);
        });
        if (input.value.trim()) {
          void checkPhoneField(f, input);
        }
      }
    }).catch(() => {
      for (const f of phoneFields) {
        const input = controlsNamed(form, f.name).find((c): c is HTMLInputElement => c instanceof HTMLInputElement);
        if (input?.value.trim()) void checkPhoneField(f, input);
      }
    });
  }
  const checkFormat = async (f: FormField, addErrors: boolean) => {
    const v = readValue(form, f);
    const error = errors.get(f.name)!;
    let matches: boolean | null = null;
    if (hasPattern(f) && typeof v === 'string' && v && (addErrors || error.textContent)) {
      matches = await patternMatches(f.pattern!, v);
      if (readValue(form, f) !== v) return; // typed on meanwhile
    }
    const problem = formatProblem(f, v, matches);
    if (problem && addErrors) {
      error.textContent = problem;
      setInvalid(f.name, true);
    } else if (!problem && error.textContent) {
      error.textContent = '';
      setInvalid(f.name, false);
    }
  };
  form.addEventListener('focusout', (e) => {
    const f = fieldOf(e.target);
    if (!f) return;
    if (f.format === 'phone') void checkPhoneField(f, e.target as HTMLInputElement);
    else void checkFormat(f, true);
  });
  form.addEventListener('input', (e) => {
    const f = fieldOf(e.target);
    if (!f) return;
    if (f.format === 'phone') {
      // being corrected: the error goes, the API checks again on leaving
      errors.get(f.name)!.textContent = '';
      setInvalid(f.name, false);
    } else void checkFormat(f, false);
  });

  let checking = false;
  form.addEventListener('submit', async (e) => {
    e.preventDefault();
    if (checking) return;
    const matches = new Map<string, boolean | null>();
    if (asked.some(hasPattern)) {
      checking = true;
      const now = answers();
      await Promise.all(asked.filter(hasPattern).map(async (f) => {
        const v = now[f.name];
        if (typeof v === 'string' && v) matches.set(f.name, await patternMatches(f.pattern!, v));
      }));
      checking = false;
    }
    formError!.textContent = '';
    for (const [name, node] of errors) {
      node.textContent = '';
      setInvalid(name, false);
    }
    const all = answers();
    const shown = update();
    const values: Record<string, unknown> = { ...urlValues };
    let firstBad: string | null = null;
    const bad = (f: FormField, message: string) => {
      errors.get(f.name)!.textContent = message;
      setInvalid(f.name, true);
      firstBad ??= f.name;
    };
    for (const f of asked) {
      if (!shown.has(f.name)) continue;
      const v = all[f.name];
      if (isEmpty(v)) {
        // an on/off field's label is a whole sentence (a consent), so it is not repeated
        if (f.required) bad(f, f.type === 'checkbox' ? 'Please tick this box to continue.' : `${f.label} is required.`);
        continue;
      }
      const known = f.format === 'phone' ? phones.get(f.name) : undefined;
      const problem = known && known.input === v && !known.result.valid ? phoneError(f, known.result) : formatProblem(f, v, matches.get(f.name));
      if (problem) bad(f, problem);
      else {
        values[f.name] = v;
        const label = labelOf.get(f.name)?.();
        if (label) values[labelKey(f.name)] = label;
      }
    }
    if (firstBad) {
      controlsNamed(form, firstBad)[0]?.focus();
      return;
    }
    if (opts.form.draft) {
      formError!.textContent = DRAFT_NOTE;
      return;
    }
    if (opts.preview) {
      container.replaceChildren(el('div', { class: 'pcrm-done', role: 'status' }, definition.success_message));
      return;
    }
    const submit = form.querySelector<HTMLButtonElement | HTMLInputElement>('button[type=submit], button:not([type]), input[type=submit]');
    if (submit) submit.disabled = true;
    try {
      if (opts.onSubmit) {
        await opts.onSubmit(values, { hp: hp.value, elapsed: Date.now() - shownAt });
        if (submit) submit.disabled = false;
        return;
      }
      const pageUrl = pageUrlWith(params);
      // the one-click score may still be on its way: finish that answer, not a second one
      if (oneClickSent) await oneClickSent;
      const res = editToken
        ? await api.finishSurvey(opts.key, editToken, values)
        : await api.submit(opts.key, {
          values,
          page_url: pageUrl,
          // ties this browser's page views to the contact (visitor.ts)
          ...visitorField(),
          ...(token ? { token } : {}),
          _hp: hp.value,
          _elapsed: Date.now() - shownAt
        });
      const done = el('div', { class: 'pcrm-done', role: 'status' }, res.message);
      const next = (res as { next?: { booking_key: string } }).next;
      if (next?.booking_key && opts.onNext) {
        const prefill = new URLSearchParams();
        for (const [k, v] of Object.entries(values)) {
          for (const one of Array.isArray(v) ? v : [v]) {
            if (typeof one === 'string' || typeof one === 'number') prefill.append(k, String(one));
          }
        }
        const holder = el('div', { class: 'pcrm-next' });
        container.classList.add('pcrm-has-next');
        container.replaceChildren(done, holder);
        opts.onNext(next, holder, prefill);
      } else {
        container.replaceChildren(done);
      }
    } catch (err) {
      const e2 = err as PublicApiError;
      if (e2.field && errors.has(e2.field)) {
        errors.get(e2.field)!.textContent = e2.message;
        setInvalid(e2.field, true);
      } else {
        formError!.textContent = e2.status === 403 ? 'This form cannot be sent from this website.' : e2.message;
      }
      if (submit) submit.disabled = false;
    }
  });
}
