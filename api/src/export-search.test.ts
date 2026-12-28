import { test } from 'node:test';
import assert from 'node:assert/strict';
import { exportSearch, type ExportView } from '../../web/src/lib/export-search.js';

// which records the export window asks for (web/src/lib/export-search.ts)

const filters = [{ filters: [{ property: 'city', operator: 'eq', value: 'Toronto' }] }, { filters: [{ property: 'score', operator: 'gt', value: 5 }] }];
const view: ExportView = { query: 'ann', filter_groups: filters, sorts: [], properties: ['name'], total: 50, picked: ['0000000001', '0000000002'] };

test('an export of the view has the table\'s search, filters and archived side', () => {
  assert.deepEqual(exportSearch(view, 'view'), { query: 'ann', filter_groups: filters });
  assert.deepEqual(exportSearch({ ...view, query: undefined }, 'view'), { filter_groups: filters });
  assert.deepEqual(exportSearch({ ...view, status: 'archived' }, 'view'), { status: 'archived', query: 'ann', filter_groups: filters });
  assert.deepEqual(exportSearch({ ...view, query: undefined, filter_groups: undefined }, 'view'), {});
});

test('picked rows are exported by id, and all leaves out the search and filters only', () => {
  const byId = [{ filters: [{ property: 'id', operator: 'in', values: view.picked }] }];
  assert.deepEqual(exportSearch(view, 'picked'), { filter_groups: byId });
  assert.deepEqual(exportSearch({ ...view, status: 'archived' }, 'picked'), { status: 'archived', filter_groups: byId });
  assert.deepEqual(exportSearch(view, 'all'), {});
  assert.deepEqual(exportSearch({ ...view, status: 'archived' }, 'all'), { status: 'archived' });
});
