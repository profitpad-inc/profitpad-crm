import assert from 'node:assert/strict';
import { after, test } from 'node:test';

// Needs PCRM_TEST_DB=1 and a throwaway migrated database (db/test-local.sh).
const skip = process.env.PCRM_TEST_DB !== '1';
const { pool, withTx } = await import('./db.js');
const { createRecord, updateRecord } = await import('./records.js');
const { getObject } = await import('./registry.js');
await import('./forms.js');
import type { Principal } from './auth.js';

after(() => pool.end());

const admin: Principal = { keyId: null, name: 'test', userId: null, actor: 'system:test', scopes: new Set(['admin'] as const), permissions: null };
const email = { name: 'email', label: 'Email', type: 'text', required: true, property: { object: 'contacts', name: 'email' } };
const first = { name: 'first', label: 'First name', type: 'text', property: { object: 'contacts', name: 'first_name' } };
const last = { name: 'last', label: 'Last name', type: 'text', property: { object: 'contacts', name: 'last_name' } };
const def = (...fields: unknown[]) => JSON.stringify({ fields });

test('an editor cannot make a form fill a property their role may not change', { skip }, async () => {
  const forms = await getObject('forms');
  const contacts = await getObject('contacts');
  const all = { read: true, create: true, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false };
  const id = (n: string) => contacts.byName.get(n)!.pc_0002_id;
  const editor: Principal = {
    ...admin, actor: 'user:0000000001', scopes: new Set(['write'] as const),
    permissions: {
      objects: new Map([[forms.object_type_id, all], [contacts.object_type_id, all]]),
      propertyAccess: new Map([[id('first_name'), 'read_only'], [id('email'), 'read_only']]),
      ownScope: 'own', granted: new Set(), teamUserIds: [], sharingRules: [], knowledgeAccess: 'none'
    }
  };
  const make = (p: Principal, definition: string) => withTx({ principal: p }, (c) => createRecord(c, forms, p, { name: 'Form', definition }));
  const save = (p: Principal, form: string, definition: string) => withTx({ principal: p }, (c) => updateRecord(c, forms, p, form, { definition }));

  await assert.rejects(make(editor, def(email, first)), /cannot change the contact property "first_name"/);
  await make(editor, def(email, last)); // the contact Email is what every contact form needs

  // set up by someone who may: the editor can change the rest of the form
  const form = await make(admin, def(email, first));
  await save(editor, form, def(email, { ...first, label: 'Your first name' }, last));
  // but not how the property is filled
  await assert.rejects(save(editor, form, def(email, { ...first, hidden: true, value: 'Forced' })), /first_name/);
  await save(admin, form, def(email, { ...first, hidden: true, value: 'Set' }));
});
