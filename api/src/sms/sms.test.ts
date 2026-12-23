import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactNumbers, inboundMedia, mediaOf, movesOn, optOutWord, statusFor } from './send.js';
import { northAmerican } from './settings.js';
import { inboundSetup, inboundState, isTwilioMedia, reasonFor, signatureFor, signatureOk, usRegistration, usRegistrationOf } from './twilio.js';

test('the signature matches the example in Twilio\'s own library tests', () => {
  const params = { CallSid: 'CA1234567890ABCDE', Digits: '1234', From: '+12349013030', To: '+18005551212', Caller: '+12349013030' };
  const url = 'https://mycompany.com/myapp.php?foo=1&bar=2';
  assert.equal(signatureFor('12345', url, params), '0/KCTR6DLpKmkAf8muzZqo1nDgQ=');
  assert.equal(signatureOk('12345', url, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), true);
  assert.equal(signatureOk('12345', url, { ...params, Digits: '1235' }, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), false);
  assert.equal(signatureOk('12345', url, params, undefined), false);
  assert.equal(signatureOk(null, url, params, '0/KCTR6DLpKmkAf8muzZqo1nDgQ='), false);
});

test('only US and Canadian numbers can be texted', () => {
  assert.deepEqual(northAmerican('(416) 555-0123'.replace('555-0123', '967-1111')), { ok: true, e164: '+14169671111' });
  assert.equal(northAmerican('+1 212 736 5000').ok, true);
  assert.equal(northAmerican('+44 20 7946 0958').ok, false);
  assert.equal(northAmerican('+1 876 922 0000').ok, false, 'Jamaica shares +1');
});

test('a contact\'s numbers lose extensions and repeats, and say why one cannot be texted', () => {
  const n = contactNumbers([{ value: '+14169671111ext9', label: 'work' }, { value: '+14169671111' }, { value: '+442079460958' }]);
  assert.deepEqual(n.map((x) => [x.value, x.ok]), [['+14169671111', true], ['+442079460958', false]]);
  assert.match(n[1]!.reason!, /US and Canadian/);
});

test('statuses never move back', () => {
  assert.equal(statusFor('undelivered'), 'failed');
  assert.equal(statusFor('nonsense'), null);
  assert.equal(movesOn('queued', 'sent', true), true);
  assert.equal(movesOn('delivered', 'sent', true), false);
  assert.equal(movesOn('failed', 'delivered', true), false);
  assert.equal(movesOn('failed', 'delivered', false), true, 'Twilio had not answered, but it went');
});

test('STOP and START words, and Twilio\'s own marking', () => {
  assert.equal(optOutWord({ Body: ' stop ' }), 'stop');
  assert.equal(optOutWord({ Body: 'Please stop by at 5' }), null);
  assert.equal(optOutWord({ Body: 'Yes' }), null);
  assert.equal(optOutWord({ Body: 'Start' }), 'start');
  assert.equal(optOutWord({ Body: 'arret', OptOutType: 'STOP' }), 'stop');
});

test('pictures are kept, and only ever fetched from Twilio', () => {
  const m = inboundMedia({ NumMedia: '2', MediaUrl0: 'https://api.twilio.com/a', MediaContentType0: 'image/jpeg', MediaUrl1: '' });
  assert.deepEqual(m, [{ url: 'https://api.twilio.com/a', content_type: 'image/jpeg' }]);
  assert.deepEqual(mediaOf(JSON.stringify(m)), m);
  assert.deepEqual(mediaOf('{'), []);
  assert.equal(isTwilioMedia('https://api.twilio.com/2010-04-01/x'), true);
  assert.equal(isTwilioMedia('https://api.twilio.com.evil.com/x'), false);
  assert.equal(isTwilioMedia('http://169.254.169.254/'), false);
});

test('errors read plainly', () => {
  assert.match(reasonFor('30034'), /A2P 10DLC/);
  assert.equal(reasonFor(12345, 'Something odd'), 'Something odd (Twilio error 12345)');
});

const CRM = 'https://crm.example.com/v1/twilio/inbound';
test('the setup steps know where incoming texts go', () => {
  const here = { url: CRM };
  assert.equal(inboundState({ number: here, service: null }, true, CRM), 'ok');
  assert.equal(inboundState({ number: { url: 'https://demo.twilio.com/welcome/sms/reply' }, service: null }, true, CRM), 'missing');
  assert.equal(inboundState({ number: null, service: null }, true, CRM), 'number_missing');
  assert.equal(inboundState({ number: here, service: { url: null, uses_number: false } }, true, CRM), 'service', 'the service overrides the number');
  assert.equal(inboundState({ number: here, service: { url: 'https://other.example.com', uses_number: true } }, true, CRM), 'ok');
  assert.equal(inboundState({ number: { url: null }, service: { url: CRM, uses_number: false } }, true, CRM), 'ok');
  assert.equal(inboundState({ number: null, service: { url: null, uses_number: true } }, false, CRM), 'unknown');
});

test('a US registration counts only once Twilio verified it', () => {
  assert.equal(usRegistrationOf([]), 'none');
  assert.equal(usRegistrationOf(undefined), 'none');
  assert.equal(usRegistrationOf([{ campaign_status: 'IN_PROGRESS' }]), 'in_review');
  assert.equal(usRegistrationOf([{ campaign_status: 'FAILED' }]), 'failed');
  assert.equal(usRegistrationOf([{ campaign_status: 'FAILED' }, { campaign_status: 'VERIFIED' }]), 'verified');
});

test('the setup steps ask Twilio for the number, the service and its registration', async (t) => {
  const asked: string[] = [];
  t.mock.method(globalThis, 'fetch', async (url: string) => {
    asked.push(url);
    const body = url.includes('IncomingPhoneNumbers') ? { incoming_phone_numbers: [{ phone_number: '+14169671111', sms_url: CRM }] }
      : url.endsWith('/Usa2p') ? { compliance: [{ campaign_status: 'VERIFIED' }] }
      : { inbound_request_url: null, use_inbound_webhook_on_number: true };
    return new Response(JSON.stringify(body), { status: 200 });
  });
  const a = { accountSid: `AC${'0'.repeat(32)}`, authToken: '0'.repeat(32) };
  const sid = `MG${'0'.repeat(32)}`;
  assert.deepEqual(await inboundSetup(a, '+14169671111', sid), { number: { url: CRM }, service: { url: null, uses_number: true } });
  assert.equal(await usRegistration(a, sid), 'verified');
  assert.deepEqual(asked, [
    `https://api.twilio.com/2010-04-01/Accounts/${a.accountSid}/IncomingPhoneNumbers.json?PhoneNumber=%2B14169671111`,
    `https://messaging.twilio.com/v1/Services/${sid}`,
    `https://messaging.twilio.com/v1/Services/${sid}/Compliance/Usa2p`
  ]);
});
