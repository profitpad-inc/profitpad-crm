import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactNumbers, convertedType, inboundMedia, mediaOf, movesOn, optOutWord, pastText, statusFor } from './send.js';
import { asksToStop, saysHowToStop, withStopLine } from './opt-out.js';
import { textMediaType } from '../files.js';
import { byteRange } from './routes.js';
import { northAmerican } from './settings.js';
import { inboundSetup, inboundState, messageStatus, isTwilioMedia, reasonFor, sendMessage, signatureFor, signatureOk, usRegistration, usRegistrationOf } from './twilio.js';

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

test('replies that ask for no more texts in their own words', () => {
  for (const t of ['Please stop texting me', 'stop.', 'Wrong person. Stop!', 'Stop sending me these', 'stop all messages', 'Don\u2019t text me again', 'do not contact this number',
    'I no longer wish to receive these texts', 'I don\'t want any more messages', 'No more texts please', 'take me off your list', 'Remove me', 'please remove my number from your system',
    'unsubscribe me please', 'I want to opt out', 'Leave me alone']) assert.equal(asksToStop(t), true, t);
  for (const t of ['Please stop by at 5', 'Can you stop at the store?', 'Is there a bus stop nearby', 'I don\'t want the blue one', 'Don\'t forget to text me the address', 'Remove the old unit',
    'Can you take me off hold', 'No more snow!', 'I got your message', 'Text me when you are here', '']) assert.equal(asksToStop(t), false, t);
});

test('how to opt out is added once, on a line of its own', () => {
  assert.equal(withStopLine('Hi Ana'), 'Hi Ana\nReply STOP to opt out.');
  assert.equal(withStopLine(''), 'Reply STOP to opt out.', 'a picture without words');
  assert.equal(saysHowToStop(withStopLine('Hi')), true, 'one sent again does not get it twice');
  assert.equal(saysHowToStop('Text "STOP" to end'), true);
  assert.equal(saysHowToStop('Please stop by at 5'), false);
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

test('attachments are told by their bytes, and sent pictures are kept by file', () => {
  assert.equal(textMediaType(Buffer.from([0xff, 0xd8, 0xff, 0xe0])), 'image/jpeg');
  assert.equal(textMediaType(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0])), 'image/png');
  assert.equal(textMediaType(Buffer.from('GIF89a..')), 'image/gif');
  assert.equal(textMediaType(Buffer.from('ID3....')), 'audio/mpeg');
  assert.equal(textMediaType(Buffer.from([0xff, 0xf3, 0x44, 0xc4])), 'audio/mpeg');
  assert.equal(textMediaType(Buffer.from([0xff, 0xf1, 0x50, 0x80])), null, 'AAC is not MP3');
  assert.equal(textMediaType(Buffer.from('<svg onload=alert(1)>')), null);
  assert.equal(textMediaType(Buffer.alloc(0)), null);
  const sent = [{ file_id: '00000000f1', content_type: 'image/jpeg' }];
  assert.deepEqual(mediaOf(JSON.stringify(sent)), sent);
});

test('each picture goes to Twilio as its own MediaUrl, words or not', async (t) => {
  const forms: URLSearchParams[] = [];
  t.mock.method(globalThis, 'fetch', async (_url: string, init: RequestInit) => {
    forms.push(new URLSearchParams(String(init.body)));
    return new Response(JSON.stringify({ sid: 'SM1', status: 'queued' }), { status: 201 });
  });
  const a = { accountSid: `AC${'0'.repeat(32)}`, authToken: '0'.repeat(32) };
  const m = { to: '+14169671111', from: '+12367074003', serviceSid: null, statusCallback: null };
  await sendMessage(a, { ...m, body: '', mediaUrls: ['https://crm.example.com/a?x=1&y=2', 'https://crm.example.com/b'] });
  await sendMessage(a, { ...m, body: 'Hi' });
  assert.deepEqual(forms[0]!.getAll('MediaUrl'), ['https://crm.example.com/a?x=1&y=2', 'https://crm.example.com/b']);
  assert.equal(forms[0]!.has('Body'), false);
  assert.equal(forms[1]!.has('MediaUrl'), false);
  assert.equal(forms[1]!.get('Body'), 'Hi');
});

test('one range of an attachment, for players that ask in parts', () => {
  assert.deepEqual(byteRange('bytes=0-1', 100), { start: 0, end: 1 });
  assert.deepEqual(byteRange('bytes=10-', 100), { start: 10, end: 99 });
  assert.deepEqual(byteRange('bytes=-20', 100), { start: 80, end: 99 });
  assert.deepEqual(byteRange('bytes=50-500', 100), { start: 50, end: 99 });
  assert.equal(byteRange('bytes=100-', 100), 'bad');
  assert.equal(byteRange('bytes=0-1,5-6', 100), null);
  assert.equal(byteRange(undefined, 100), null);
});

test('a text\'s status can be asked for, and one Twilio does not have is no error', async (t) => {
  let status = 200;
  t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify(status === 200
    ? { status: 'undelivered', error_code: 30003, error_message: null, date_updated: 'Wed, 23 Dec 2026 04:37:14 +0000' } : { code: 20404, message: 'not found' }), { status }));
  const a = { accountSid: `AC${'0'.repeat(32)}`, authToken: '0'.repeat(32) };
  assert.deepEqual(await messageStatus(a, 'SM1'), { status: 'undelivered', errorCode: '30003', errorMessage: '', at: new Date('2026-12-23T04:37:14Z') });
  status = 404;
  assert.equal(await messageStatus(a, 'SM1'), null);
  status = 500;
  await assert.rejects(messageStatus(a, 'SM1'));
});

test('kinds browsers do not show or play are converted', () => {
  assert.equal(convertedType('audio/amr'), 'audio/mpeg');
  assert.equal(convertedType('audio/AMR-WB'), 'audio/mpeg');
  assert.equal(convertedType('audio/3gpp'), 'audio/mpeg');
  assert.equal(convertedType('image/heic'), 'image/jpeg');
  assert.equal(convertedType('video/3gpp'), 'video/mp4');
  assert.equal(convertedType('video/quicktime'), 'video/mp4');
  for (const t of ['audio/mpeg', 'audio/mp4', 'image/gif', 'video/mp4', 'text/vcard']) assert.equal(convertedType(t), null, t);
});

test('a past text needs an end, a time that has passed and something said', () => {
  const now = new Date('2026-12-23T12:00:00Z');
  const ok = { contact_id: 'a', direction: 'outbound', body: ' Hi ', sent_at: '2026-12-22T12:00:00Z' };
  assert.equal(pastText(ok, now).status, 'delivered');
  assert.equal(pastText(ok, now).body, 'Hi');
  assert.equal(pastText({ ...ok, direction: 'inbound' }, now).status, 'received');
  assert.throws(() => pastText({ ...ok, status: 'queued' }, now), /status/);
  assert.throws(() => pastText({ ...ok, direction: 'inbound', status: 'delivered' }, now), /status/);
  assert.throws(() => pastText({ ...ok, sent_at: '2026-12-24T12:00:00Z' }, now), /past/);
  assert.throws(() => pastText({ ...ok, body: ' ' }, now), /body/);
});
