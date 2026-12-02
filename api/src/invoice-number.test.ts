import { test } from 'node:test';
import assert from 'node:assert/strict';
import { nextInvoiceNumber, splitInvoiceNumber } from './invoice-number.js';

test('the next invoice number follows the latest one', () => {
  assert.equal(nextInvoiceNumber(null, null), 'INV-0001');
  assert.equal(nextInvoiceNumber('INV-0041', '41'), 'INV-0042');
  assert.equal(nextInvoiceNumber('INV-ACME-0999', '999'), 'INV-ACME-1000');
  assert.equal(nextInvoiceNumber('INV-1', '7'), 'INV-8');
  // a higher number already used with the same prefix is never repeated
  assert.equal(nextInvoiceNumber('INV-0003', '12'), 'INV-0013');
  assert.equal(nextInvoiceNumber('Draft', null), 'INV-0001');
});

test('invoice numbers split into prefix and digits', () => {
  assert.deepEqual(splitInvoiceNumber('INV-RUN1-0007'), { prefix: 'INV-RUN1-', digits: '0007' });
  assert.equal(splitInvoiceNumber('INV-'), null);
});
