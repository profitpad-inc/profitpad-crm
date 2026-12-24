import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { callable, checkAction, checkGroups, checkHours, checkMenus } from './settings.js';
import { readSaid } from './speech.js';
import { summaryPrompt } from './summaries.js';
import { sidesOf, transcriptOf } from './transcripts.js';
import { isTwilioMedia } from '../sms/twilio.js';
import { isOpen, outcomeOf, recordingUrl, response, ring, ringPlan, say, userOfIdentity, voiceToken, wasBridged, type RingTarget } from './twiml.js';

const A = '00000000aa';
const B = '00000000bb';
const C = '00000000cc';

test('the owner is rung first, then the main group without them', () => {
  const groups = [{ id: 'g1', name: 'All', user_ids: [A, B] }];
  assert.deepEqual(ringPlan({ type: 'owner' }, { owner: A, mainGroup: 'g1', groups }), [[A], [B]]);
  assert.deepEqual(ringPlan({ type: 'owner' }, { owner: null, mainGroup: 'g1', groups }), [[A, B]]);
  assert.deepEqual(ringPlan({ type: 'owner' }, { owner: null, mainGroup: 'gone', groups }), [], 'then voicemail');
  assert.deepEqual(ringPlan({ type: 'user', user_id: C }, { owner: A, mainGroup: 'g1', groups }), [[C]]);
});

test('business hours are read in their own time zone', () => {
  const hours = checkHours({ 1: ['09:00', '17:00'] })!;
  // Monday 2026-12-21, 13:30 UTC is 08:30 in Toronto; 14:00 UTC is 09:00
  assert.equal(isOpen(hours, 'America/Toronto', new Date('2026-12-21T13:30:00Z')), false);
  assert.equal(isOpen(hours, 'America/Toronto', new Date('2026-12-21T14:00:00Z')), true);
  assert.equal(isOpen(hours, 'America/Toronto', new Date('2026-12-21T22:00:00Z')), false, 'closing time');
  assert.equal(isOpen(hours, 'America/Toronto', new Date('2026-12-22T15:00:00Z')), false, 'a day not listed');
  assert.equal(isOpen(null, 'America/Toronto', new Date()), true);
  assert.throws(() => checkHours({ 1: ['17:00', '09:00'] }), /after opening/);
  assert.throws(() => checkHours({ 9: ['09:00', '17:00'] }));
});

test('calls go to US and Canadian numbers, never emergency or premium ones', () => {
  assert.deepEqual(callable('(416) 967-1111'), { ok: true, e164: '+14169671111' });
  for (const n of ['911', '+44 20 7946 0958', '+1 876 922 0000', '+1 900 234 5678', 'client:u_1', '']) assert.equal(callable(n).ok, false, n);
});

test('what is rung, and nothing said by a caller can break the answer', () => {
  const url = (path: string, q: Record<string, string>) => `https://crm.example.com/${path}?${new URLSearchParams(q).toString()}`;
  const o = { callId: '0000000001', url, next: 'https://crm.example.com/next?c=1&s=1', seconds: 20, callerId: '+14169671111', record: false };
  const xml = ring({ ...o, targets: [{ user_id: A, browser: true, phone: '+14169672222' }] });
  assert.match(xml, /<Client [^>]*><Identity>u_00000000aa<\/Identity><Parameter name="call_id" value="0000000001"\/><\/Client>/);
  assert.match(xml, /<Number url="[^"]*screen\?c=0000000001&amp;u=00000000aa">\+14169672222<\/Number>/);
  assert.match(xml, /c=1&amp;s=1/);
  assert.ok(!/record=/.test(xml));
  assert.match(ring({ ...o, record: true, targets: [{ user_id: A, browser: true, phone: null }] }), /record="record-from-answer-dual"/);
  const many: RingTarget[] = Array.from({ length: 8 }, () => ({ user_id: A, browser: true, phone: '+14169672222' }));
  assert.equal(ring({ ...o, targets: many }).match(/<(Client|Number) /g)!.length, 10, 'Twilio\'s limit');
  assert.equal(response(say('<Dial>1</Dial> & "x"')), '<?xml version="1.0" encoding="UTF-8"?><Response><Say>&lt;Dial&gt;1&lt;/Dial&gt; &amp; &quot;x&quot;</Say></Response>');
});

test('recordings play in mono, from Twilio only', () => {
  const url = recordingUrl('AC1', 'RE1');
  assert.equal(new URL(url).searchParams.get('RequestedChannels'), '1');
  assert.ok(new URL(url).pathname.endsWith('/RE1.mp3') && isTwilioMedia(url));
});

test('transcripts put both sides in the order they spoke', () => {
  const us = readSaid('Started\n0.998 -- 6.924: Good morning.\n30.2 -- 38.2: It is about$650.\n31.9 -- 33.0:  \n');
  assert.deepEqual(us, [{ start: 0.998, text: 'Good morning.' }, { start: 30.2, text: 'It is about $650.' }]);
  const them = readSaid('7.654 -- 13.580: Hi: two things.\n14.1 -- 15.2: Delivery, and price.\n3700.4 -- 3701.0: Bye.');
  assert.equal(transcriptOf([{ who: 'Sam *Lee*', said: us }, { who: 'Mike', said: them }]),
    '**Sam Lee** (00:00): Good morning.\n\n**Mike** (00:07): Hi: two things. Delivery, and price.\n\n**Sam Lee** (00:30): It is about $650.\n\n**Mike** (01:01:40): Bye.');
  assert.equal(transcriptOf([{ who: 'Mike', said: [] }]), '');
});

test('the side that dialled is on the first track', () => {
  assert.deepEqual(sidesOf('outbound', 2, 'us', 'them'), ['us', 'them']);
  assert.deepEqual(sidesOf('inbound', 2, 'us', 'them'), ['them', 'us']);
  assert.deepEqual(sidesOf('inbound', 1, 'us', 'them'), ['them']); // a voicemail
});

test('a call counts as answered only when people were connected', () => {
  assert.equal(wasBridged({ DialCallStatus: 'completed', DialBridged: 'false' }), false, 'their own voicemail picked up');
  assert.equal(wasBridged({ DialCallStatus: 'completed', DialBridged: 'true' }), true);
  assert.equal(wasBridged({ DialCallStatus: 'no-answer' }), false);
  assert.equal(outcomeOf('inbound', false, 'busy'), 'missed');
  assert.equal(outcomeOf('outbound', false, 'busy'), 'busy');
  assert.equal(outcomeOf('outbound', false, 'canceled'), 'no_answer');
  assert.equal(outcomeOf('outbound', true, 'completed'), 'answered');
});

test('a browser\'s token is for its user alone and signed with the key', () => {
  const [h, p, sig] = voiceToken({ accountSid: 'AC1', keySid: 'SK1', keySecret: 'shh', appSid: 'AP1', userId: A, now: 1_000_000 }).split('.') as [string, string, string];
  const read = (s: string) => JSON.parse(Buffer.from(s, 'base64url').toString());
  assert.deepEqual(read(h), { typ: 'JWT', alg: 'HS256', cty: 'twilio-fpa;v=1' });
  const body = read(p);
  assert.deepEqual([body.iss, body.sub, body.iat, body.exp], ['SK1', 'AC1', 1000, 4600]);
  assert.deepEqual(body.grants, { identity: `u_${A}`, voice: { incoming: { allow: true }, outgoing: { application_sid: 'AP1' } } });
  assert.equal(sig, createHmac('sha256', 'shh').update(`${h}.${p}`).digest('base64url'));
  assert.equal(userOfIdentity(`client:u_${A}`), A);
  assert.equal(userOfIdentity('+14169671111'), null);
});

test('groups, menus and actions are checked before they are saved', () => {
  const groups = new Set(checkGroups([{ id: 'g1', name: ' Sales ', user_ids: [A, A, B] }]).map((g) => g.id));
  assert.deepEqual(checkGroups([{ id: 'g1', name: ' Sales ', user_ids: [A, A] }]), [{ id: 'g1', name: 'Sales', user_ids: [A] }]);
  assert.throws(() => checkGroups([{ id: 'g1', name: '', user_ids: [] }]), /name is required/);
  const menu = { id: 'm1', name: 'Main', greeting: 'Press 1', options: [{ digit: '1', action: { type: 'group', group_id: 'g1' } }], fallback: { type: 'voicemail' } };
  assert.equal(checkMenus([menu], groups)[0]!.options.length, 1);
  assert.throws(() => checkMenus([menu], new Set()), /choose a group/, 'its group was removed');
  assert.throws(() => checkMenus([{ ...menu, options: [...menu.options, ...menu.options] }], groups), /used twice/);
  assert.throws(() => checkMenus([{ ...menu, options: [{ digit: '12', action: { type: 'owner' } }] }], groups), /0 to 9/);
  assert.throws(() => checkAction({ type: 'menu', menu_id: 'gone' }, { groups, menus: new Set() }, 'Incoming calls'), /choose a menu/);
  assert.deepEqual(checkAction({ type: 'number', number: '416-967-1111', extra: 1 }, { groups, menus: new Set() }, 'x'), { type: 'number', number: '+14169671111' });
});

test('a summary is asked for with names kept apart from what was said', () => {
  const ask = summaryPrompt({ voicemail: false, direction: 'outbound', transcript: '**Sam** (00:01): Hello', names: ['Jane  Doe', 'Jane Doe', ''] });
  assert.match(ask, /^A phone call we made\./);
  assert.match(ask, /Spelling list .*: Jane Doe\n/, 'each name once');
  assert.match(ask, /<transcript>\n\*\*Sam\*\* \(00:01\): Hello\n<\/transcript>$/);
  assert.doesNotMatch(summaryPrompt({ voicemail: true, direction: 'inbound', transcript: 'x', names: [] }), /Spelling list/);
});
