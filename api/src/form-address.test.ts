import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addressBlocksOf, type FormDefinition } from './forms.js';
import { DEFAULT_GROUPS } from './address.js';

// A form asks for an address as one block of questions, or only some parts of it.

const part = (name: string, extra: Record<string, unknown> = {}) =>
  ({ name: `contact_${name}`, label: name, type: 'text', required: false, property: { object: 'contacts', name }, ...extra });
const def = (fields: unknown[]) => ({ fields, submit_label: 'Submit', success_message: 'Thanks' }) as unknown as FormDefinition;

test('parts of one address asked in a row are one block', () => {
  const blocks = addressBlocksOf(def([part('email'), part('address_street_1'), part('address_city'), part('address_postalcode'), part('firstname')]), DEFAULT_GROUPS);
  assert.deepEqual(blocks, [{ label: 'Address', fields: ['contact_address_street_1', 'contact_address_city', 'contact_address_postalcode'] }]);
});

test('just the zip is an ordinary question', () => {
  assert.deepEqual(addressBlocksOf(def([part('email'), part('address_postalcode')]), DEFAULT_GROUPS), []);
});

test('city and state make a block; hidden parts and other objects are left out', () => {
  const blocks = addressBlocksOf(def([
    part('address_city'), part('address_province'), part('address_country', { hidden: true, value: 'US' }),
    { ...part('address_street_1'), property: { object: 'tickets', name: 'address_street_1' } }
  ]), DEFAULT_GROUPS);
  assert.deepEqual(blocks, [{ label: 'Address', fields: ['contact_address_city', 'contact_address_province'] }]);
});

test('a group name labels its block', () => {
  const groups = [{ ...DEFAULT_GROUPS[0], label: 'Home address' }];
  assert.equal(addressBlocksOf(def([part('address_city'), part('address_county')]), groups)[0].label, 'Home address');
});
