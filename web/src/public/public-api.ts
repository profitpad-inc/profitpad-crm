import type { Condition, FieldType } from './conditions';

// Fetch helper for the public pages (/p/quote/, /p/invoice/, /p/form/, embed.js). Never
// sends cookies or an API key: these pages are opened by customers.

export interface SigningField {
  key: string;
  label: string;
  type: 'text' | 'email' | 'date';
  required: boolean;
}

export interface PublicQuote {
  name: string | null;
  status: 'sent' | 'pending_countersign' | 'accepted' | 'rejected' | 'expired';
  expiration_date: string | null;
  amount: number | null;
  currency: string | null;
  responded_at: string | null;
  responder_name: string | null;
  decline_reason: string | null;
  company: string | null;
  contact: { name: string | null; email: string | null } | null;
  lines: { name: string | null; sku: string | null; quantity: number | null; unit_price: number | null; discount: number | null; amount: number | null }[];
  // the quote drawn by its document template, a whole HTML page (api/src/templates.ts); null: it could not be drawn
  document_html: string | null;
  signing_fields: SigningField[];
  signed_fields: Record<string, string> | null;
  customer_signature: string | null;
  customer_signed_at: string | null;
  requires_countersign: boolean;
  countersigner_name: string | null;
  countersigner_signature: string | null;
  countersigned_at: string | null;
  payment: PublicPayment | null;
}

// Paying a quote or invoice online (Stripe Checkout) or by Interac e-Transfer.
export interface PublicPayment {
  kind: 'deposit' | 'full';
  amount_due: number;
  currency: string;
  status: 'unpaid' | 'pending' | 'paid' | 'review';
  pending_method: string | null;
  paid_at: string | null;
  can_pay: boolean;
  online: boolean;
  etransfer: { email: string; instructions: string; reference: string } | null;
}

export interface PublicInvoice {
  name: string | null;
  invoice_number: string | null;
  status: 'open' | 'paid';
  due_date: string | null;
  amount: number | null;
  currency: string | null;
  company: string | null;
  contact: { name: string | null; email: string | null } | null;
  lines: PublicQuote['lines'];
  payment: PublicPayment | null;
}

export interface FormField {
  name: string;
  label: string;
  type: FieldType;
  required: boolean;
  options?: { value: string; label: string }[];
  placeholder?: string;
  help?: string;
  // said under the question: what giving the answer means (api/src/sms/consent.ts)
  notice?: string;
  format?: 'email' | 'phone' | 'url' | 'regex';
  pattern?: string;
  pattern_message?: string;
  // never shown: the value comes from the page URL's query parameter of the same key
  from_url?: boolean;
  conditions?: Condition[];
  // an email or phone property: the visitor may label it (work, cell, their
  // own words), sent as the answer "<name>__label"
  can_label?: boolean;
  // a survey's score question (type rating): its scale and look
  scale?: { min: number; max: number };
  style?: 'numbers' | 'stars' | 'faces';
  low_label?: string;
  high_label?: string;
  // a consent box (api/src/sms/consent.ts), with the links its words name
  consent?: 'sms' | 'terms';
  links?: { label: string; url: string }[];
}

export interface AddressSuggestion { place_id: string; main: string; secondary: string; label: string }
export interface PickedAddress {
  street_1: string; street_2: string; city: string; province_code: string; province_name: string;
  postal_code: string; county?: string; country_code: string; country_name: string; formatted: string;
}

export interface PublicForm {
  name: string | null;
  description: string | null;
  // custom markup from the form's HTML property, already cleaned by the API
  html?: string | null;
  definition: { fields: FormField[]; submit_label: string; success_message: string; survey?: { type: 'csat' | 'nps'; resurvey_days: number } };
  theme: Record<string, string>;
  // a draft form shown inside a landing page's draft: drawn, never sent
  draft?: boolean;
  // a form with address lookup: the questions that are parts of one address
  // (by question name). The street box suggests addresses from Google Maps
  // and a picked one fills the others.
  address_fields?: Record<string, { group: number; part: 'street_1' | 'street_2' | 'city' | 'province' | 'postal_code' | 'county' | 'country' }>;
  // questions drawn as one Address block (api/src/forms.ts addressBlocksOf):
  // two or more parts of one address asked in a row, by question name
  address_blocks?: AddressBlock[];
  // a survey opened from a personal link (?t=): who it is for, the fields it
  // skips (the contact Email), and when they last answered, inside the
  // form's re-survey window
  personal?: { first_name: string | null; answered_at: string | null; skip: string[] };
}

export interface PhoneResult {
  valid: boolean;
  // e.g. +1 888-234-5678 ext9
  display: string | null;
  // e.g. CA, for the country picker
  region?: string | null;
  reason: string | null;
}

// A signing request as one signer sees it (api/src/signing.ts publicView).
export interface PublicSigning {
  step: 'form' | 'review' | 'waiting' | 'sign' | 'signed' | 'completed' | 'declined' | 'voided' | 'expired';
  name: string | null;
  signer: { name: string | null; email: string | null; role: string | null };
  waiting_for: string[];
  review_note: string | null;
  form: PublicForm['definition'] | null;
  initial_values: Record<string, unknown>;
  locked_fields: string[];
  document_html: string | null;
  document_sha256: string | null;
  signing_fields: SigningField[];
  consent_text: string | null;
  has_pdf: boolean;
}

export class PublicApiError extends Error {
  // form: which form of a booking page the field belongs to ('before' or 'after')
  constructor(public status: number, message: string, public field?: string, public form?: string) {
    super(message);
  }
}

export interface PublicBookingPage {
  name: string | null;
  description: string | null;
  host_name: string | null;
  // the default length, and every length the visitor can pick (minutes)
  duration_minutes: number;
  durations: number[];
  timezone: string;
  location_type: 'google_meet' | 'teams' | 'zoom' | 'phone' | 'in_person' | 'custom' | null;
  max_days_ahead: number;
  // how many guests the visitor may add to the invite (0: none)
  max_guests?: number;
  form_before: Omit<PublicForm, 'theme' | 'description'> | null;
  form_after: Omit<PublicForm, 'theme' | 'description'> | null;
  theme: Record<string, string>;
}

export interface BookingResult {
  start: string;
  end: string;
  meeting_url: string | null;
  location_type: PublicBookingPage['location_type'];
  location_details: string | null;
  confirmation_message: string | null;
  // the visitor's cancel / reschedule link (null when the API has no UI address)
  manage_url: string | null;
}

export interface ManagedMeeting {
  start: string;
  end: string;
  status: string | null;
  attendee_name: string | null;
  meeting_url: string | null;
  can_change: boolean;
  can_reschedule: boolean;
}

export function publicApi(base: string) {
  const root = base.replace(/\/$/, '');
  async function call<T>(method: 'GET' | 'POST' | 'PATCH', path: string, body?: unknown): Promise<T> {
    let res: Response;
    try {
      res = await fetch(`${root}/v1/public${path}`, {
        method,
        credentials: 'omit',
        headers: body === undefined ? undefined : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body)
      });
    } catch {
      throw new PublicApiError(0, 'Could not reach the server. Check your connection and try again.');
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new PublicApiError(res.status, data.message ?? `Request failed (${res.status})`, data.details?.field, data.details?.form);
    return data as T;
  }
  return {
    quote: (key: string) => call<{ quote: PublicQuote; theme: Record<string, string> }>('GET', `/quotes/${encodeURIComponent(key)}?fonts=link`),
    quotePdfUrl: (key: string) => `${root}/v1/public/quotes/${encodeURIComponent(key)}/pdf`,
    respond: (key: string, action: 'accept' | 'decline', body: { name: string; email: string; reason?: string; fields?: Record<string, string>; signature_png?: string }) =>
      call<{ quote: PublicQuote }>('POST', `/quotes/${encodeURIComponent(key)}/${action}`, body),
    invoice: (key: string) => call<{ invoice: PublicInvoice; theme: Record<string, string> }>('GET', `/invoices/${encodeURIComponent(key)}`),
    pay: (object: 'quotes' | 'invoices', key: string) => call<{ url: string }>('POST', `/${object}/${encodeURIComponent(key)}/pay`, {}),
    // asks Stripe about our open checkouts, in case the webhook is late or missing
    checkPayment: (object: 'quotes' | 'invoices', key: string) =>
      call<{ payment: PublicPayment | null }>('POST', `/${object}/${encodeURIComponent(key)}/check-payment`, {}),
    etransferSent: (object: 'quotes' | 'invoices', key: string, body: { name: string; email: string }) =>
      call<{ payment: PublicPayment | null }>('POST', `/${object}/${encodeURIComponent(key)}/etransfer-sent`, body),
    // token: a survey's personal link token (?t=)
    form: (key: string, token?: string | null) =>
      call<PublicForm>('GET', `/forms/${encodeURIComponent(key)}${token ? `?t=${encodeURIComponent(token)}` : ''}`),
    // phone answers are checked by the API (Google's libphonenumber)
    phone: (key: string, number: string) =>
      call<PhoneResult>('POST', `/forms/${encodeURIComponent(key)}/phone`, { number }),
    // a form with address lookup: suggestions for the street box, then the picked address
    addressSuggest: (key: string, query: string, session: string) =>
      call<{ suggestions: AddressSuggestion[] }>('POST', `/forms/${encodeURIComponent(key)}/address/autocomplete`, { query, session }),
    addressDetails: (key: string, placeId: string, session: string) =>
      call<{ address: PickedAddress }>('POST', `/forms/${encodeURIComponent(key)}/address/details`, { place_id: placeId, session }),
    submit: (key: string, body: { values: Record<string, unknown>; page_url: string; visitor_id?: string; token?: string; one_click?: boolean; _hp: string; _elapsed: number }) =>
      // next: a form with territory routing names the booking page to show after it
      call<{ ok: true; message: string; edit_token?: string; already_answered?: string; next?: { booking_key: string } }>('POST', `/forms/${encodeURIComponent(key)}/submissions`, body),
    // the rest of a survey answer after its one-click score
    finishSurvey: (key: string, edit: string, values: Record<string, unknown>) =>
      call<{ ok: true; message: string }>('PATCH', `/forms/${encodeURIComponent(key)}/submissions/${encodeURIComponent(edit)}`, { values }),
    signing: (key: string) => call<{ signing: PublicSigning; theme: Record<string, string> }>('GET', `/sign/${encodeURIComponent(key)}?fonts=link`),
    signingAnswers: (key: string, values: Record<string, unknown>) =>
      call<{ signing: PublicSigning }>('POST', `/sign/${encodeURIComponent(key)}/answers`, { values }),
    signingSign: (key: string, body: { name: string; signature_png: string; fields: Record<string, string>; consent: boolean; document_sha256: string }) =>
      call<{ signing: PublicSigning }>('POST', `/sign/${encodeURIComponent(key)}/sign`, body),
    signingDecline: (key: string, reason: string) => call<{ signing: PublicSigning }>('POST', `/sign/${encodeURIComponent(key)}/decline`, { reason }),
    signingPhone: (key: string, number: string) => call<PhoneResult>('POST', `/sign/${encodeURIComponent(key)}/phone`, { number }),
    signingPdfUrl: (key: string) => `${root}/v1/public/sign/${encodeURIComponent(key)}/pdf`,
    booking: (key: string) => call<PublicBookingPage>('GET', `/booking/${encodeURIComponent(key)}`),
    // without a duration: the page's own
    bookingSlots: (key: string, from: Date, to: Date, duration?: number) =>
      call<{ slots: string[]; duration_minutes: number }>('GET',
        `/booking/${encodeURIComponent(key)}/slots?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}${duration ? `&duration=${duration}` : ''}`),
    bookingBefore: (key: string, values: Record<string, unknown>) => call<{ ok: true }>('POST', `/booking/${encodeURIComponent(key)}/before`, { values }),
    bookingPhone: (key: string, number: string) => call<PhoneResult>('POST', `/booking/${encodeURIComponent(key)}/phone`, { number }),
    book: (key: string, body: {
      start: string; duration: number; before?: { values: Record<string, unknown> }; after?: { values: Record<string, unknown> }; guests?: string[]; timezone?: string; page_url: string; visitor_id?: string; _hp: string; _elapsed: number;
    }) => call<BookingResult>('POST', `/booking/${encodeURIComponent(key)}/book`, body),
    // the visitor's manage link: /p/book/#manage/<key>
    manage: (mkey: string) =>
      call<{ meeting: ManagedMeeting; page: Omit<PublicBookingPage, 'theme'> & { location_details: string | null }; theme: Record<string, string> }>(
        'GET', `/booking/manage/${encodeURIComponent(mkey)}`),
    manageSlots: (mkey: string, from: Date, to: Date, duration: number) =>
      call<{ slots: string[]; duration_minutes: number }>('GET',
        `/booking/manage/${encodeURIComponent(mkey)}/slots?from=${encodeURIComponent(from.toISOString())}&to=${encodeURIComponent(to.toISOString())}&duration=${duration}`),
    cancelMeeting: (mkey: string, reason: string) => call<{ status: string }>('POST', `/booking/manage/${encodeURIComponent(mkey)}/cancel`, { reason }),
    rescheduleMeeting: (mkey: string, start: string, duration: number) =>
      call<BookingResult>('POST', `/booking/manage/${encodeURIComponent(mkey)}/reschedule`, { start, duration })
  };
}

// The key sits in the URL fragment (/p/quote/#key) so it never reaches a server log.
// Accepts #key, #key?param=value, or #/key.
export function keyFromHash(): string {
  const hash = window.location.hash.replace(/^#\/?/, '').trim();
  const rawKey = hash.split('?')[0];
  return decodeURIComponent(rawKey).trim();
}

// Parses a query string (?a=b&c=d or a=b&c=d) while preserving literal '+'
// characters (such as in email addresses or phone numbers) and decoding '%20'
// into spaces.
export function parseQueryParams(query: string): URLSearchParams {
  const clean = query.replace(/^[?#]/, '').replace(/\+/g, '%2B');
  return new URLSearchParams(clean);
}

// Reads query parameters from window.location.search and from any query
// string placed after the hash fragment (e.g. #key?foo=bar).
export function queryParamsFromLocation(): URLSearchParams {
  const searchParams = parseQueryParams(window.location.search);
  const hash = window.location.hash.replace(/^#/, '');
  const qIndex = hash.indexOf('?');
  if (qIndex === -1) return searchParams;
  const hashParams = parseQueryParams(hash.slice(qIndex + 1));
  const combined = new URLSearchParams();
  for (const [k, v] of searchParams) combined.append(k, v);
  for (const [k, v] of hashParams) {
    if (!combined.has(k)) combined.append(k, v);
  }
  return combined;
}

// The page the visitor is on, for a submission's page_url: the address with the
// query parameters gathered (including any after the hash) and the hash's own
// part kept (#chris on /p/book/#chris?utm_source=x), so the link opens the same
// booking page or form.
export function pageUrlWith(query: URLSearchParams): string {
  const base = window.location.href.split('#')[0].split('?')[0];
  const hash = window.location.hash.replace(/^#/, '').split('?')[0];
  const q = query.toString();
  return `${base}${q ? `?${q}` : ''}${hash ? `#${hash}` : ''}`;
}

// Small DOM helper: el('div', {class: 'x'}, 'text', child). Text is always set
// as text, never as HTML.
export function el<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  attrs: Record<string, string | boolean | undefined> = {},
  ...children: (Node | string | null | undefined | false)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v === undefined || v === false) continue;
    node.setAttribute(k, v === true ? '' : v);
  }
  for (const c of children) if (c !== null && c !== undefined && c !== false) node.append(c);
  return node;
}

export interface AddressBlock { label: string; fields: string[] }
