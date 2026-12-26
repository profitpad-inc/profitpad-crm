import assert from 'node:assert/strict';
import { test } from 'node:test';
import type { Principal } from './auth.js';
import { pool, type Db } from './db.js';
import { copyPageHtml } from './landing-pages.js';

test('cloning a landing page leaves out published HTML the caller may not see', async (t) => {
  const object = 'pc_0059';
  t.mock.method(pool, 'query', async (sql: string) => {
    if (sql.includes('meta.schema_changes')) return { rows: [{ v: 'landing-pages-clone-test' }] };
    if (sql.includes('from meta.pc_0001 o')) return { rows: [{
      object_type_id: object, api_name: 'landing_pages', label_plural: 'Landing pages', kind: 'native',
      associates_with: [], system_associations: [], activity_types: []
    }] };
    if (sql.includes('from meta.pc_0002')) return { rows: [{
      pc_0002_id: 'html', object_type_id: object, api_name: 'html', label: 'HTML', type: 'text', record_status: 'active', is_base: false, options: {}
    }] };
    return { rows: [] };
  });
  const copied = async (from: { draft_html: string | null; html: string | null }, access?: 'hidden' | 'read_only') => {
    let draft: string | null = null;
    const c = { query: async (sql: string, args: string[]) => {
      if (sql.startsWith('select draft_html')) return { rows: [from] };
      if (sql.startsWith('update crm.pc_0059')) draft = args[1];
      return { rows: [] };
    } } as unknown as Db;
    const p: Principal = {
      keyId: null, name: 'Editor', scopes: new Set(['read', 'write']), userId: 'editor', actor: 'user:editor',
      permissions: {
        objects: new Map([[object, { read: true, create: true, edit: true, delete: false, readAll: true, editAll: true, deleteAll: false }]]),
        propertyAccess: new Map(access ? [['html', access]] : []),
        ownScope: 'own', teamUserIds: [], granted: new Set(), sharingRules: [], knowledgeAccess: 'none'
      }
    };
    await copyPageHtml(c, '00000000aa', '00000000bb', p);
    return draft;
  };
  assert.equal(await copied({ draft_html: null, html: 'live' }, 'hidden'), null);
  assert.equal(await copied({ draft_html: 'draft', html: 'live' }, 'hidden'), 'draft');
  assert.equal(await copied({ draft_html: null, html: 'live' }, 'read_only'), 'live');
  assert.equal(await copied({ draft_html: null, html: 'live' }), 'live');
});
