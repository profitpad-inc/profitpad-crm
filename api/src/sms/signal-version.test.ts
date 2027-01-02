import assert from 'node:assert/strict';
import { test } from 'node:test';

const { newer, readReleases, standing } = await import('./signal-version.js');
const { tooOld } = await import('./signal.js');

test('versions compare by number, and the age counts from the first one missed', () => {
  assert.equal(newer('0.14.11', '0.14.9'), true);
  assert.equal(newer('0.14.9', '0.14.11'), false);
  assert.equal(newer('0.15.0', '0.15'), false);
  const releases = readReleases([
    { tag_name: 'v0.15.0', published_at: '2027-03-01T00:00:00Z' }, { tag_name: 'v0.14.12', published_at: '2027-02-01T00:00:00Z' },
    { tag_name: 'v0.14.11', published_at: '2026-12-20T00:00:00Z' }, { tag_name: 'v0.16.0', published_at: '2027-03-02T00:00:00Z', prerelease: true }, { tag_name: 'nightly' }, null
  ]);
  assert.deepEqual(standing('0.14.11', releases), { newest: '0.15.0', behindSince: new Date('2027-02-01T00:00:00Z') });
  assert.deepEqual(standing('0.15.0', releases), { newest: '0.15.0', behindSince: null });
});

test('Signal saying the client is too old is told apart from other errors', () => {
  assert.equal(tooOld('Failed to send message: [499] StatusCode: 499 (DeprecatedVersionException)'), true);
  assert.equal(tooOld('StatusCode: 499'), true);
  for (const s of ['Rate limited', 'Sent to +14995550100', 'timestamp 1499000000', null]) assert.equal(tooOld(s), false);
});
