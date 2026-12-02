import { test } from 'node:test';
import assert from 'node:assert/strict';

const { formFields } = await import('./form-tools.js');

test('formFields: a well-formed definition lists its fields, no problem', () => {
  const out = formFields(JSON.stringify({
    fields: [
      { name: 'contact_email', label: 'Email', type: 'text', required: true, property: { object: 'contacts', name: 'email' } },
      { name: 'message', label: 'Message', type: 'textarea', required: false }
    ]
  }));
  assert.equal(out.problem, null);
  assert.deepEqual(out.fields, [
    { name: 'contact_email', label: 'Email', type: 'text', required: true, property: 'contacts.email' },
    { name: 'message', label: 'Message', type: 'textarea', required: false }
  ]);
});

test('formFields: fields with no name or type are left out and named as the problem', () => {
  // the old sample data wrote property names as plain strings
  const out = formFields(JSON.stringify({ fields: ['first_name', 'last_name', 'email'] }));
  assert.deepEqual(out.fields, []);
  assert.match(out.problem ?? '', /3 of its 3 fields are not set up/);
  const one = formFields(JSON.stringify({ fields: [{ name: 'a', label: 'A', type: 'text' }, { required: false }] }));
  assert.equal(one.fields.length, 1);
  assert.match(one.problem ?? '', /1 of its 2 fields is not set up/);
});

test('formFields: empty, missing and unreadable definitions', () => {
  assert.equal(formFields(null).problem, 'it has no fields');
  assert.equal(formFields(JSON.stringify({ fields: [] })).problem, 'it has no fields');
  assert.equal(formFields('{not json').problem, 'its definition is not valid JSON');
});
