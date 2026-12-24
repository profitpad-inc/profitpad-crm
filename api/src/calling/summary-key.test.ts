import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pool } from '../db.js';

process.env.MASTER_ENCRYPTION_KEY = Buffer.alloc(32, 7).toString('base64');
const { seal } = await import('../secret-box.js');
const { summaryKey } = await import('./summary-key.js');

let connections: unknown[] = [];
let scanner: unknown[] = [];
(pool as unknown as { query: (sql: string) => Promise<{ rows: unknown[] }> }).query = async (sql) => ({
  rows: /automation_connections/.test(sql) ? connections : /card_scan_settings/.test(sql) ? scanner : []
});

test("summaries use a connection's key first, else the card scanner's", async () => {
  assert.equal(await summaryKey(), null);
  scanner = [{ reader: 'claude', anthropic_key: seal('test-key'), key_hint: '-key' }];
  assert.deepEqual(await summaryKey(), { from: 'card_scanner', type: 'anthropic', key: 'test-key' });
  connections = [{ name: 'gemini', type: 'gemini' }];
  assert.deepEqual(await summaryKey(), { from: 'connection', name: 'gemini', type: 'gemini' });
  connections = [];
  scanner = [{ reader: 'tesseract', anthropic_key: null, key_hint: null }];
  assert.equal(await summaryKey(), null);
});
