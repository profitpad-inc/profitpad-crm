import { test } from 'node:test';
import assert from 'node:assert/strict';
import { localeNumber } from '../../web/src/lib/date-format.js';
import { NO_STAMPS, bumpStamps, type LiveChange, type LiveEvents } from '../../web/src/lib/live-stamps.js';

// the web app's kept number formatters, and what a live change makes a record page read again

test('localeNumber writes what toLocaleString writes, for every kind of option', () => {
  const options: Intl.NumberFormatOptions[] = [
    { maximumFractionDigits: 2 }, { maximumFractionDigits: 6 }, { maximumFractionDigits: 0 },
    { minimumFractionDigits: 2, maximumFractionDigits: 2 }, { minimumFractionDigits: 0, maximumFractionDigits: 0 },
    ...['USD', 'CAD', 'EUR', 'JPY'].flatMap((currency): Intl.NumberFormatOptions[] => [
      { style: 'currency', currency, maximumFractionDigits: 2 },
      { style: 'currency', currency, currencyDisplay: 'symbol', minimumFractionDigits: undefined, maximumFractionDigits: 2 },
      { style: 'currency', currency, currencyDisplay: 'code', minimumFractionDigits: undefined, maximumFractionDigits: 2 },
      { style: 'currency', currency, currencyDisplay: 'symbol', minimumFractionDigits: 0, maximumFractionDigits: 0 }
    ])
  ];
  // twice: the second time from the kept formatters
  for (let round = 0; round < 2; round++) {
    for (const o of options) {
      for (const n of [0, -0, 1, -1234.567, 0.005, 1234567.891, 1e21, NaN, Infinity]) {
        assert.equal(localeNumber(n, o), n.toLocaleString(undefined, o), `${n} ${JSON.stringify(o)}`);
      }
    }
  }
});

test('localeNumber throws for a currency code that is not one, every time', () => {
  for (let i = 0; i < 2; i++) assert.throws(() => localeNumber(1, { style: 'currency', currency: 'not a code' }), RangeError);
});

const change = (object: string, id: string): LiveChange => ({ object, id, by: null, self: false });
const after = (events: LiveEvents) => bumpStamps(NO_STAMPS, events, 'contacts', '0000000001');

test('a change to the page\'s own record, or not knowing what changed, reads everything again', () => {
  const everything = { stamp: 1, record: 1, activities: 1 };
  assert.deepEqual(after([change('contacts', '0000000001')]), everything);
  assert.deepEqual(after('all'), everything);
  assert.deepEqual(after([change('deals', '0000000009'), change('contacts', '0000000001')]), everything);
});

test('a change to an activity or a file reads the activities again', () => {
  for (const object of ['calls', 'emails', 'sms_messages', 'notes', 'tasks', 'signing_requests', 'form_submissions', 'files']) {
    assert.deepEqual(after([change(object, '0000000001')]), { stamp: 1, record: 0, activities: 1 }, object);
  }
});

test('a change to another record on the page leaves the activities as they are', () => {
  assert.deepEqual(after([change('deals', '0000000001')]), { stamp: 1, record: 0, activities: 0 });
  assert.deepEqual(after([change('contacts', '0000000002')]), { stamp: 1, record: 0, activities: 0 });
});
