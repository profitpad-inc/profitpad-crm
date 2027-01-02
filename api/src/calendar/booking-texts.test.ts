import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { FormField } from '../forms.js';

const { numberToText, textReminderProblem } = await import('./booking-texts.js');
const { withConsent } = await import('../sms/consent.js');

const settings = { business_name: 'Acme', terms_url: null, privacy_url: null };
const email: FormField = { name: 'contact_email', label: 'Email', type: 'text', required: true, format: 'email', property: { object: 'contacts', name: 'email' } };
const phone: FormField = { name: 'contact_phone', label: 'Phone', type: 'text', required: true, format: 'phone', property: { object: 'contacts', name: 'phone' } };
const form = (fields: FormField[], require: 'sms'[] = []) =>
  ({ name: 'Intro', definition: { fields: withConsent(fields, settings, require), submit_label: 'Send', success_message: 'Thanks' } });

test('text reminders need a required phone number and required consent on one form', () => {
  assert.match(textReminderProblem([])!, /ask for the contact's phone number/);
  assert.match(textReminderProblem([form([email])])!, /ask for the contact's phone number/);
  assert.match(textReminderProblem([form([email, { ...phone, property: undefined }], ['sms'])])!, /ask for the contact's phone number/);
  assert.match(textReminderProblem([form([email, { ...phone, required: false }], ['sms'])])!, /to be required/);
  assert.match(textReminderProblem([form([email, { ...phone, conditions: [{ field: 'x', operator: 'is_checked' }] }], ['sms'])])!, /always shown/);
  assert.match(textReminderProblem([form([email, phone])])!, /Require agreeing to texts.*"Intro"/);
  assert.equal(textReminderProblem([form([email]), form([phone], ['sms'])]), null);
});

test('the number counts only when the visitor agreed on that form', () => {
  const f = form([email, phone]);
  assert.equal(numberToText([{ form: f, values: { contact_phone: '+16135550199' } }]), null);
  assert.equal(numberToText([{ form: f, values: { contact_phone: '+16135550199', sms_consent: true } }]), '+16135550199');
  assert.equal(numberToText([{ form: f, values: { sms_consent: true } }]), null);
});

test('a visitor may pick WhatsApp for the reminders, with their number', async () => {
  const { whatsappChoice } = await import('./booking-texts.js');
  const { whatsappRemindersField } = await import('../sms/consent.js');
  const f = form([email, phone]);
  const offered = { ...f, definition: { ...f.definition, fields: [...f.definition.fields, whatsappRemindersField(settings)] } };
  const values = { contact_phone: '+442079460958', whatsapp_reminders: true };
  assert.deepEqual(whatsappChoice([{ form: offered, values }]), { number: '+442079460958', words: whatsappRemindersField(settings).label });
  assert.equal(whatsappChoice([{ form: offered, values: { ...values, whatsapp_reminders: false } }]), null);
  assert.equal(whatsappChoice([{ form: f, values }]), null, 'not offered there');
});
