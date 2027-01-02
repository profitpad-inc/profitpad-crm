import { crc32, inflateRawSync } from 'node:zlib';

// Reads back a workbook xlsx-stream.ts wrote, for tests: through the zip's
// index, as Excel does, checking each file's size and checksum.
export function unzip(b: Buffer): Map<string, string> {
  const end = b.length - 22;
  if (b.readUInt32LE(end) !== 0x06054b50) throw new Error('no end of the zip');
  const files = new Map<string, string>();
  let at = b.readUInt32LE(end + 16);
  for (let i = 0; i < b.readUInt16LE(end + 10); i++) {
    if (b.readUInt32LE(at) !== 0x02014b50) throw new Error('bad index');
    const [crc, packed, size, name, start] = [b.readUInt32LE(at + 16), b.readUInt32LE(at + 20), b.readUInt32LE(at + 24), b.readUInt16LE(at + 28), b.readUInt32LE(at + 42)];
    if (b.readUInt32LE(start) !== 0x04034b50) throw new Error('bad header');
    const data = start + 30 + b.readUInt16LE(start + 26) + b.readUInt16LE(start + 28);
    const raw = inflateRawSync(b.subarray(data, data + packed));
    if (raw.length !== size || crc32(raw) !== crc) throw new Error('damaged file');
    files.set(b.toString('utf8', at + 46, at + 46 + name), raw.toString());
    at += 46 + name;
  }
  if (at !== end) throw new Error('the index has another length');
  return files;
}

const plain = (s: string) => s.replace(/&#13;/g, '\r').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');

// styles: 1 a date, 2 a date and time
export function readSheet(b: Buffer): { rows: unknown[][]; styles: number[][]; files: Map<string, string> } {
  const files = unzip(b);
  const rows: unknown[][] = [];
  const styles: number[][] = [];
  for (const [, row] of files.get('xl/worksheets/sheet1.xml')!.matchAll(/<row>(.*?)<\/row>/gs)) {
    const cells = [...row.matchAll(/<c\/>|<c(?: s="(\d)")?><v>(.*?)<\/v><\/c>|<c t="inlineStr"><is><t xml:space="preserve">(.*?)<\/t><\/is><\/c>/gs)];
    rows.push(cells.map((c) => (c[2] !== undefined ? Number(c[2]) : c[3] !== undefined ? plain(c[3]) : null)));
    styles.push(cells.map((c) => Number(c[1] ?? 0)));
  }
  return { rows, styles, files };
}
