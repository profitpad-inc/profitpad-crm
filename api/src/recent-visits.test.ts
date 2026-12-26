import { test } from 'node:test';
import assert from 'node:assert/strict';

class Store {
  [k: string]: unknown;
  getItem(k: string) { return Object.hasOwn(this, k) ? (this[k] as string) : null; }
  setItem(k: string, v: string) { this[k] = v; }
  removeItem(k: string) { delete this[k]; }
}
const local = new Store();
const session = new Store();
Object.defineProperty(globalThis, 'localStorage', { value: local, configurable: true });
Object.defineProperty(globalThis, 'sessionStorage', { value: session, configurable: true });
const { clearHistory, forgetVisit, openHistory, recentVisits, recordVisit } = await import('../../web/src/lib/recent.js');

const labels = () => recentVisits().map((v) => v.label);

test('recently viewed records and the trail stay with the account that opened them', () => {
  local.setItem('pcrm.recent', JSON.stringify([{ path: '/objects/contacts/1', object: 'contacts', id: '1', label: 'Old shared', at: 1 }]));
  session.setItem('pcrm.trail', '[{"label":"Old shared"}]');
  recordVisit('/objects/contacts/1', 'Nobody signed in');
  assert.deepEqual(labels(), []);

  openHistory('u1');
  assert.equal(local.getItem('pcrm.recent'), null);
  assert.equal(session.getItem('pcrm.trail'), null);
  recordVisit('/objects/contacts/2', 'Private Jane');
  session.setItem('pcrm.trail', '[{"label":"Private Jane"}]');
  // a reload as the same account keeps both
  openHistory('u1');
  assert.deepEqual(labels(), ['Private Jane']);
  assert.ok(session.getItem('pcrm.trail'));

  openHistory('u2');
  assert.deepEqual(labels(), []);
  assert.equal(session.getItem('pcrm.trail'), null);
  recordVisit('/objects/deals/3', 'Deal');
  forgetVisit('/objects/deals/3');
  assert.deepEqual(labels(), []);
  openHistory('u1');
  assert.deepEqual(labels(), ['Private Jane']);

  local.setItem('pcrm.last_activity', '1');
  clearHistory();
  assert.deepEqual(Object.keys(local), ['pcrm.last_activity']);
  openHistory('u1');
  assert.deepEqual(labels(), []);
});
