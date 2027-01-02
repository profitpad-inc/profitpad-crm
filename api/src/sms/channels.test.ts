import assert from 'node:assert/strict';
import { test } from 'node:test';
import { phoneAudioKind } from '../audio-convert.js';
import { contactNumbers, startingChannel } from './channels.js';
import { eventReader, readEvent, reasonFor, signalKey } from './signal.js';
import { convertedType } from './send.js';
import { codeIn } from './signal-register.js';
import { fillTemplate, readAddress, readTemplate, templateValues, windowEnd } from './whatsapp.js';

const ANA = '11111111-1111-4111-8111-111111111111';
const NOW = new Date('2026-12-31T12:00:00Z');
const at = NOW.getTime() - 60_000;

test('SMS reaches the US and Canada, the others any country, Signal also an account', () => {
  const phone = [{ value: '+14169671111' }, { value: '+442079460958' }];
  assert.deepEqual(contactNumbers(phone).map((n) => n.ok), [true, false]);
  assert.deepEqual(contactNumbers(phone, 'whatsapp', { signal_id: ANA }).map((n) => [n.value, n.ok]), [['+14169671111', true], ['+442079460958', true]]);
  assert.deepEqual(contactNumbers(phone, 'signal', { signal_id: ` ${ANA.toUpperCase()} ` }).map((n) => n.value), ['+14169671111', '+442079460958', ANA]);
  assert.equal(contactNumbers([], 'signal', { signal_id: 'not an id' }).length, 0);
});

test('the message box starts on the preferred channel, else the one they wrote on last', () => {
  const d = (n: number) => new Date(at + n);
  const use = [{ channel: 'sms' as const, last_in: d(1), last_out: d(9) }, { channel: 'whatsapp' as const, last_in: d(5), last_out: null }, { channel: 'signal' as const, last_in: d(8), last_out: null }];
  assert.equal(startingChannel(['sms', 'whatsapp', 'signal'], 'sms', use), 'sms');
  assert.equal(startingChannel(['sms', 'whatsapp', 'signal'], null, use), 'signal');
  assert.equal(startingChannel(['sms', 'whatsapp'], 'signal', use), 'whatsapp', 'the preferred one cannot be used');
  assert.equal(startingChannel(['sms', 'whatsapp'], null, [{ channel: 'whatsapp', last_in: null, last_out: d(1) }]), 'whatsapp');
  assert.equal(startingChannel(['sms', 'whatsapp'], null, []), 'sms');
  assert.equal(startingChannel(['whatsapp'], null, []), 'whatsapp');
});

test('WhatsApp addresses, and its 24 hours', () => {
  assert.deepEqual(readAddress('whatsapp:+14169671111'), { channel: 'whatsapp', number: '+14169671111' });
  assert.deepEqual(readAddress('+14169671111'), { channel: 'sms', number: '+14169671111' });
  assert.equal(windowEnd(null), null);
  assert.equal(windowEnd(NOW)!.toISOString(), '2027-01-01T12:00:00.000Z');
});

test('only approved templates made of words can be sent, with everything filled in', () => {
  const raw = { sid: `HX${'a'.repeat(32)}`, friendly_name: 'Visit', language: 'en', variables: { 1: 'Ana', 2: 'Monday' }, types: { 'twilio/text': { body: 'Hi {{1}}, see you {{2}}. Bye {{1}}!' } }, approval_requests: { status: 'approved', category: 'UTILITY' } };
  const t = readTemplate(raw)!;
  assert.deepEqual(t.variables, [{ key: '1', example: 'Ana' }, { key: '2', example: 'Monday' }]);
  assert.equal(fillTemplate(t, templateValues(t, { 1: 'Bo', 2: ' noon\nsharp ' })), 'Hi Bo, see you noon sharp. Bye Bo!');
  assert.throws(() => templateValues(t, { 1: 'Bo' }), /\{\{2\}\}/);
  assert.equal(readTemplate({ ...raw, approval_requests: { status: 'pending' } }), null);
  assert.equal(readTemplate({ ...raw, types: { 'twilio/media': { body: 'Hi', media: ['https://x.test/a.jpg'] } } }), null);
  assert.equal(readTemplate({ ...raw, variables: { 1: 'a', 2: 'b', 3: 'in a button' } }), null);
  assert.equal(readTemplate(null), null);
});

const envelope = (more: object) => ({ envelope: { sourceNumber: '+14169671111', sourceUuid: ANA, timestamp: at, ...more }, account: '+16475550100' });

test('a Signal message is read, with and without a number', () => {
  const m = readEvent(envelope({ dataMessage: { timestamp: at, message: 'Hi', attachments: [{ id: 'x.aac', contentType: 'audio/aac', isVoiceNote: true }] } }), NOW);
  assert.deepEqual(m, { kind: 'message', direction: 'inbound', address: '+14169671111', number: '+14169671111', uuid: ANA, key: signalKey(ANA, at), at: new Date(at), body: 'Hi',
    media: [{ url: 'signal:+14169671111/x.aac', content_type: 'audio/aac' }] });
  const hidden = readEvent({ params: { result: envelope({ sourceNumber: null, dataMessage: { timestamp: at, message: 'Hi' } }) } }, NOW);
  assert.equal(hidden?.kind === 'message' && hidden.address, ANA);
});

test('one sent from the linked phone is outbound, to whom it went', () => {
  const m = readEvent(envelope({ sourceNumber: '+16475550100', sourceUuid: '22222222-2222-4222-8222-222222222222', syncMessage: { sentMessage: { destinationNumber: '+14169671111', destinationUuid: ANA, timestamp: at, message: 'From my phone' } } }), NOW);
  assert.ok(m?.kind === 'message');
  assert.deepEqual([m.direction, m.address, m.key], ['outbound', '+14169671111', signalKey(ANA, at)]);
});

test('what is not kept: groups, reactions, typing, deletions, and words meant to disappear', () => {
  for (const data of [{ groupInfo: { groupId: 'g' }, message: 'Hi' }, { reaction: { emoji: '👍' } }, { remoteDelete: { timestamp: 1 } }, { isExpirationUpdate: true, expiresInSeconds: 60 }, { message: null }, { storyContext: {}, message: 'Nice' }]) {
    assert.equal(readEvent(envelope({ dataMessage: { timestamp: at, ...data } }), NOW), null, JSON.stringify(data));
  }
  assert.equal(readEvent(envelope({ typingMessage: { action: 'STARTED' } }), NOW), null);
  assert.equal(readEvent({}, NOW), null);
  for (const data of [{ viewOnce: true }, { expiresInSeconds: 3600 }]) {
    const m = readEvent(envelope({ dataMessage: { timestamp: at, message: 'my secret', attachments: [{ id: 'a', contentType: 'image/jpeg' }], ...data } }), NOW);
    assert.ok(m?.kind === 'message' && !m.media.length);
    assert.doesNotMatch(m.body, /secret/);
  }
});

test('the code is read out of Signal\'s text, and of nothing else', () => {
  assert.equal(codeIn("SIGNAL code: 123456. Do not share this code with anyone. If anyone asks, it's a SCAM."), '123456');
  assert.equal(codeIn('Your SIGNAL verification code is: 123-456'), '123456');
  for (const t of ['Your bank code is 123456', 'Signal me at 4165551234', 'SIGNAL code: 1234567', 'SIGNAL code: 12345', '']) assert.equal(codeIn(t), null, t);
});

test('receipts name the messages they are for', () => {
  assert.deepEqual(readEvent(envelope({ receiptMessage: { when: at, isDelivery: false, isRead: true, timestamps: [5, 6] } }), NOW), { kind: 'receipt', keys: [`${ANA}:5`, `${ANA}:6`], read: true, at: new Date(at) });
});

test('events come whole out of a stream cut anywhere', () => {
  const read = eventReader();
  const all = ':keep-alive\n\nid: 1-1\nevent: receive\ndata: {"a":1}\n\nid:1-2\r\ndata:x\r\ndata: y\r\n\r\nid: 1-3\nda';
  const got = [...all].flatMap((c) => read(c));
  assert.deepEqual(got, [{ id: '1-1', data: '{"a":1}' }, { id: '1-2', data: 'x\ny' }]);
});

test('why Signal refused, in words', () => {
  assert.match(reasonFor({ message: 'Failed', data: { response: { results: [{ type: 'UNREGISTERED_FAILURE' }] } } }), /not on Signal/);
  assert.match(reasonFor({ message: 'Odd' }), /Odd/);
});

test('voice notes from WhatsApp and Signal are made into MP3', () => {
  assert.equal(convertedType('audio/ogg; codecs=opus'), 'audio/mpeg');
  assert.equal(convertedType('audio/aac'), 'audio/mpeg');
  assert.equal(phoneAudioKind(Buffer.from('OggS\0\0\0\0\0\0')), 'ogg');
  assert.equal(phoneAudioKind(Buffer.from([0xff, 0xf1, 0x50, 0x80, 0, 0, 0, 0, 0])), 'aac');
  assert.equal(phoneAudioKind(Buffer.from([0xff, 0xfb, 0x50, 0x80, 0, 0, 0, 0, 0])), null, 'an MP3');
});
