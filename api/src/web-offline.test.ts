import { test, beforeEach } from 'node:test';
import assert from 'node:assert/strict';
import { afterAnswer, isProxyDown, isRead, retryWait, RETRY_MAX_MS } from '../../web/src/lib/retry.js';
import { pageName, startPaths } from '../../web/src/lib/start-list.js';
import {
  clearTablePlaces, isGoingBack, keepTablePlace, mergeReread, noteRecordWrite, rereadSizes, tablePlace, tablePlacesFor, type KeptTable
} from '../../web/src/lib/table-place.js';

// the web app when the CRM cannot be reached, going back to a table,
// and what the start script in index.html asks for

test('waits grow, stop growing, and differ between tabs', () => {
  assert.deepEqual([0, 1, 2, 3, 4, 5, 99].map((t) => retryWait(t, undefined, () => 1)), [2000, 4000, 8000, 16000, RETRY_MAX_MS, RETRY_MAX_MS, RETRY_MAX_MS]);
  assert.equal(retryWait(0, undefined, () => 0), 1000);
  assert.equal(retryWait(9, 60_000, () => 0), 30_000);
});

test('only the proxy saying the API is gone counts as not reached, not the API\'s own answers', () => {
  for (const s of [502, 503, 504]) {
    assert.equal(isProxyDown(s, null), true);
    assert.equal(isProxyDown(s, 'text/html'), true);
    assert.equal(isProxyDown(s, 'application/json; charset=utf-8'), false);
  }
  for (const s of [200, 400, 401, 403, 404, 429, 500]) assert.equal(isProxyDown(s, null), false);
});

test('only reads are asked again, never anything that saves', () => {
  for (const [m, p] of [
    ['GET', '/v1/me'], ['QUERY', '/v1/objects/contacts/search'], ['POST', '/v1/objects/contacts/batch/read'], ['POST', '/v1/comments/counts'], ['POST', '/v1/views/12/queries/leads']
  ] as const) assert.equal(isRead(m, p), true, `${m} ${p}`);
  for (const [m, p] of [
    ['POST', '/v1/objects/contacts'], ['PATCH', '/v1/objects/contacts/0000000001'], ['DELETE', '/v1/objects/contacts/0000000001'], ['PUT', '/v1/system/maintenance'],
    ['POST', '/v1/objects/contacts/batch/update'], ['POST', '/v1/comments'], ['POST', '/v1/auth/logout'], ['POST', '/v1/objects/contacts/0000000001/batch/read']
  ] as const) assert.equal(isRead(m, p), false, `${m} ${p}`);
});

test('live updates stop when the API says no, and come back when it is only away', () => {
  for (const s of [204, 400, 401, 403, 404]) assert.equal(afterAnswer(s), 'stop', String(s));
  for (const s of [429, 500, 502, 503, 504]) assert.equal(afterAnswer(s), 'later', String(s));
  assert.equal(afterAnswer(200), 'open');
});

const table = (over: Partial<KeptTable> = {}): KeptTable => ({
  actor: 'user:1', object: 'contacts', search: '?view=2', request: 'r', total: 3,
  rows: [1, 2, 3].map((n) => ({ id: String(n), properties: { name: `N${n}`, city: 'Rome' } })), scroll: { phone: true, top: 2500, left: 0 }, ...over
});
beforeEach(() => { clearTablePlaces(); tablePlacesFor('user:1'); });

test('a table is found again only for the same user, object and address', () => {
  keepTablePlace(table());
  assert.equal(tablePlace('user:1', 'contacts', '?view=2')?.scroll.top, 2500);
  assert.equal(tablePlace('user:1', 'contacts', '?view=3'), null);
  assert.equal(tablePlace('user:1', 'contacts', ''), null);
  assert.equal(tablePlace('user:1', 'deals', '?view=2'), null);
  assert.equal(tablePlace('user:2', 'contacts', '?view=2'), null);
});

test('signing out or another user forgets it, and a table closing after that is not kept', () => {
  keepTablePlace(table());
  tablePlacesFor('user:1');
  assert.ok(tablePlace('user:1', 'contacts', '?view=2'));
  clearTablePlaces();
  keepTablePlace(table());
  tablePlacesFor('user:1');
  assert.equal(tablePlace('user:1', 'contacts', '?view=2'), null);
  keepTablePlace(table());
  tablePlacesFor('user:2');
  tablePlacesFor('user:1');
  assert.equal(tablePlace('user:1', 'contacts', '?view=2'), null);
});

test('it is forgotten after half an hour, and only the last few are kept', () => {
  keepTablePlace(table(), 0);
  assert.ok(tablePlace('user:1', 'contacts', '?view=2', 29 * 60_000));
  assert.equal(tablePlace('user:1', 'contacts', '?view=2', 31 * 60_000), null);
  for (let i = 0; i < 6; i++) keepTablePlace(table({ search: `?view=${i}` }));
  assert.equal(tablePlace('user:1', 'contacts', '?view=0'), null);
  assert.ok(tablePlace('user:1', 'contacts', '?view=5'));
});

test('a record saved or archived in between shows its new state', () => {
  keepTablePlace(table());
  noteRecordWrite('PATCH', '/v1/objects/contacts/2', { id: '2', properties: { name: 'New', phone: '1' } });
  noteRecordWrite('DELETE', '/v1/objects/contacts/3', undefined);
  noteRecordWrite('PATCH', '/v1/objects/deals/1', { id: '1', properties: { name: 'A deal' } });
  noteRecordWrite('POST', '/v1/objects/contacts/1', { id: '1', properties: { name: 'No' } });
  const t = tablePlace('user:1', 'contacts', '?view=2')!;
  assert.deepEqual(t.rows, [{ id: '1', properties: { name: 'N1', city: 'Rome' } }, { id: '2', properties: { name: 'New', city: 'Rome' } }]);
  assert.equal(t.total, 2);
});

test('going back or a link back restores, the menu and other links do not', () => {
  assert.equal(isGoingBack('POP', { trail: 'reset' }), true);
  assert.equal(isGoingBack('PUSH', { trail: 'back' }), true);
  assert.equal(isGoingBack('PUSH', { trail: 'reset' }), false);
  assert.equal(isGoingBack('PUSH', null), false);
});

test('reading again asks for every page that was loaded', () => {
  assert.deepEqual(rereadSizes(0, 100), [100]);
  assert.deepEqual(rereadSizes(99, 100), [100]);
  assert.deepEqual(rereadSizes(200, 100), [200]);
  assert.deepEqual(rereadSizes(250, 100), [200, 100]);
  assert.deepEqual(rereadSizes(500, 100), [200, 200, 100]);
  const r = (...ids: string[]) => ids.map((id) => ({ id }));
  assert.deepEqual(mergeReread(r('x', 'a'), r('a', 'b', 'c'), false), r('x', 'a', 'c'));
  assert.deepEqual(mergeReread(r('x', 'a'), r('a', 'b', 'c'), true), r('x', 'a'));
});

const at = (path: string) => {
  const u = new URL(path, 'https://crm.example');
  return { pathname: u.pathname, search: u.search, hash: u.hash };
};
test('the app asks early only for what the open page reads, and for one thing when nobody was signed in', () => {
  const page = (path: string) => startPaths(at(path), '/', true).slice(5);
  assert.deepEqual(startPaths(at('/'), '/', true).slice(1, 5), ['/v1/schema', '/v1/ui/nav', '/v1/views', '/v1/ui/settings']);
  assert.deepEqual(page('/'), ['/v1/me/mentions?unread=1&limit=100', '/v1/me/get-started']);
  assert.deepEqual(page('/objects/contacts?s=a'), ['/v1/schema/contacts', '/v1/ui/views?object=contacts', '/v1/association-labels?object=contacts']);
  const record = ['/v1/schema/contacts', '/v1/objects/contacts/0000000001', '/v1/objects/contacts/0000000001/associated'];
  assert.deepEqual(page('/objects/contacts/0000000001'), [...record, '/v1/objects/contacts/0000000001/activities?limit=25']);
  assert.deepEqual(page('/objects/contacts/0000000001?tab=notes'), record);
  assert.deepEqual(page('/view/#Sales?x=1'), ['/v1/views/sales']);
  for (const p of ['/view/?draft=1#sales', '/view/#%E0%A4%A', '/objects/../x', '/objects/Bad"Name', '/settings', '/scan']) assert.deepEqual(page(p), [], p);
  const signedOut = startPaths(at('/objects/contacts/0000000001'), '/', false);
  assert.equal(signedOut.length, 1);
  assert.match(signedOut[0]!, /^\/v1\/me\?time_zone=/);
});

test('each address opens the page its files are fetched for', () => {
  const names = { '/': 'Home', '/objects/deals': 'ObjectTable', '/objects/deals/1': 'RecordPage', '/objects/lists/1': 'ListPage', '/view/': 'CustomView', '/scan': 'CardScanner', '/settings/users': 'Settings', '/else': null };
  for (const [path, name] of Object.entries(names)) assert.equal(pageName(path, '/'), name, path);
});
