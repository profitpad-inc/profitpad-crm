import type pg from 'pg';
import { pool } from '../db.js';
import type { FormField } from '../forms.js';

// The consent boxes on forms: texts, and the terms and privacy policy. Every form that asks visitors for a
// phone number gets them, the first right after the number: never ticked
// beforehand, optional unless the form requires them (require_consent), with the disclosures US carriers ask for (who texts, how often,
// rates, HELP and STOP, links to the terms and the privacy policy). They are not
// part of the saved definition: forms.ts readDefinition adds them when a form is
// shown or sent. Ticking the text box marks the contact (migration 0212), and the
// submission keeps the exact words. The business name and links are set in
// Settings > Text messages (ui.settings key "sms_consent").

export const SMS_CONSENT = 'sms_consent';
export const TERMS_CONSENT = 'terms_consent';
export type ConsentKind = 'sms' | 'terms';
export const CONSENT_KINDS: ConsentKind[] = ['sms', 'terms'];

export interface SmsConsentSettings { business_name: string | null; terms_url: string | null; privacy_url: string | null }

const NAME_MAX = 100;

function webAddress(v: unknown, what: string): string | null {
  if (v === undefined || v === null || v === '') return null;
  let url: URL | null = null;
  try { url = typeof v === 'string' ? new URL(v.trim()) : null; } catch { /* said below */ }
  if (!url || (url.protocol !== 'https:' && url.protocol !== 'http:')) throw new Error(`${what} must be a full web address, like https://example.com/terms`);
  if (url.href.length > 500) throw new Error(`${what} is too long`);
  return url.href;
}

export function readSmsConsentSettings(raw: unknown): SmsConsentSettings {
  const b = (raw ?? {}) as Record<string, unknown>;
  if (b.business_name !== undefined && b.business_name !== null && typeof b.business_name !== 'string') throw new Error('The business name must be text');
  const name = (b.business_name as string | null | undefined)?.replace(/\s+/g, ' ').trim() || null;
  if (name && name.length > NAME_MAX) throw new Error(`The business name can be ${NAME_MAX} characters at most`);
  return { business_name: name, terms_url: webAddress(b.terms_url, 'The terms link'), privacy_url: webAddress(b.privacy_url, 'The privacy policy link') };
}

export async function loadSmsConsentSettings(): Promise<SmsConsentSettings> {
  const { rows } = await pool.query("select value from ui.settings where key = 'sms_consent'");
  const v = (rows[0]?.value ?? {}) as Partial<SmsConsentSettings>;
  return { business_name: v.business_name ?? null, terms_url: v.terms_url ?? null, privacy_url: v.privacy_url ?? null };
}

const linksFor = (s: SmsConsentSettings) => [
  ...(s.terms_url ? [{ label: 'Terms of Service', url: s.terms_url }] : []),
  ...(s.privacy_url ? [{ label: 'Privacy Policy', url: s.privacy_url }] : [])
];

export function smsConsentField(s: SmsConsentSettings, required = false): FormField {
  const links = linksFor(s);
  return {
    name: SMS_CONSENT,
    label: `I agree to receive text messages from ${s.business_name ?? 'this business'} about my request at the phone number I gave. `
      + (required ? '' : 'This is optional and not a condition of any purchase. ')
      + 'Message frequency varies. Message and data rates may apply. Reply HELP for help or STOP to opt out.'
      + (links.length ? ` See our ${links.map((l) => l.label).join(' and ')}.` : ''),
    type: 'checkbox',
    required,
    consent: 'sms',
    ...(links.length ? { links } : {})
  };
}

// Agreeing to the terms is its own box (carriers do not take one box for
// both). Null until a link is set: there would be nothing to agree to.
export function termsConsentField(s: SmsConsentSettings, required = false): FormField | null {
  const links = linksFor(s);
  if (!links.length) return null;
  return { name: TERMS_CONSENT, label: `I have read and agree to the ${links.map((l) => l.label).join(' and ')}.`, type: 'checkbox', required, consent: 'terms', links };
}

// The phone questions a visitor sees.
const phoneFields = (fields: FormField[]) => fields.filter((f) => f.format === 'phone' && !f.hidden && !f.from_url);

// Adds the text message box after the last phone question and the terms box at
// the end. With one phone question that shows only under conditions, the text
// message box shows under the same ones. require: the boxes this form cannot
// be sent without (the definition's require_consent).
export function withConsent(fields: FormField[], s: SmsConsentSettings, require: ConsentKind[] = []): FormField[] {
  const phones = phoneFields(fields);
  if (!phones.length) return fields;
  const out = [...fields];
  if (!fields.some((f) => f.name === SMS_CONSENT)) {
    out.splice(out.indexOf(phones[phones.length - 1]) + 1, 0,
      { ...smsConsentField(s, require.includes('sms')), ...(phones.length === 1 && phones[0].conditions ? { conditions: phones[0].conditions } : {}) });
  }
  const terms = termsConsentField(s, require.includes('terms'));
  if (terms && !fields.some((f) => f.name === TERMS_CONSENT)) out.push(terms);
  return out;
}

export const asksForPhone = (fields: FormField[]) => phoneFields(fields).length > 0;

// Agreeing means nothing without a number to text.
export const agreedToTexts = (fields: FormField[], values: Record<string, unknown>) =>
  fields.some((f) => f.consent === 'sms') && values[SMS_CONSENT] === true && phoneFields(fields).some((f) => values[f.name]);

// An unticked box changes nothing: it does not take back an earlier yes. A
// contact who replied STOP stays opted out, since Twilio blocks texts to them
// until they text START.
export async function recordSmsConsent(c: pg.PoolClient, contactId: string): Promise<void> {
  await c.query("update crm.pc_0010 set sms_opt_in = '{true}', sms_opt_in_at = now() where pc_0010_id = $1", [contactId]);
}
