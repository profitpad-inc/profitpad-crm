// Reading rows for an import: pasted text, CSV/TSV files and Excel workbooks
// (.xls, .xlsx). The first row of every sheet holds the column headings.
// Excel is read with SheetJS, loaded only when a workbook is picked.

import { unescapeFormula } from './csv-text';

// A date cell from a workbook, kept as its parts so no time zone shifts it.
export interface SheetDate { kind: 'date'; y: number; m: number; d: number; h: number; mi: number; s: number; hasTime: boolean }
export type Cell = string | number | boolean | SheetDate;

export interface Sheet { name: string; headers: string[]; rows: Cell[][] }

export const MAX_IMPORT_ROWS = 10000;
// Every row is filled up to the widest one, so one long row in a small file
// could ask for far more memory than the file has.
const MAX_CELLS = 5_000_000;

export function isSheetDate(c: Cell): c is SheetDate {
  return typeof c === 'object' && c !== null && c.kind === 'date';
}

export function cellText(c: Cell): string {
  if (isSheetDate(c)) {
    const p = (n: number) => String(n).padStart(2, '0');
    const date = `${c.y}-${p(c.m)}-${p(c.d)}`;
    return c.hasTime ? `${date} ${p(c.h)}:${p(c.mi)}${c.s ? `:${p(c.s)}` : ''}` : date;
  }
  return String(c).trim();
}

// RFC 4180: quoted fields may hold the separator, newlines and "" for a quote.
export function parseDelimited(text: string, sep: string): string[][] {
  const src = text.replace(/^﻿/, '');
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quoted) {
      if (ch === '"') {
        if (src[i + 1] === '"') { field += '"'; i++; } else quoted = false;
      } else field += ch;
    } else if (ch === '"' && field === '') {
      quoted = true;
    } else if (ch === sep) {
      row.push(field); field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && src[i + 1] === '\n') i++;
      row.push(field); field = '';
      rows.push(row); row = [];
    } else field += ch;
  }
  if (field !== '' || row.length > 0) { row.push(field); rows.push(row); }
  return rows;
}

// Tabs mean TSV (what a spreadsheet copies); otherwise CSV.
export function sniffSeparator(text: string): string {
  return text.includes('\t') ? '\t' : ',';
}

function blankRow(r: Cell[]): boolean {
  return r.every((c) => cellText(c) === '');
}

// Headings from the first row (blank ones become "Column N"), the rest as
// rows, without blank rows and padded to the heading count.
export function toSheet(name: string, grid: Cell[][]): Sheet {
  const all = grid.filter((r) => !blankRow(r));
  const first = all[0] ?? [];
  // up to the last column with a heading or a value
  let cols = 0;
  for (const r of all) {
    let n = r.length;
    while (n > cols && cellText(r[n - 1] ?? '') === '') n--;
    cols = Math.max(cols, n);
  }
  const headers = Array.from({ length: cols }, (_, i) => cellText(first[i] ?? '') || `Column ${i + 1}`);
  // more rows than an import takes: refused by its count (ImportModal), so not filled up
  if (all.length - 1 > MAX_IMPORT_ROWS) return { name, headers, rows: all.slice(1) };
  if (all.length * cols > MAX_CELLS) throw new Error(`"${name}" is too large: ${cols.toLocaleString()} columns in ${all.length.toLocaleString()} rows. Delete the columns you do not need.`);
  const rows = all.slice(1).map((r) => Array.from({ length: cols }, (_, i) => r[i] ?? ''));
  return { name, headers, rows };
}

// Pasted or CSV text, with the apostrophes our CSV exports add taken off.
function textSheet(name: string, text: string, sep: string): Sheet {
  return toSheet(name, parseDelimited(text, sep).map((r) => r.map(unescapeFormula)));
}

export function parseText(text: string, name = 'Pasted rows'): Sheet {
  return textSheet(name, text, sniffSeparator(text));
}

export async function parseFile(file: File): Promise<Sheet[]> {
  const ext = file.name.toLowerCase().split('.').pop() ?? '';
  if (ext === 'xls' || ext === 'xlsx') return parseWorkbook(await file.arrayBuffer());
  if (ext === 'csv' || ext === 'tsv' || ext === 'txt') {
    const text = await file.text();
    const sep = ext === 'tsv' ? '\t' : ext === 'csv' ? (firstLine(text).includes('\t') && !firstLine(text).includes(',') ? '\t' : ',') : sniffSeparator(text);
    return [textSheet(file.name, text, sep)];
  }
  throw new Error('Pick a .csv, .tsv, .xls or .xlsx file.');
}

function firstLine(text: string): string {
  const i = text.search(/\r|\n/);
  return i < 0 ? text : text.slice(0, i);
}

function cellValue(XLSX: typeof import('xlsx'), cell: { t: string; v?: unknown; z?: string }): Cell {
  if (cell.t === 'n' && typeof cell.v === 'number' && cell.z && XLSX.SSF.is_date(cell.z)) {
    const p = XLSX.SSF.parse_date_code(cell.v);
    if (p) {
      const hasTime = p.H !== 0 || p.M !== 0 || Math.floor(p.S) !== 0;
      return { kind: 'date', y: p.y, m: p.m, d: p.d, h: p.H, mi: p.M, s: Math.floor(p.S), hasTime };
    }
  }
  return cell.t === 'n' || cell.t === 'b' ? cell.v as number | boolean : String(cell.v);
}

async function parseWorkbook(buf: ArrayBuffer): Promise<Sheet[]> {
  const XLSX = await import('xlsx');
  const wb = XLSX.read(buf, { type: 'array', cellNF: true, cellDates: false, dense: false });
  const sheets: Sheet[] = [];
  let tooLarge: Error | null = null;
  for (const name of wb.SheetNames) {
    const ws = wb.Sheets[name];
    if (!ws || !ws['!ref']) continue;
    // only the cells that are there: a nearly empty sheet can say it is a
    // million rows long
    const start = XLSX.utils.decode_range(ws['!ref']).s;
    const byRow = new Map<number, Cell[]>();
    for (const key of Object.keys(ws)) {
      if (key.startsWith('!')) continue;
      const cell = ws[key] as { t: string; v?: unknown; z?: string; w?: string };
      if (cell.v === undefined || cell.v === null || cell.t === 'e') continue;
      const { r, c } = XLSX.utils.decode_cell(key);
      if (c < start.c || r < start.r) continue;
      let row = byRow.get(r);
      if (!row) byRow.set(r, row = []);
      row[c - start.c] = cellValue(XLSX, cell);
    }
    const grid = [...byRow.keys()].sort((x, y) => x - y).map((r) => byRow.get(r)!);
    try {
      const sheet = toSheet(name, grid);
      if (sheet.headers.length > 0) sheets.push(sheet);
    } catch (e) {
      tooLarge = e as Error; // the other sheets can still be picked
    }
  }
  if (sheets.length === 0 && tooLarge) throw tooLarge;
  if (sheets.length === 0) throw new Error('That workbook has no rows.');
  return sheets;
}
