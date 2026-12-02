import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32, inflateRawSync } from 'node:zlib';
import { zip } from './zip.js';

// Reads the entries back from the central directory.
function read(buf: Buffer): Map<string, Buffer> {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  assert.ok(end >= 0, 'end of central directory');
  const count = buf.readUInt16LE(end + 10);
  let at = buf.readUInt32LE(end + 16);
  const out = new Map<string, Buffer>();
  for (let i = 0; i < count; i++) {
    assert.equal(buf.readUInt32LE(at), 0x02014b50);
    const method = buf.readUInt16LE(at + 10);
    const crc = buf.readUInt32LE(at + 16);
    const size = buf.readUInt32LE(at + 20);
    const nameLen = buf.readUInt16LE(at + 28);
    const offset = buf.readUInt32LE(at + 42);
    const name = buf.subarray(at + 46, at + 46 + nameLen).toString('utf8');
    const localNameLen = buf.readUInt16LE(offset + 26);
    const body = buf.subarray(offset + 30 + localNameLen, offset + 30 + localNameLen + size);
    const data = method === 8 ? inflateRawSync(body) : Buffer.from(body);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    out.set(name, data);
    at += 46 + nameLen;
  }
  return out;
}

test('zip writes entries that read back, deflated or stored', () => {
  const text = Buffer.from('hello '.repeat(500), 'utf8');
  const random = Buffer.from(Array.from({ length: 300 }, (_, i) => (i * 7919) % 251));
  const buf = zip([
    { name: 'data.json', data: text },
    { name: 'files/0000000001-café.bin', data: random },
    { name: 'empty.txt', data: Buffer.alloc(0) }
  ]);
  const back = read(buf);
  assert.deepEqual([...back.keys()], ['data.json', 'files/0000000001-café.bin', 'empty.txt']);
  assert.ok(back.get('data.json')!.equals(text));
  assert.ok(back.get('files/0000000001-café.bin')!.equals(random));
  assert.equal(back.get('empty.txt')!.length, 0);
});

test('zip output passes unzip -t where unzip exists', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'pcrm-zip-'));
  try {
    const file = join(dir, 'a.zip');
    writeFileSync(file, zip([{ name: 'a.txt', data: Buffer.from('abc') }, { name: 'b/c.txt', data: Buffer.from('x'.repeat(2000)) }]));
    try {
      execFileSync('unzip', ['-tq', file], { stdio: 'pipe' });
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === 'ENOENT') return t.skip('no unzip here');
      throw err;
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
