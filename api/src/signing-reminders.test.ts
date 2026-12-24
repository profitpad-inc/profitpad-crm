import { test } from 'node:test';
import assert from 'node:assert/strict';
import { daytime, dueSlots, noReminders, readReminders, reminderEmail, reminderSlots, reminderText } from './signing-reminder-rules.js';
import { readFlowConfig, requestConfig } from './signing.js';

const at = (s: string) => new Date(s);
const start = at('2026-12-01T15:00:00Z');
const expires = at('2026-12-31T15:00:00Z');

test('reminder settings: off unless asked for, checked, and off for flows saved before them', () => {
  const role = { key: 'customer', label: 'Customer', kind: 'external', order: 1 };
  assert.deepEqual(readFlowConfig({ roles: [role] }).reminders, noReminders());
  assert.deepEqual(requestConfig({ flow_config: '{"roles":[]}' }).reminders, noReminders());
  const r = readReminders({ email: true, after_days: [7, null, 2, 7], before_expiry_days: null });
  assert.deepEqual([r.email, r.text, r.after_days, r.before_expiry_days], [true, false, [2, 7], null]);
  assert.throws(() => readReminders({ text: true, after_days: [], before_expiry_days: null }), /at least one day/);
  assert.throws(() => readReminders({ after_days: [1, 2, 3, 4] }), /At most 3/);
  assert.throws(() => readReminders({ after_days: [0] }), /1 to 180/);
  assert.throws(() => readReminders({ email_body: 'Please sign' }), /\{\{link\}\}/);
  assert.throws(() => readReminders({ email: 'yes' }), /true or false/);
});

test('reminder times: from the signer\'s turn, and before the link expires', () => {
  const s = { ...noReminders(), email: true };
  assert.deepEqual(reminderSlots(s, start, expires).map((x) => [x.slot, x.at.toISOString().slice(0, 10)]),
    [['after:3', '2026-12-04'], ['after:7', '2026-12-08'], ['before:2', '2026-12-29']]);
  // a link that lasts two days: no reminder the moment it is sent, none after it ends
  assert.deepEqual(reminderSlots(s, start, at('2026-12-03T15:00:00Z')), []);
  assert.deepEqual(dueSlots(s, start, expires, at('2026-12-04T14:59:00Z')), []);
  assert.deepEqual(dueSlots(s, start, expires, at('2026-12-04T15:00:00Z')).map((x) => x.slot), ['after:3']);
  assert.deepEqual(dueSlots(s, start, expires, at('2026-12-07T15:00:00Z')), [], 'too late to be worth sending');
  assert.deepEqual(dueSlots(s, start, expires, expires), []);
});

test('automatic reminders go out by day in the CRM\'s time zone', () => {
  assert.equal(daytime(at('2026-12-04T13:59:00Z'), 'America/Toronto'), false); // 8:59
  assert.equal(daytime(at('2026-12-04T14:00:00Z'), 'America/Toronto'), true);
  assert.equal(daytime(at('2026-12-04T23:00:00Z'), 'America/Toronto'), false); // 18:00
  assert.equal(daytime(at('2026-12-04T05:00:00Z'), 'America/Toronto'), false); // midnight
});

test('reminder words: the link and name filled in, escaped in the email', () => {
  const s = noReminders();
  const m = reminderEmail(s, 'https://crm.example.com/p/sign/#k', 'Lease <b> $& 5');
  assert.equal(m.subject, 'Reminder: please review and sign Lease <b> $& 5');
  assert.match(m.html, /<a href="https:\/\/crm\.example\.com\/p\/sign\/#k">/);
  assert.doesNotMatch(m.html, /\{\{/);
  assert.equal(reminderText(s, 'https://x.co/#k', 'Lease', 'Acme'), 'Acme: A reminder to review and sign "Lease": https://x.co/#k\nReply STOP to opt out.');
  assert.equal(reminderText({ ...s, text_body: 'Acme here: {{ link }} Text STOP to stop' }, 'L', 'Lease', 'Acme'), 'Acme here: L Text STOP to stop');
});
