import { test } from 'node:test';
import assert from 'node:assert/strict';
import { countryOf, nextIndex, parseZipList, zipList } from './zip-lookup.js';

test('the zip list is read, cleaned and sorted', () => {
  const zips = parseZipList('zip,state\r\n02134,ma\n00501,NY\nbad,CA\n00501,NY\n99950,\n');
  assert.deepEqual(zips, [{ zip: '00501', state: 'NY' }, { zip: '02134', state: 'MA' }, { zip: '99950', state: '' }]);
});

test('the job carries on after the last zip handled', () => {
  const zips = [{ zip: '00501' }, { zip: '02134' }, { zip: '99950' }];
  assert.equal(nextIndex(zips, null), 0);
  assert.equal(nextIndex(zips, '00501'), 1);
  assert.equal(nextIndex(zips, '02000'), 1);
  assert.equal(nextIndex(zips, '99950'), 3);
});

test('the list that ships with the app has every US zip with a state', () => {
  const zips = zipList();
  assert.ok(zips.length > 40000, `only ${zips.length} zips`);
  assert.ok(zips.every((z) => /^[0-9]{5}$/.test(z.zip) && /^[A-Z]{2}$/.test(z.state)));
});

test('zips in the US territories are asked for with their own country', () => {
  assert.equal(countryOf('PR'), 'PR');
  assert.equal(countryOf('GU'), 'GU');
  assert.equal(countryOf('CA'), 'US');
  assert.equal(countryOf(''), 'US');
});
