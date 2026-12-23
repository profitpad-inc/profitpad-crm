import { test } from 'node:test';
import assert from 'node:assert/strict';
import { contactNumbers, inboundMedia, mediaOf, movesOn, optOutWord, statusFor } from './send.js';
import { northAmerican } from './settings.js';
import { isTwilioMedia, reasonFor, signatureFor, signatureOk } from './twilio.js';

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
