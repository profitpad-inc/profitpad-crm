import assert from 'node:assert/strict';
import { after, test } from 'node:test';
import type { ObjectPermission, Principal } from './auth.js';

// The parts with a database run with PCRM_TEST_DB=1 against a migrated test
// database, as in records-access.test.ts.
const skip = process.env.PCRM_TEST_DB !== '1';
const { pool, withTx } = await import('./db.js');
const { getRegistry, getObject } = await import('./registry.js');
const { checkPeriods, correctDropdownDates, dropdownDates, periodsOf } = await import('./dropdown-dates.js');
const { updateRecord } = await import('./records.js');
after(() => pool.end());

const option = (api_value: string, label: string) => ({ api_value, label }) as never;

test('periods read oldest first, with labels', () => {
  const p = periodsOf({ dropdown_options: [option('lead', 'Lead'), option('sql', 'Qualified')] }, {
    sql: [['2026-02-01T00:00:00Z', '2026-03-01T00:00:00Z'], ['2026-04-01T00:00:00Z']],
    lead: [[null, '2026-02-01T00:00:00Z'], ['2026-03-01T00:00:00Z', '2026-04-01T00:00:00Z']], gone: [[null]]
  });
  assert.deepEqual(p.map((x) => [x.label, x.from?.slice(5, 7) ?? null, x.to?.slice(5, 7) ?? null]),
    [['Lead', null, '02'], ['Qualified', '02', '03'], ['Lead', '03', '04'], ['Qualified', '04', null], ['gone', null, null]]);
  assert.deepEqual(periodsOf({ dropdown_options: [] }, null), []);
});

test('dates need a time zone', () => {
  assert.deepEqual(checkPeriods([{ value: 'a', from: '2026-12-10T09:00:00-05:00' }, { value: 'b', from: null, to: '' }]),
    [{ value: 'a', from: '2026-12-10T09:00:00-05:00', to: null }, { value: 'b', from: null, to: null }]);
  for (const bad of [null, {}, [null], [{ from: '2026-12-10T09:00:00Z' }], [{ value: 'a', from: '2026-12-10' }], [{ value: 'a', from: '2026-12-10T09:00:00' }], [{ value: 'a', from: 5 }]]) {
    assert.throws(() => checkPeriods(bad), /must be|needs a value/);
  }
});

const ALL: ObjectPermission = { read: true, create: true, edit: true, delete: true, readAll: true, editAll: true, deleteAll: true };

test('only people with the permission, on records and properties they may edit, correct dates', { skip }, async () => {
  const contacts = await getObject('contacts');
  const reg = await getRegistry();
  const stage = contacts.byName.get('lifecycle_stage')!;
  const user = (await pool.query("insert into crm.pc_0000 (name) values ('Dates') returning pc_0000_id as id")).rows[0].id as string;
  const rep = (granted: string[], object: Partial<ObjectPermission> = {}, access?: 'hidden' | 'read_only'): Principal => ({
    keyId: null, name: 'Rep', scopes: new Set(['read', 'write']), userId: user, actor: `user:${user}`, session: { id: '1', signedInAt: new Date() },
    permissions: {
      objects: new Map(reg.objects.map((o) => [o.object_type_id, { ...ALL, ...object }])), propertyAccess: new Map(access ? [[stage.pc_0002_id, access]] : []),
      ownScope: 'own', teamUserIds: [], granted: new Set(granted) as never, sharingRules: [], knowledgeAccess: 'none'
    }
  });
  const allowed = rep(['dropdown_dates']);
  const id = (await withTx({ principal: allowed }, (c) => c.query("insert into crm.pc_0010 (first_name, lifecycle_stage) values ('Dates', '{lead}') returning pc_0010_id as id"))).rows[0].id as string;
  await withTx({ principal: allowed }, (c) => updateRecord(c, contacts, allowed, id, { lifecycle_stage: 'customer' }));

  const [before] = await dropdownDates(allowed, contacts, id, 'lifecycle_stage');
  assert.deepEqual(before.periods.map((p) => [p.value, p.to === null]), [['lead', false], ['customer', true]]);
  assert.equal(before.can_correct, true);
  assert.equal((await dropdownDates(rep([]), contacts, id, 'lifecycle_stage'))[0].can_correct, false);

  const periods = [{ value: 'lead', from: '2026-01-05T09:00:00-05:00' }, { value: 'customer', from: '2026-02-01T09:00:00-05:00' }];
  const fix = (p: Principal, list: unknown = periods) => correctDropdownDates(p, contacts, id, 'lifecycle_stage', list);
  await assert.rejects(fix(rep([])), /Correct dropdown dates permission/);
  await assert.rejects(fix(rep(['dropdown_dates'], { edit: false, editAll: false })), /cannot edit/);
  await assert.rejects(fix(rep(['dropdown_dates'], { editAll: false })), /access to edit/);
  await assert.rejects(fix(rep(['dropdown_dates'], {}, 'read_only')), /cannot change/);
  await assert.rejects(fix(rep(['dropdown_dates'], {}, 'hidden')), /unknown property/);
  await assert.rejects(dropdownDates(rep(['dropdown_dates'], {}, 'hidden'), contacts, id, 'lifecycle_stage'), /unknown property/);
  await assert.rejects(correctDropdownDates(allowed, contacts, id, 'name', periods), /not a dropdown/);
  await assert.rejects(fix(allowed, [periods[0]]), /needs an end date/);

  const fixed = await fix(allowed);
  assert.deepEqual(fixed.periods.map((p) => [p.value, p.from, p.to]),
    [['lead', '2026-01-05T14:00:00Z', '2026-02-01T14:00:00Z'], ['customer', '2026-02-01T14:00:00Z', null]]);
  const { rows } = await pool.query("select changed_by from meta.record_history where record_id = $1 and property = 'lifecycle_stage__dates'", [id]);
  assert.deepEqual(rows, [{ changed_by: `user:${user}` }]);
});
