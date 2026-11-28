import { test } from 'node:test';
import assert from 'node:assert/strict';
import { isReservedAddress } from './reserved.js';

test('documentation and test domains are reserved', () => {
  for (const a of ['ada.lovelace.e0aa0@example.com', 'x@EXAMPLE.ORG', 'x@example.net', 'x@mail.example.com', 'x@stress-test.example.com',
    'x@foo.example', 'x@crm.test', 'x@nowhere.invalid', 'x@localhost', 'x@app.localhost', 'x@example.com.']) {
    assert.equal(isReservedAddress(a), true, a);
  }
});

test('real domains are not reserved', () => {
  for (const a of ['chris@profitpad.com', 'x@examples.com', 'x@myexample.com', 'x@example.co', 'x@test.com', 'x@gmail.com', 'x@example.com.au', '', 'no-at-sign', null, undefined]) {
    assert.equal(isReservedAddress(a), false, String(a));
  }
});
