import { crc32, createDeflateRaw, deflateRawSync } from 'node:zlib';

// Writes an Excel workbook (one sheet) row by row, so a large one never has to
// fit in memory. An .xlsx is a zip of XML files: the small ones come first,
// then the sheet, packed while its rows arrive.

export interface SheetColumn { label: string; type: string }

export const MAX_SHEET_ROWS = 1_048_575; // and the heading row
// Excel calls a file with a longer cell damaged
export const MAX_CELL_TEXT = 32_767;
const MAX_ZIP = 0xffffffff;
const DAY = 86_400_000;
const EPOCH = Date.UTC(1899, 11, 30);

const NOT_XML = /[\u0000-\u0008\u000b\u000c\u000e-\u001f\ufffe\uffff]/g;
const esc = (s: string) => s.replace(NOT_XML, '').replace(/[&<>"\r]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', '\r': '&#13;' })[c]!)
  // Excel reads _x0041_ as the letter A
  .replace(/_(?=x[0-9A-Fa-f]{4}_)/g, '_x005F_');

const textCell = (v: unknown) => {
  let s = typeof v === 'object' ? JSON.stringify(v) : String(v);
  if (s.length > MAX_CELL_TEXT) s = s.slice(0, MAX_CELL_TEXT);
  return `<c t="inlineStr"><is><t xml:space="preserve">${esc(s)}</t></is></c>`;
};
const numberCell = (n: number, style = 0) => `<c${style ? ` s="${style}"` : ''}><v>${n}</v></c>`;

// How far a time zone is from UTC at a moment. Kept per quarter of an hour: no
// zone changes in between, and asking Intl for every cell is slow.
export function zoneOffset(zone: string): (ms: number) => number {
  const format = new Intl.DateTimeFormat('en-US', { timeZone: zone, hourCycle: 'h23', year: 'numeric', month: 'numeric', day: 'numeric', hour: 'numeric', minute: 'numeric', second: 'numeric', era: 'short' });
  const known = new Map<number, number>();
  return (ms) => {
    const at = Math.floor(ms / 900_000);
    let offset = known.get(at);
    if (offset === undefined) {
      const start = at * 900_000;
      const p = Object.fromEntries(format.formatToParts(start).map((x) => [x.type, x.value]));
      offset = p.era === 'BC' ? 0 : Date.UTC(+p.year, +p.month - 1, +p.day, +p.hour, +p.minute, +p.second) - start;
      if (known.size > 50_000) known.clear();
      known.set(at, offset);
    }
    return offset;
  };
}

// Numbers as numbers, dates and times (in the reader's time zone) as Excel dates
function cellOf(type: string, v: unknown, offset: (ms: number) => number): string {
  if (v === null || v === undefined) return '<c/>';
  if (type === 'number') {
    const n = typeof v === 'string' && !v.trim() ? NaN : Number(v);
    if (Number.isFinite(n)) return numberCell(n);
  } else if (type === 'date') {
    const m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(v));
    const serial = m ? (Date.UTC(+m[1], +m[2] - 1, +m[3]) - EPOCH) / DAY : -1;
    if (serial >= 1) return numberCell(serial, 1);
  } else if (type === 'datetime') {
    const ms = (v instanceof Date ? v : new Date(String(v))).getTime();
    const serial = Number.isNaN(ms) ? -1 : (Math.floor(ms / 1000) * 1000 + offset(ms) - EPOCH) / DAY;
    if (serial >= 1) return numberCell(serial, 2);
  }
  return textCell(v instanceof Date ? v.toISOString() : v);
}

const XML = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>\n';
const MAIN = 'http://schemas.openxmlformats.org/spreadsheetml/2006/main';
const REL = 'http://schemas.openxmlformats.org/officeDocument/2006/relationships';
const PKG = 'http://schemas.openxmlformats.org/package/2006';
const SHEET = 'application/vnd.openxmlformats-officedocument.spreadsheetml';

const parts = (sheetName: string): [string, string][] => [
  ['[Content_Types].xml', `<Types xmlns="${PKG}/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="${SHEET}.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="${SHEET}.styles+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="${SHEET}.worksheet+xml"/></Types>`],
  ['_rels/.rels', `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/officeDocument" Target="xl/workbook.xml"/></Relationships>`],
  ['xl/workbook.xml', `<workbook xmlns="${MAIN}" xmlns:r="${REL}"><sheets><sheet name="${esc(sheetName)}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
  ['xl/_rels/workbook.xml.rels', `<Relationships xmlns="${PKG}/relationships"><Relationship Id="rId1" Type="${REL}/worksheet" Target="worksheets/sheet1.xml"/><Relationship Id="rId2" Type="${REL}/styles" Target="styles.xml"/></Relationships>`],
  ['xl/styles.xml', `<styleSheet xmlns="${MAIN}"><numFmts count="2"><numFmt numFmtId="164" formatCode="yyyy\\-mm\\-dd"/><numFmt numFmtId="165" formatCode="yyyy\\-mm\\-dd\\ hh:mm"/></numFmts><fonts count="1"><font><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="3"><xf numFmtId="0" fontId="0" fillId="0" borderId="0" xfId="0"/><xf numFmtId="164" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/><xf numFmtId="165" fontId="0" fillId="0" borderId="0" xfId="0" applyNumberFormat="1"/></cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`]
];

const sheetTitle = (name: string) => name.replace(/[\\/?*[\]:]/g, ' ').slice(0, 31).replace(/^'+|'+$/g, '').trim() || 'Records';

interface Entry { name: Buffer; flags: number; crc: number; packed: number; size: number; at: number }
// The fields a file's header and its line in the zip's index share
function fields(e: Entry, head: boolean): Buffer {
  const b = Buffer.alloc(26);
  b.writeUInt16LE(20, 0);
  b.writeUInt16LE(e.flags, 2);
  b.writeUInt16LE(8, 4); // deflate
  b.writeUInt16LE(0, 6);
  b.writeUInt16LE(0x21, 8); // 1980-01-01
  // a file packed as it goes has its sizes after it instead (flag 8)
  if (!head || !(e.flags & 8)) {
    b.writeUInt32LE(e.crc, 10);
    b.writeUInt32LE(e.packed, 14);
    b.writeUInt32LE(e.size, 18);
  }
  b.writeUInt16LE(e.name.length, 22);
  return b;
}
const signed = (signature: number, ...rest: Buffer[]) => {
  const s = Buffer.alloc(4);
  s.writeUInt32LE(signature, 0);
  return Buffer.concat([s, ...rest]);
};

// pages: the rows, a page at a time. Each row has one value per column.
export async function* xlsxStream(columns: SheetColumn[], pages: AsyncIterable<unknown[][]>, opts: { sheetName: string; timeZone: string }): AsyncGenerator<Buffer> {
  const offset = zoneOffset(opts.timeZone);
  const entries: Entry[] = [];
  let at = 0;
  const count = (b: Buffer) => {
    at += b.length;
    if (at > MAX_ZIP) throw new Error('the workbook is over 4 GB');
    return b;
  };
  for (const [name, xml] of parts(sheetTitle(opts.sheetName))) {
    const raw = Buffer.from(XML + xml);
    const packed = deflateRawSync(raw);
    const e: Entry = { name: Buffer.from(name), flags: 0x800, crc: crc32(raw), packed: packed.length, size: raw.length, at };
    entries.push(e);
    yield count(Buffer.concat([signed(0x04034b50, fields(e, true), e.name), packed]));
  }

  const sheet: Entry = { name: Buffer.from('xl/worksheets/sheet1.xml'), flags: 0x808, crc: 0, packed: 0, size: 0, at };
  entries.push(sheet);
  yield count(signed(0x04034b50, fields(sheet, true), sheet.name));
  // the fastest level: the file is a little larger, and made in a fraction of the time
  const zip = createDeflateRaw({ level: 1 });
  let out: Buffer[] = [];
  zip.on('data', (d: Buffer) => out.push(d));
  const take = () => {
    const b = Buffer.concat(out);
    out = [];
    sheet.packed += b.length;
    return count(b);
  };
  const add = async (xml: string) => {
    const raw = Buffer.from(xml);
    sheet.crc = crc32(raw, sheet.crc);
    sheet.size += raw.length;
    if (sheet.size > MAX_ZIP) throw new Error('the sheet is over 4 GB');
    await new Promise<void>((resolve, reject) => zip.write(raw, (err) => (err ? reject(err) : resolve())));
  };
  try {
    const widths = columns.map((c, i) => `<col min="${i + 1}" max="${i + 1}" width="${Math.min(40, Math.max(c.type === 'datetime' ? 16 : 10, c.label.length + 2))}" customWidth="1"/>`).join('');
    await add(`${XML}<worksheet xmlns="${MAIN}"><cols>${widths}</cols><sheetData><row>${columns.map((c) => textCell(c.label)).join('')}</row>`);
    for await (const rows of pages) {
      await add(rows.map((r) => `<row>${columns.map((c, i) => cellOf(c.type, r[i], offset)).join('')}</row>`).join(''));
      if (out.length) yield take();
    }
    await add('</sheetData></worksheet>');
    await new Promise<void>((resolve, reject) => { zip.once('end', resolve); zip.once('error', reject); zip.end(); });
    yield take();
  } finally {
    zip.destroy();
  }

  const sizes = Buffer.alloc(12);
  sizes.writeUInt32LE(sheet.crc, 0);
  sizes.writeUInt32LE(sheet.packed, 4);
  sizes.writeUInt32LE(sheet.size, 8);
  yield count(signed(0x08074b50, sizes));
  const indexAt = at;
  const index = Buffer.concat(entries.map((e) => {
    const made = Buffer.alloc(2);
    made.writeUInt16LE(20, 0);
    const rest = Buffer.alloc(14);
    rest.writeUInt32LE(e.at, 10);
    return signed(0x02014b50, made, fields(e, false), rest.subarray(0, 14), e.name);
  }));
  yield count(index);
  const end = Buffer.alloc(18);
  end.writeUInt16LE(entries.length, 4);
  end.writeUInt16LE(entries.length, 6);
  end.writeUInt32LE(index.length, 8);
  end.writeUInt32LE(indexAt, 12);
  yield count(signed(0x06054b50, end));
}
