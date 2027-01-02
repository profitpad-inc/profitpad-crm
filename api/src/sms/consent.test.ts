import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FormDefinition, FormField } from '../forms.js';

const { withConsent, readSmsConsentSettings, agreedToTexts } = await import('./consent.js');
const { checkFormHtml, cleanAnswers, publicDefinition, summarize } = await import('../forms.js');

const settings = { business_name: 'Acme Inc.', terms_url: 'https://acme.test/terms', privacy_url: 'https://acme.test/privacy' };
const email: FormField = { name: 'contact_email', label: 'Email', type: 'text', required: true, format: 'email', property: { object: 'contacts', name: 'email' } };
const phone: FormField = { name: 'contact_phone', label: 'Phone', type: 'text', required: false, format: 'phone', property: { object: 'contacts', name: 'phone' } };
const message: FormField = { name: 'message', label: 'Message', type: 'textarea', required: false };
const def = (fields: FormField[], require: 'sms'[] = []): FormDefinition => ({ fields: withConsent(fields, settings, require), submit_label: 'Send', success_message: 'Thanks' });

test('a form with a phone number gets the consent box right after it, optional, with every disclosure', () => {
  const d = def([email, phone, message]);
  assert.deepEqual(d.fields.map((f) => f.name), ['contact_email', 'contact_phone', 'sms_consent', 'message', 'terms_consent']);
  const box = publicDefinition(d).fields[2];
  assert.equal(box.required, false);
  assert.equal(box.type, 'checkbox');
  for (const words of [/Acme Inc\./, /frequency varies/, /data rates may apply/, /HELP/, /STOP/, /not a condition/]) assert.match(box.label, words);
  // the links are in the terms box only
  assert.equal(box.links, undefined);
  assert.doesNotMatch(box.label, /Terms|Privacy/);
  assert.deepEqual(publicDefinition(d).fields[4].links?.map((l) => l.url), ['https://acme.test/terms', 'https://acme.test/privacy']);
});

test('no visible phone question, no box', () => {
  assert.equal(def([email, message]).fields.length, 2);
  assert.equal(def([email, { ...phone, hidden: true, value: '+16135550199' }]).fields.length, 2);
  assert.equal(def([email, { ...phone, from_url: true }]).fields.length, 2);
});

test('a phone question under conditions shares them with the box', () => {
  const conditions = [{ field: 'call_me', operator: 'is_checked' as const }];
  const d = def([email, { name: 'call_me', label: 'Call me', type: 'checkbox', required: false }, { ...phone, conditions }]);
  assert.deepEqual(d.fields.find((f) => f.consent)?.conditions, conditions);
});

test('agreeing counts only with a number, and the submission keeps the words', () => {
  const d = def([email, phone]);
  const yes = cleanAnswers(d, { contact_email: 'a@example.com', contact_phone: '+1 613 555 0199', sms_consent: true, terms_consent: true });
  assert.equal(agreedToTexts(d.fields, yes), true);
  assert.match(summarize(d, yes).find((x) => x.name === 'sms_consent')!.label, /Acme Inc\./);
  const noNumber = cleanAnswers(d, { contact_email: 'a@example.com', sms_consent: true, terms_consent: true });
  assert.equal(agreedToTexts(d.fields, noNumber), false);
  assert.equal(agreedToTexts(d.fields, cleanAnswers(d, { contact_email: 'a@example.com', contact_phone: '+1 613 555 0199', terms_consent: true })), false);
});

test('custom HTML may leave the box out or place it itself', () => {
  const d = def([email, phone]);
  const html = (more: string) => `<form><input name="contact_email"><input name="contact_phone">${more}<button>Send</button></form>`;
  assert.deepEqual(checkFormHtml(html(''), d).problems, []);
  assert.deepEqual(checkFormHtml(html('<input type="checkbox" name="sms_consent">'), d).problems, []);
});

test('the settings take a name and full web addresses only', () => {
  assert.deepEqual(readSmsConsentSettings({ business_name: '  Acme  Inc. ', terms_url: '' }), { business_name: 'Acme Inc.', terms_url: null, privacy_url: null });
  assert.throws(() => readSmsConsentSettings({ terms_url: 'javascript:alert(1)' }), /full web address/);
  assert.throws(() => readSmsConsentSettings({ privacy_url: 'acme.test/privacy' }), /full web address/);
});

test('the terms are always required, agreeing to texts only when the form says so', () => {
  const base = { contact_email: 'a@example.com', contact_phone: '+1 613 555 0199' };
  const sends = (require: 'sms'[], more: Record<string, unknown>) => {
    try { cleanAnswers(def([email, phone], require), { ...base, ...more }); return true; } catch (err) { assert.match((err as Error).message, /consent box/); return false; }
  };
  assert.equal(sends([], {}), false);
  assert.equal(sends([], { sms_consent: true }), false);
  assert.equal(sends([], { terms_consent: true }), true);
  assert.equal(sends(['sms'], {}), false);
  assert.equal(sends(['sms'], { terms_consent: true }), false);
  assert.equal(sends(['sms'], { sms_consent: true }), false);
  assert.equal(sends(['sms'], { sms_consent: true, terms_consent: true }), true);
});

test('a required text box no longer says it is optional; without links there is no terms box', () => {
  assert.doesNotMatch(def([email, phone], ['sms']).fields.find((f) => f.consent === 'sms')!.label, /optional/);
  const none = withConsent([email, phone], { business_name: null, terms_url: null, privacy_url: null });
  assert.deepEqual(none.map((f) => f.name), ['contact_email', 'contact_phone', 'sms_consent']);
});

test('WhatsApp: the phone question says what giving the number means, when the business is named', async () => {
  const { withWhatsAppNotice, agreedToWhatsApp } = await import('./consent.js');
  const field = (name: string, more = {}) => ({ name, label: name, type: 'text' as const, required: false, ...more });
  const fields = [field('email', { format: 'email' }), field('phone', { format: 'phone' })];
  const named = { business_name: 'Acme', terms_url: null, privacy_url: null };
  const shown = withWhatsAppNotice(fields, named);
  assert.match(shown[1]!.notice!, /Acme may message you on WhatsApp/);
  assert.equal(shown[0]!.notice, undefined);
  assert.equal(agreedToWhatsApp(shown, { phone: '+14165550100' }), shown[1]!.notice);
  assert.equal(agreedToWhatsApp(shown, { email: 'a@b.c' }), null, 'no number given');
  assert.equal(agreedToWhatsApp(fields, { phone: '+14165550100' }), null, 'nothing was said');
  assert.deepEqual(withWhatsAppNotice(fields, { ...named, business_name: null }), fields);
});
