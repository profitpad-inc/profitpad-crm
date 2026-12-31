import { createHash, createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { createReadStream, createWriteStream } from 'node:fs';
import { mkdir, readdir, readFile, rename, rm, stat, truncate } from 'node:fs/promises';
import path from 'node:path';
import { Readable, Transform } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import type pg from 'pg';
import { pool, quoteIdent, withTx, type Db } from './db.js';
import { ApiError, badRequest, notFound } from './errors.js';
import { apiBaseUrl, isSuperAdmin, publicApiUrl, phiFilesFilter, propertyAccess, recordFilter, requireObjectPermission, requireRecentSignIn, requireScope, type AccessMode, type Principal } from './auth.js';
import { getObject, getProperty, getRegistry, type ObjectDef } from './registry.js';
import { STRICT_MODE } from './strict-mode.js';
import { logRecordRead } from './access-log.js';
import { logEvent } from './audit.js';
import { assertAccessible, getRecord, objectForWrite, onFilePropertyWrite } from './records.js';
import { isWritable } from './values.js';

// Files live on this server's disk under FILES_DIR: blobs/<last 2 of id>/<id>
// once complete, uploads/<id>.part while chunks arrive. The file record
// (pc_0050, migration 0025) holds name, type, size and checksum. Bytes never
// pass through the database.
//
// Serving: behind nginx the API only checks access and answers with
// X-Accel-Redirect (FILES_ACCEL_PREFIX), so nginx sends the bytes with
// sendfile, range requests and its open file cache; frequently read files
// stay in the OS page cache. Without nginx (local dev) the API streams them.
// Private files open through signed links that stay the same for an hour, so
// browsers reuse what they already downloaded; public files have a fixed
// link (/files/<public_token>/<name>) cached by browsers for a day.
//
// Files are served from the API's own domain, so only plain media types open
// in the browser (everything else downloads, with a sandbox CSP as a
// backstop) and every response carries nosniff: an uploaded HTML or SVG file
// must never run with the signed-in user's cookies. Media that opens gets a
// strict CSP without sandbox: browsers show it in their own viewers, which
// run no script from the file, and Chromium's video viewer cannot load the
// video inside a sandboxed page.

const FILES_DIR = path.resolve(process.env.FILES_DIR ?? 'data/files');
const ACCEL_PREFIX = process.env.FILES_ACCEL_PREFIX ?? '';
const MAX_FILE_BYTES = Number(process.env.FILES_MAX_BYTES ?? 5 * 1024 ** 3);
export const CHUNK_BYTES = 8 * 1024 * 1024;
const HOUR = 3600;
const UPLOAD_TTL_HOURS = 24;

const INLINE_CSP = "default-src 'none'; img-src 'self' data:; media-src 'self'; style-src 'unsafe-inline'";
const DOWNLOAD_CSP = "sandbox; default-src 'none'";
const INLINE_TYPES = /^(image\/(png|jpeg|gif|webp|avif)|video\/[a-z0-9.+-]+|audio\/[a-z0-9.+-]+|application\/pdf|text\/plain)$/;
const CONTENT_TYPE = /^[a-z0-9][a-z0-9!#$&^_.+-]{0,63}\/[a-z0-9][a-z0-9!#$&^_.+-]{0,126}$/;
const HEX_ID = /^[0-9a-f]{10}$/;

// Signs links to private files. Without FILES_URL_KEY (32 bytes, base64) a
// random key is made at start, so links stop working when the API restarts.
let urlKey: Buffer | null = null;
function signingKey(log?: { warn: (m: string) => void }): Buffer {
  if (urlKey) return urlKey;
  const k = Buffer.from(process.env.FILES_URL_KEY ?? '', 'base64');
  if (k.length === 32) return (urlKey = k);
  log?.warn('FILES_URL_KEY is missing or not 32 bytes of base64; file links stop working when the API restarts');
  return (urlKey = randomBytes(32));
}

const blobKey = (id: string) => `blobs/${id.slice(-2)}/${id}`;
const partPath = (id: string) => path.join(FILES_DIR, 'uploads', `${id}.part`);
const diskPath = (key: string) => path.join(FILES_DIR, key);

interface FileRow {
  id: string;
  name: string | null;
  mime_type: string | null;
  size_bytes: string | null;
  storage_key: string | null;
  checksum: string | null;
  status: string[] | null;
  public_token: string | null;
  record_status: string;
  created_by: string | null;
  created_at: Date;
  contains_phi: string[] | null;
}

const FILE_COLUMNS = `pc_0050_id as id, name, mime_type, size_bytes, storage_key, checksum, status, public_token, record_status, created_by, created_at, contains_phi`;

async function loadFile(db: Db, id: string): Promise<FileRow | null> {
  if (!HEX_ID.test(id)) return null;
  const { rows } = await db.query(`select ${FILE_COLUMNS} from crm.pc_0050 where pc_0050_id = $1 and record_status in ('active', 'archived')`, [id]);
  return rows[0] ?? null;
}

const isReady = (f: FileRow) => f.status?.includes('ready') === true;
export const isPhi = (f: { contains_phi: string[] | null }) => f.contains_phi?.includes('true') === true;

function fileOut(f: FileRow, req: FastifyRequest) {
  return {
    id: f.id,
    name: f.name,
    mime_type: f.mime_type,
    size_bytes: f.size_bytes === null ? null : Number(f.size_bytes),
    status: f.status?.[0] ?? null,
    checksum: f.checksum,
    public_url: f.public_token ? publicUrl(req, f) : null,
    record_status: f.record_status,
    contains_phi: isPhi(f),
    created_at: f.created_at.toISOString()
  };
}

// File names become part of public links; anything unusual becomes a dash.
function safeName(name: string | null): string {
  const s = (name ?? '').normalize('NFKD').replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[-.]+|-+$/g, '').slice(0, 100);
  return s || 'file';
}

const publicUrl = (req: FastifyRequest, f: FileRow) => `${apiBaseUrl(req)}/files/${f.public_token}/${safeName(f.name)}`;

// A public link's path for a file (landing page assets, landing-pages.ts).
export const publicFilePath = (token: string, name: string | null) => `/files/${token}/${safeName(name)}`;

// Turns a file's public link on (same token if already on) for server code
// that already checked the caller may (landing page assets). Returns the token.
export async function makeFilePublic(p: Principal, id: string): Promise<string> {
  const f = await loadFile(pool, id);
  if (!f || !isReady(f) || f.record_status !== 'active') throw new ApiError(409, 'only uploaded, active files can have a public link', 'conflict');
  if (isPhi(f)) throw new ApiError(409, 'files that contain PHI cannot have a public link', 'conflict');
  if (f.public_token) return f.public_token;
  const token = randomBytes(16).toString('base64url');
  await withTx({ principal: p }, (c) => c.query('update crm.pc_0050 set public_token = $2 where pc_0050_id = $1', [id, token]));
  return token;
}

// Which of these files the caller may open (read) or change (edit): through
// the files object itself (own/team records and sharing rules, like any
// record), or through any record they can see whose file property holds it.
// One query per rule for all of them together, not per file.
export async function accessibleFiles(db: Db, p: Principal, ids: string[], mode: Exclude<AccessMode, 'delete'>): Promise<Set<string>> {
  const ok = new Set<string>();
  if (!ids.length) return ok;
  const files = await getObject('files');
  // PHI files: only their own rule (auth.ts phiFilesFilter), never the paths below
  const phiParams: unknown[] = [ids];
  const phiRule = phiFilesFilter(p, phiParams, 't');
  const { rows: phi } = await db.query(
    `select t.pc_0050_id as id, ${phiRule} as ok from crm.pc_0050 t where t.pc_0050_id = any ($1) and coalesce(t.contains_phi, '{}') @> '{true}'`, phiParams);
  for (const f of phi) if (f.ok === true) ok.add(f.id);
  const flagged = new Set(phi.map((f) => f.id as string));
  const rest = ids.filter((id) => !flagged.has(id));
  const left = () => rest.filter((id) => !ok.has(id));
  if (!p.permissions) {
    for (const id of rest) ok.add(id);
    return ok;
  }
  if (rest.length && p.permissions.objects.get(files.object_type_id)?.[mode]) {
    const params: unknown[] = [rest];
    const access = recordFilter(p, files, params, 't', mode);
    const { rows } = await db.query(`select t.pc_0050_id as id from crm.pc_0050 t where t.pc_0050_id = any ($1) and ${access}`, params);
    for (const f of rows) ok.add(f.id);
  }
  const registry = await getRegistry();
  for (const obj of registry.objects) {
    if (obj.record_status !== 'active' || !p.permissions.objects.get(obj.object_type_id)?.[mode]) continue;
    for (const prop of obj.properties) {
      if (prop.type !== 'file' || prop.record_status !== 'active') continue;
      const access = propertyAccess(p, prop);
      if (access === 'hidden' || (mode === 'edit' && access === 'read_only')) continue;
      const asked = left();
      if (!asked.length) return ok;
      const params: unknown[] = [asked];
      const filter = recordFilter(p, obj, params, 't', mode);
      const column = `t.${quoteIdent(prop.api_name)}`;
      const { rows } = await db.query(
        asked.length === 1
          ? `select ($1::text[])[1] as id from crm.${quoteIdent(obj.object_type_id)} t
             where ${column} @> $1::text[] and t.record_status in ('active', 'archived') and ${filter} limit 1`
          : `select distinct f.id from crm.${quoteIdent(obj.object_type_id)} t cross join lateral unnest(${column}) f(id)
             where ${column} && $1::text[] and f.id = any ($1::text[]) and t.record_status in ('active', 'archived') and ${filter}`,
        params
      );
      for (const f of rows) ok.add(f.id);
    }
  }
  return ok;
}

// The files of these that the caller uploaded (unless they hold PHI) or may
// open, by id. The others are left out, as files that do not exist are.
export async function openFiles(db: Db, p: Principal, ids: string[], mode: Exclude<AccessMode, 'delete'> = 'read'): Promise<Map<string, FileRow>> {
  const { rows } = await db.query(`select ${FILE_COLUMNS} from crm.pc_0050 where pc_0050_id = any ($1) and record_status in ('active', 'archived')`, [ids]);
  const found = rows as FileRow[];
  const own = (f: FileRow) => !isPhi(f) && f.created_by === p.actor;
  const ok = await accessibleFiles(db, p, found.filter((f) => !own(f)).map((f) => f.id), mode);
  return new Map(found.filter((f) => own(f) || ok.has(f.id)).map((f) => [f.id, f]));
}

// Files the caller may not open look the same as files that do not exist.
async function fileFor(db: Db, p: Principal, id: string, mode: Exclude<AccessMode, 'delete'> = 'read'): Promise<FileRow> {
  const f = HEX_ID.test(id) ? (await openFiles(db, p, [id], mode)).get(id) : undefined;
  if (!f) throw notFound(`file ${id} not found`);
  return f;
}

// A ready file's bytes, for the caller who uploaded it or may open it (the
// card scanner reads the photo it just uploaded). Small files only.
export async function readFileBytes(db: Db, p: Principal, id: string, maxBytes: number): Promise<{ bytes: Buffer; mime_type: string | null; name: string | null }> {
  const f = await fileFor(db, p, id);
  if (!isReady(f) || !f.storage_key) throw new ApiError(409, 'this file has not finished uploading', 'conflict');
  if (isPhi(f)) await logRecordRead(p, { object_type_id: 'pc_0050' }, f.id, undefined, true);
  if (Number(f.size_bytes) > maxBytes) throw badRequest(`the file is too large here (at most ${Math.floor(maxBytes / 1024 ** 2)} MB)`);
  return { bytes: await readFile(diskPath(f.storage_key)), mime_type: f.mime_type, name: f.name };
}

// A ready file's bytes for a background job whose caller was checked when
// the job was queued (the mailbox sender checks the user's access to each
// attachment as the email is queued). No access check here.
export async function readFileBytesForJob(db: Db, id: string, maxBytes: number): Promise<{ bytes: Buffer; mime_type: string | null; name: string | null }> {
  const f = await loadFile(db, id);
  if (!f || f.record_status !== 'active' || !isReady(f) || !f.storage_key) throw notFound(`file ${id} not found`);
  if (Number(f.size_bytes) > maxBytes) throw badRequest(`the file is too large here (at most ${Math.floor(maxBytes / 1024 ** 2)} MB)`);
  return { bytes: await readFile(diskPath(f.storage_key)), mime_type: f.mime_type, name: f.name };
}

// The real type of a picture or voice note phones can get by text, from its first bytes
// (the type a browser names can be wrong, and Twilio refuses a wrong one).
export function textMediaType(b: Buffer): 'image/jpeg' | 'image/png' | 'image/gif' | 'audio/mpeg' | null {
  if (b.length > 3 && b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) return 'image/jpeg';
  if (b.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (/^GIF8[79]a$/.test(b.subarray(0, 6).toString('latin1'))) return 'image/gif';
  // MP3: its tag, or the start of a layer 3 frame
  const mp3 = b.subarray(0, 3).toString('latin1') === 'ID3' || (b.length > 3 && b[0] === 0xff && (b[1]! & 0xe6) === 0xe2);
  return mp3 ? 'audio/mpeg' : null;
}

// Twilio takes less of anything that is not a picture
const MAX_TEXT_AUDIO_BYTES = 500_000;

// Pictures and voice notes to text to someone (sms/send.ts): files the caller
// may open.
export async function mediaToText(p: Principal, ids: string[], maxBytes: number): Promise<{ id: string; content_type: string; phi: boolean }[]> {
  const out = [];
  let total = 0;
  for (const id of ids) {
    const f = await fileFor(pool, p, id);
    if (!isReady(f) || !f.storage_key || f.record_status !== 'active') throw new ApiError(409, 'An attachment has not finished uploading.', 'conflict');
    total += Number(f.size_bytes);
    if (total > maxBytes) throw badRequest(`The attachments are too large: at most ${Math.round(maxBytes / 1_000_000)} MB together in one text.`);
    const { bytes } = await readFileBytes(pool, p, id, maxBytes);
    const type = textMediaType(bytes);
    if (!type || type !== (f.mime_type === 'image/jpg' ? 'image/jpeg' : f.mime_type)) throw badRequest('Only JPEG, PNG and GIF pictures and MP3 voice notes can be sent.');
    if (type === 'audio/mpeg' && bytes.length > MAX_TEXT_AUDIO_BYTES) throw badRequest('The voice note is too long to send by text.');
    out.push({ id: f.id, content_type: type, phi: isPhi(f) });
  }
  return out;
}

// PDFs go by text as a link: some US and Canadian networks drop a PDF that is
// attached (Twilio's help page on PDFs in MMS). It is the file's public link,
// turned on as the text is sent (makeFilePublic), so the caller needs what
// turning it on needs, and never a PHI file.
const MAX_TEXT_PDF_BYTES = 25_000_000;
export interface PdfToText { id: string; name: string | null }
// attached: it goes as a file of its own instead (WhatsApp and Signal), at most 16 MB.
const MAX_ATTACHED_PDF_BYTES = 16_000_000;
export async function pdfsToText(p: Principal, ids: string[], attached = false): Promise<PdfToText[]> {
  const out: PdfToText[] = [];
  for (const id of ids) {
    const f = await fileFor(pool, p, id);
    if (f.mime_type !== 'application/pdf') continue;
    if (!isReady(f) || !f.storage_key || f.record_status !== 'active') throw new ApiError(409, 'An attachment has not finished uploading.', 'conflict');
    if (!attached) await fileFor(pool, p, id, 'edit');
    if (isPhi(f)) throw new ApiError(409, attached ? 'This PDF is marked as PHI, so it cannot be sent this way.' : 'This PDF is marked as PHI, so it cannot be texted: anyone with the link could open it.', 'conflict');
    const { bytes } = await readFileBytes(pool, p, id, attached ? MAX_ATTACHED_PDF_BYTES : MAX_TEXT_PDF_BYTES);
    if (bytes.subarray(0, 5).toString('latin1') !== '%PDF-') throw badRequest(`${f.name ?? 'This file'} is not a PDF.`);
    out.push({ id: f.id, name: f.name });
  }
  return out;
}

// The words of a text with the links of its PDFs under them
export const withPdfLinks = (body: string, pdfs: { token: string; name: string | null }[]): string =>
  [body, ...pdfs.map((f) => `${publicApiUrl}${publicFilePath(f.token, f.name)}`)].filter(Boolean).join('\n');

// The link Twilio reads such a file from while it takes the text. Null
// when the CRM has no public https address.
const TEXT_LINK_SECONDS = HOUR;
export function textMediaLink(id: string, phi: boolean): string | null {
  if (!publicApiUrl.startsWith('https://')) return null;
  const exp = Math.floor(Date.now() / 1000) + (phi ? PHI_LINK_SECONDS : TEXT_LINK_SECONDS);
  return `${publicApiUrl}/v1/files/${id}/raw?d=0&exp=${exp}&sig=${sign(id, exp, '0')}`;
}

// A picture or voice note in a sent text, for someone who may read that text. Files with
// PHI keep their own rule.
export async function sentMedia(p: Principal, id: string, maxBytes: number): Promise<Buffer | null> {
  const f = await loadFile(pool, id);
  if (!f || !isReady(f) || f.record_status !== 'active') return null;
  return (isPhi(f) ? await readFileBytes(pool, p, id, maxBytes) : await readFileBytesForJob(pool, id, maxBytes)).bytes;
}

// Name, type, size and status of the files the caller can open, in the order
// asked; others are left out (render_view answers a view's getFiles with it).
export async function fileSummaries(db: Db, p: Principal, ids: string[]) {
  const asked = [...new Set(ids)].filter((s) => HEX_ID.test(s)).slice(0, 100);
  const open = await openFiles(db, p, asked);
  return asked.flatMap((id) => open.get(id) ?? []).map((f) => (
    { id: f.id, name: f.name, mime_type: f.mime_type, size_bytes: f.size_bytes === null ? null : Number(f.size_bytes), status: f.status?.[0] ?? null }));
}

// What GET /v1/files/:id/content sends at most: it hands bytes to custom
// views (which cannot load links), so images and documents, not videos.
export const CONTENT_MAX_BYTES = 25 * 1024 ** 2;

onFilePropertyWrite(async (db, p, ids, property) => {
  const open = await openFiles(db, p, ids.filter((id) => HEX_ID.test(id)));
  for (const id of ids) {
    const f = open.get(id);
    if (!f || !isReady(f) || f.record_status !== 'active') throw badRequest(`"${property}": file ${id} not found or not fully uploaded`, { property });
  }
});

// ---- signed links ----------------------------------------------------------

const PHI_LINK_SECONDS = 300;

const sign = (id: string, exp: number, d: string) => createHmac('sha256', signingKey()).update(`${id}:${exp}:${d}`).digest('base64url');

// Expiry rounded up to the next hour boundary, at least an hour away, so the
// link (and the browser's cached copy) stays the same for that hour.
// PHI files get a link that works for five minutes and is never cached.
function signedUrl(req: FastifyRequest, id: string, download: boolean, phi = false): { url: string; expires_at: string } {
  const exp = phi ? Math.floor(Date.now() / 1000) + PHI_LINK_SECONDS : (Math.ceil(Date.now() / 1000 / HOUR) + 1) * HOUR;
  const d = download ? '1' : '0';
  return {
    url: `${apiBaseUrl(req)}/v1/files/${id}/raw?d=${d}&exp=${exp}&sig=${sign(id, exp, d)}`,
    expires_at: new Date(exp * 1000).toISOString()
  };
}

// A signed link that shows an image file inline, for a record card in an AI
// chat (display/cards.ts): the caller already read the record whose file
// property holds it. Lasts a week (rounded to the day, so a card drawn again
// gets the same link) so the chat can still show it later. Null when the file
// is not a ready, active, non-PHI image, or PUBLIC_API_URL is not set (no
// request to take the API's address from).
const IMAGE_LINK_DAYS = 7;
const DAY = 24 * HOUR;
export async function signedImageLink(db: Db, id: string): Promise<string | null> {
  if (!publicApiUrl || STRICT_MODE) return null;
  const f = await loadFile(db, id);
  if (!f || !isReady(f) || f.record_status !== 'active' || isPhi(f) || !f.mime_type || !/^image\/(png|jpeg|gif|webp|avif)$/.test(f.mime_type)) return null;
  const exp = (Math.ceil(Date.now() / 1000 / DAY) + IMAGE_LINK_DAYS) * DAY;
  return `${publicApiUrl}/v1/files/${f.id}/raw?d=0&exp=${exp}&sig=${sign(f.id, exp, '0')}`;
}
function signatureOk(id: string, q: { d?: string; exp?: string; sig?: string }): boolean {
  const exp = Number(q.exp);
  if (!Number.isInteger(exp) || exp * 1000 <= Date.now() || (q.d !== '0' && q.d !== '1') || typeof q.sig !== 'string') return false;
  const want = Buffer.from(sign(id, exp, q.d));
  const got = Buffer.from(q.sig);
  return want.length === got.length && timingSafeEqual(want, got);
}

// ---- sending bytes ---------------------------------------------------------

function disposition(inline: boolean, name: string | null): string {
  const n = name || 'file';
  const ascii = n.replace(/[^\x20-\x7e]|["\\]/g, '_');
  return `${inline ? 'inline' : 'attachment'}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(n)}`;
}

async function sendFile(req: FastifyRequest, reply: FastifyReply, f: FileRow, wantInline: boolean, cacheControl: string) {
  const type = f.mime_type && CONTENT_TYPE.test(f.mime_type) ? f.mime_type : 'application/octet-stream';
  const inline = wantInline && INLINE_TYPES.test(type);
  reply.header('content-type', type);
  reply.header('content-disposition', disposition(inline, f.name));
  reply.header('cache-control', cacheControl);
  reply.header('content-security-policy', inline ? INLINE_CSP : DOWNLOAD_CSP);
  reply.header('cross-origin-resource-policy', 'cross-origin');
  if (ACCEL_PREFIX) {
    reply.header('x-accel-redirect', ACCEL_PREFIX + f.storage_key);
    return reply.send('');
  }
  const file = diskPath(f.storage_key!);
  const size = (await stat(file)).size;
  const etag = `"${(f.checksum ?? '').slice(-16) || size}"`;
  reply.header('etag', etag);
  reply.header('accept-ranges', 'bytes');
  if (req.headers['if-none-match'] === etag) return reply.code(304).send();
  // one byte range (video players seek with these); anything else gets the whole file
  const m = /^bytes=(\d*)-(\d*)$/.exec(String(req.headers.range ?? ''));
  let start = 0;
  let end = size - 1;
  if (m && (m[1] || m[2])) {
    start = m[1] ? Number(m[1]) : Math.max(0, size - Number(m[2]));
    end = m[1] && m[2] ? Math.min(Number(m[2]), size - 1) : size - 1;
    if (start > end || start >= size) {
      reply.header('content-range', `bytes */${size}`);
      return reply.code(416).send();
    }
    reply.code(206).header('content-range', `bytes ${start}-${end}/${size}`);
  }
  reply.header('content-length', String(end - start + 1));
  // an empty stream: Fastify would reset content-length to 0 for no body
  if (req.method === 'HEAD' || size === 0) return reply.send(Readable.from([]));
  return reply.send(createReadStream(file, { start, end }));
}

// Public links are looked up on every request (by their unique index), so one
// that was turned off, or a file marked as PHI, stops working at once.
async function publicFile(token: string): Promise<FileRow | null> {
  const { rows } = await pool.query(
    `select ${FILE_COLUMNS} from crm.pc_0050 where public_token = $1 and record_status = 'active' and status @> '{ready}' and not coalesce(contains_phi, '{}') @> '{true}'`,
    [token]
  );
  return rows[0] ?? null;
}

// ---- uploads ---------------------------------------------------------------

const busy = new Set<string>();

async function partSize(id: string): Promise<number> {
  try {
    return (await stat(partPath(id))).size;
  } catch {
    return 0;
  }
}

// Moves a complete upload into place and marks the file ready.
async function finish(id: string): Promise<string> {
  const part = partPath(id);
  const hash = createHash('sha256');
  await pipeline(createReadStream(part), hash);
  const key = blobKey(id);
  await mkdir(path.dirname(diskPath(key)), { recursive: true });
  await rename(part, diskPath(key));
  const checksum = `sha256:${hash.digest('hex')}`;
  await withTx({ actor: 'system:files' }, (c) =>
    c.query(`update crm.pc_0050 set status = '{ready}', checksum = $2, storage_key = $3 where pc_0050_id = $1`, [id, checksum, key])
  );
  return checksum;
}

// A file made on the server from bytes it already has (attachments fetched
// from a mailbox, mailbox/sync.ts), created as the caller. Returns its id.
export async function saveFileBytes(p: Principal, name: string, contentType: string, bytes: Buffer): Promise<string> {
  if (bytes.length > MAX_FILE_BYTES) throw badRequest(`${name} is larger than ${Math.floor(MAX_FILE_BYTES / 1024 ** 2)} MB`);
  const clean = name.replace(/[\x00-\x1f]/g, ' ').trim().slice(0, 255) || 'attachment';
  const type = CONTENT_TYPE.test(contentType.toLowerCase()) ? contentType.toLowerCase() : 'application/octet-stream';
  const id = await withTx({ principal: p }, async (c) => {
    const { rows } = await c.query(
      `insert into crm.pc_0050 (name, mime_type, size_bytes, status, contains_phi) values ($1, $2, $3, '{uploading}', $4) returning pc_0050_id as id`,
      // Strict mode: files the server saves (email attachments) are PHI
      [clean, type, bytes.length, [STRICT_MODE ? 'true' : 'false']]
    );
    return rows[0].id as string;
  });
  await mkdir(path.dirname(partPath(id)), { recursive: true });
  await pipeline(Readable.from([bytes]), createWriteStream(partPath(id)));
  await finish(id);
  return id;
}

// The same inside the caller's transaction, as its actor: nothing is kept when
// that fails. For a file that must only exist together with what it is for.
export async function saveFileBytesIn(c: pg.PoolClient, name: string, contentType: string, bytes: Buffer): Promise<string> {
  const { rows } = await c.query(
    `insert into crm.pc_0050 (name, mime_type, size_bytes, status, contains_phi) values ($1, $2, $3, '{uploading}', $4) returning pc_0050_id as id`,
    [name, contentType, bytes.length, [STRICT_MODE ? 'true' : 'false']]
  );
  const id = rows[0].id as string;
  const key = blobKey(id);
  await mkdir(path.dirname(diskPath(key)), { recursive: true });
  await pipeline(Readable.from([bytes]), createWriteStream(diskPath(key)));
  await c.query(`update crm.pc_0050 set status = '{ready}', checksum = $2, storage_key = $3 where pc_0050_id = $1`,
    [id, `sha256:${createHash('sha256').update(bytes).digest('hex')}`, key]);
  return id;
}

interface UploadBody {
  name?: unknown;
  size?: unknown;
  content_type?: unknown;
  object?: unknown;
  record_id?: unknown;
  property?: unknown;
  // PHI (migration 0176): flag the file, and associate it with a record
  // (usually the contact it belongs to) as it is made
  contains_phi?: unknown;
  associate_with?: unknown;
}

// If-None-Match: a list, each maybe marked weak (W/) by something in between
export const sameEtag = (asked: string | undefined, etag: string): boolean =>
  (asked ?? '').split(',').some((t) => t.trim().replace(/^W\//, '') === etag);

export async function fileRoutes(app: FastifyInstance) {
  signingKey(app.log);
  await mkdir(path.join(FILES_DIR, 'uploads'), { recursive: true });
  await mkdir(path.join(FILES_DIR, 'blobs'), { recursive: true });

  // chunks arrive as a stream, written straight to disk
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => done(null, payload));

  // Starts an upload. With object/record_id/property the caller needs edit
  // access to that record's file property (and the property must have room);
  // otherwise Create on files. The file is attached afterwards with a normal
  // record update once it is ready.
  app.post<{ Body: UploadBody }>('/v1/files/uploads', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const b = req.body ?? {};
    if (typeof b.name !== 'string' || b.name.trim() === '' || b.name.length > 255 || /[\x00-\x1f]/.test(b.name)) {
      throw badRequest('name must be the file name, 1 to 255 characters');
    }
    if (!Number.isInteger(b.size) || (b.size as number) < 0) throw badRequest('size must be the file size in bytes');
    const size = b.size as number;
    if (size > MAX_FILE_BYTES) throw badRequest(`files can be at most ${Math.floor(MAX_FILE_BYTES / 1024 ** 2)} MB`);
    const contentType = typeof b.content_type === 'string' && CONTENT_TYPE.test(b.content_type.toLowerCase())
      ? b.content_type.toLowerCase() : 'application/octet-stream';
    if (b.contains_phi !== undefined && typeof b.contains_phi !== 'boolean') throw badRequest('contains_phi must be true or false');
    // Strict mode: new files are PHI unless the uploader says otherwise
    const phi = typeof b.contains_phi === 'boolean' ? b.contains_phi : STRICT_MODE;
    let associateWith: { obj: ObjectDef; id: string } | null = null;
    if (b.associate_with !== undefined) {
      const a = b.associate_with as { object?: unknown; id?: unknown } | null;
      if (!a || typeof a.object !== 'string' || typeof a.id !== 'string') throw badRequest('associate_with must be {object, id}');
      const obj = await objectForWrite(a.object);
      // reading the record is enough to attach a file to it, as for any association
      const rec = await getRecord(pool, obj, p, a.id, ['name']);
      associateWith = { obj, id: rec.id };
    }

    if (b.object !== undefined || b.record_id !== undefined || b.property !== undefined) {
      if (typeof b.object !== 'string' || typeof b.record_id !== 'string' || typeof b.property !== 'string') {
        throw badRequest('object, record_id and property go together');
      }
      const obj = await objectForWrite(b.object);
      requireObjectPermission(p, obj, 'edit');
      const prop = getProperty(obj, b.property);
      if (!prop || prop.type !== 'file' || !isWritable(prop) || propertyAccess(p, prop) !== 'full') {
        throw badRequest(`"${b.property}" is not a file property you can change`);
      }
      const record = await getRecord(pool, obj, p, b.record_id, [prop.api_name]);
      await assertAccessible(pool, obj, p, [record.id], 'edit');
      const current = (record.properties[prop.api_name] as string[] | null) ?? [];
      const max = prop.options.max_files;
      if (typeof max === 'number' && current.length >= max) throw badRequest(`${prop.label} already has ${max} ${max === 1 ? 'file' : 'files'}`);
    } else {
      requireObjectPermission(p, await getObject('files'), 'create');
    }

    const id = await withTx({ principal: p }, async (c) => {
      const { rows } = await c.query(
        `insert into crm.pc_0050 (name, mime_type, size_bytes, status, contains_phi) values ($1, $2, $3, '{uploading}', $4) returning pc_0050_id as id`,
        [b.name, contentType, size, [phi ? 'true' : 'false']]
      );
      const fileId = rows[0].id as string;
      if (associateWith) await c.query('select meta.associate($1, $2, $3, $4)', ['files', fileId, associateWith.obj.api_name, associateWith.id]);
      return fileId;
    });
    if (size === 0) {
      await mkdir(path.dirname(partPath(id)), { recursive: true });
      await rm(partPath(id), { force: true });
      await pipeline(async function* () {}, createWriteStream(partPath(id)));
      await finish(id);
    }
    reply.code(201);
    return { ...fileOut((await loadFile(pool, id))!, req), received: 0, chunk_bytes: CHUNK_BYTES };
  });

  // How much of an upload has arrived, to resume after a dropped connection.
  app.get<{ Params: { id: string } }>('/v1/files/:id/upload', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const f = await loadFile(pool, req.params.id);
    if (!f || f.created_by !== p.actor) throw notFound(`upload ${req.params.id} not found`);
    const size = Number(f.size_bytes);
    return { id: f.id, size_bytes: size, received: isReady(f) ? size : await partSize(f.id), status: f.status?.[0] ?? null, chunk_bytes: CHUNK_BYTES };
  });

  // One chunk (at most CHUNK_BYTES) at ?offset=, which must be where the
  // upload stands. Only the uploader may send chunks. The last chunk
  // completes the file.
  app.put<{ Params: { id: string }; Querystring: { offset?: string } }>('/v1/files/:id/content', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const id = req.params.id;
    const f = await loadFile(pool, id);
    if (!f || f.created_by !== p.actor) throw notFound(`upload ${id} not found`);
    if (isReady(f)) throw new ApiError(409, 'this file is already uploaded', 'conflict');
    const body = req.body as Readable | undefined;
    if (!body || typeof (body as Readable).pipe !== 'function') throw badRequest('send the chunk as application/octet-stream');
    if (busy.has(id)) throw new ApiError(409, 'another chunk of this file is still arriving', 'conflict');
    busy.add(id);
    try {
      const size = Number(f.size_bytes);
      const have = await partSize(id);
      const offset = Number(req.query.offset ?? 0);
      if (offset !== have) throw new ApiError(409, `the upload is at byte ${have}; send the chunk at offset ${have}`, 'conflict', { received: have });
      const limit = Math.min(CHUNK_BYTES, size - have);
      let written = 0;
      const counter = new Transform({
        transform(chunk: Buffer, _enc, cb) {
          written += chunk.length;
          cb(written > limit ? badRequest(`a chunk may be at most ${limit} bytes here (file size ${size}, ${have} received)`) : null, chunk);
        }
      });
      await mkdir(path.dirname(partPath(id)), { recursive: true });
      try {
        await pipeline(body, counter, createWriteStream(partPath(id), { flags: 'a' }));
      } catch (err) {
        // keep the part file at a chunk boundary so the upload can resume
        await truncate(partPath(id), have).catch(() => undefined);
        throw err;
      }
      const received = have + written;
      if (received === size) await finish(id);
      return { id, size_bytes: size, received, status: received === size ? 'ready' : 'uploading' };
    } finally {
      busy.delete(id);
    }
  });

  // Name, type, size and links of up to 100 files the caller can open
  // (?ids=a,b); others are left out.
  app.get<{ Querystring: { ids?: string } }>('/v1/files', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const ids = [...new Set((req.query.ids ?? '').split(',').map((s) => s.trim()).filter((s) => HEX_ID.test(s)))];
    if (ids.length === 0 || ids.length > 100) throw badRequest('ids must list 1 to 100 file ids');
    const open = await openFiles(pool, p, ids);
    return { results: ids.flatMap((id) => open.get(id) ?? []).map((f) => fileOut(f, req)) };
  });

  // A signed link to open (or, with ?download=1, download) the file. Valid
  // for one to two hours; the same link is handed out for the whole hour.
  app.get<{ Params: { id: string }; Querystring: { download?: string } }>('/v1/files/:id/url', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const f = await fileFor(pool, p, req.params.id);
    if (!isReady(f)) throw new ApiError(409, 'this file has not finished uploading', 'conflict');
    if (isPhi(f)) await logRecordRead(p, { object_type_id: 'pc_0050' }, f.id, req, true);
    return { ...signedUrl(req, f.id, req.query.download === '1' || req.query.download === 'true', isPhi(f)), public_url: f.public_token ? publicUrl(req, f) : null };
  });

  // The bytes for a signed-in caller who may open the file, read by script
  // (the CRM page hands them to custom views, whose frame cannot load links).
  // Streamed by the API itself, so the CORS headers stay on the answer, and
  // always as a download: it is data for a script, never a page to show.
  app.get<{ Params: { id: string } }>('/v1/files/:id/content', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const f = await fileFor(pool, p, req.params.id);
    if (!isReady(f) || !f.storage_key || f.record_status !== 'active') throw new ApiError(409, 'this file has not finished uploading', 'conflict');
    if (Number(f.size_bytes) > CONTENT_MAX_BYTES) {
      throw badRequest(`this file is too large to read here (at most ${CONTENT_MAX_BYTES / 1024 ** 2} MB); open it instead`);
    }
    if (isPhi(f)) await logRecordRead(p, { object_type_id: 'pc_0050' }, f.id, req, true);
    const type = f.mime_type && CONTENT_TYPE.test(f.mime_type) ? f.mime_type : 'application/octet-stream';
    reply.header('content-type', type);
    reply.header('content-disposition', disposition(false, f.name));
    reply.header('content-security-policy', DOWNLOAD_CSP);
    reply.header('cache-control', isPhi(f) ? 'no-store' : 'private, no-cache');
    // A file's bytes never change. The browser keeps its copy but asks every
    // time, so access is checked (above) before it hears that the copy is
    // still good. PHI files are never kept.
    if (!isPhi(f) && f.checksum) {
      const etag = `"${f.checksum.replace(/^sha256:/, '')}"`;
      reply.header('etag', etag);
      if (sameEtag(req.headers['if-none-match'], etag)) return reply.code(304).send();
    }
    reply.header('content-length', String((await stat(diskPath(f.storage_key))).size));
    return reply.send(createReadStream(diskPath(f.storage_key)));
  });

  // The bytes, for a signed link (no sign-in: the signature is the permission).
  const raw = async (req: FastifyRequest<{ Params: { id: string }; Querystring: { d?: string; exp?: string; sig?: string } }>, reply: FastifyReply) => {
    if (!signatureOk(req.params.id, req.query)) throw new ApiError(403, 'this file link is invalid or has expired', 'forbidden');
    const f = await loadFile(pool, req.params.id);
    if (!f || !isReady(f) || f.record_status !== 'active') throw notFound('file not found');
    const maxAge = Math.max(0, Number(req.query.exp) - Math.floor(Date.now() / 1000));
    return sendFile(req, reply, f, req.query.d === '0', isPhi(f) ? 'no-store' : `private, max-age=${maxAge}`);
  };
  app.get('/v1/files/:id/raw', raw);

  // Turns the public link on (same link if already on) or off. Needs edit
  // access to the file, or to be its uploader.
  app.post<{ Params: { id: string } }>('/v1/files/:id/public', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const f = await fileFor(pool, p, req.params.id, 'edit');
    if (!isReady(f) || f.record_status !== 'active') throw new ApiError(409, 'only uploaded, active files can have a public link', 'conflict');
    if (isPhi(f)) throw new ApiError(409, 'files that contain PHI cannot have a public link', 'conflict');
    if (!f.public_token) {
      f.public_token = randomBytes(16).toString('base64url');
      await withTx({ principal: p }, (c) => c.query('update crm.pc_0050 set public_token = $2 where pc_0050_id = $1', [f.id, f.public_token]));
    }
    return fileOut(f, req);
  });

  app.delete<{ Params: { id: string } }>('/v1/files/:id/public', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const f = await fileFor(pool, p, req.params.id, 'edit');
    if (f.public_token) {
      await withTx({ principal: p }, (c) => c.query('update crm.pc_0050 set public_token = null where pc_0050_id = $1', [f.id]));
    }
    f.public_token = null;
    return fileOut(f, req);
  });

  // Marks a file as PHI or not (migration 0176). Marking needs edit access
  // and turns the public link off. Unmarking needs edit access under the PHI
  // rule itself (only people who may open it as PHI can say it is not), and
  // is written to the security log.
  app.put<{ Params: { id: string }; Body: { contains_phi?: unknown } }>('/v1/files/:id/phi', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const want = req.body?.contains_phi;
    if (typeof want !== 'boolean') throw badRequest('contains_phi must be true or false');
    const f = await fileFor(pool, p, req.params.id, 'edit');
    if (isPhi(f) === want) return fileOut(f, req);
    await withTx({ principal: p }, (c) => c.query(
      `update crm.pc_0050 set contains_phi = $2, public_token = case when $3 then null else public_token end where pc_0050_id = $1`,
      [f.id, [want ? 'true' : 'false'], want]
    ));
    await logEvent(req, 'file.phi_changed', { target: { type: 'file', id: f.id }, details: { contains_phi: want } });
    return fileOut((await loadFile(pool, f.id))!, req);
  });

  // Marks many files as PHI at once, for files that were in the CRM before
  // PHI files existed or were uploaded as not PHI (migration 0176). Only
  // marking: unmarking stays one file at a time (PUT /v1/files/{id}/phi).
  //   {"ids": [...]}   up to 500 files the caller may edit
  //   {"all": true}    every active and archived file not marked yet; Super
  //                    Admins only (Settings > Security)
  app.post<{ Body: { ids?: unknown; all?: unknown } }>('/v1/files/phi', async (req) => {
    const p = req.principal!;
    requireScope(p, 'write');
    const b = req.body ?? {};
    let ids: string[];
    if (b.all === true) {
      if (p.oauth || !isSuperAdmin(p)) throw new ApiError(403, 'only Super Admins can mark every file as PHI', 'forbidden');
      requireRecentSignIn(p);
      const { rows } = await pool.query(
        `select pc_0050_id as id from crm.pc_0050 where record_status in ('active', 'archived') and not coalesce(contains_phi, '{}') @> '{true}'`
      );
      ids = rows.map((r) => r.id);
    } else if (Array.isArray(b.ids) && b.ids.length > 0 && b.ids.length <= 500 && b.ids.every((x) => typeof x === 'string')) {
      ids = [...new Set(b.ids as string[])];
      for (const id of ids) await fileFor(pool, p, id, 'edit');
    } else {
      throw badRequest('give ids (1 to 500 file ids) or all: true');
    }
    if (!ids.length) return { marked: 0 };
    const { rows: done } = await withTx({ principal: p }, (c) => c.query(
      `update crm.pc_0050 set contains_phi = '{true}', public_token = null
       where pc_0050_id = any ($1) and not coalesce(contains_phi, '{}') @> '{true}'
       returning pc_0050_id as id`,
      [ids]
    ));
    await logEvent(req, 'file.phi_changed', {
      target: { type: 'file', id: b.all === true ? 'all' : done.length === 1 ? done[0].id : 'many' },
      details: { contains_phi: true, count: done.length, ids: done.length <= 50 ? done.map((r) => r.id) : undefined }
    });
    return { marked: done.length };
  });

  // Public links: anyone with the link. The name part is only for people
  // reading the link; the token alone finds the file.
  const pub = async (req: FastifyRequest<{ Params: { token: string; name: string } }>, reply: FastifyReply) => {
    const f = /^[A-Za-z0-9_-]{22}$/.test(req.params.token) ? await publicFile(req.params.token) : null;
    if (!f) throw notFound('file not found');
    return sendFile(req, reply, f, true, 'public, max-age=86400');
  };
  app.get('/files/:token/:name', pub);
}

// ---- cleanup ---------------------------------------------------------------

// Drops uploads abandoned for a day (record and partial bytes), and the bytes
// of files deleted for good (meta.delete_record clears storage_key, so the
// file id in the path is what links bytes to a record).
async function sweep(): Promise<void> {
  const { rows: stale } = await pool.query(
    `select pc_0050_id as id from crm.pc_0050
     where status @> '{uploading}' and record_status <> 'deleted' and row_created_at < now() - make_interval(hours => $1)`,
    [UPLOAD_TTL_HOURS]
  );
  for (const { id } of stale) {
    await withTx({ actor: 'system:files', source: 'cleanup' }, (c) => c.query('select meta.delete_record($1, $2)', ['files', id]));
    await rm(partPath(id), { force: true });
  }

  const onDisk: { id: string; file: string }[] = [];
  for (const dir of await readdir(path.join(FILES_DIR, 'blobs')).catch(() => [] as string[])) {
    for (const name of await readdir(path.join(FILES_DIR, 'blobs', dir)).catch(() => [] as string[])) {
      if (HEX_ID.test(name)) onDisk.push({ id: name, file: path.join(FILES_DIR, 'blobs', dir, name) });
    }
  }
  for (const name of await readdir(path.join(FILES_DIR, 'uploads')).catch(() => [] as string[])) {
    const id = name.replace(/\.part$/, '');
    if (HEX_ID.test(id)) onDisk.push({ id, file: path.join(FILES_DIR, 'uploads', name) });
  }
  for (let i = 0; i < onDisk.length; i += 1000) {
    const batch = onDisk.slice(i, i + 1000);
    const { rows } = await pool.query(`select pc_0050_id as id from crm.pc_0050 where pc_0050_id = any ($1) and record_status <> 'deleted'`, [batch.map((b) => b.id)]);
    const live = new Set(rows.map((r) => r.id as string));
    for (const b of batch) if (!live.has(b.id) && !busy.has(b.id)) await rm(b.file, { force: true });
  }
}

export function startFileSweeper(log: { error: (o: unknown, m: string) => void }) {
  const run = () => sweep().catch((err) => log.error(err, 'file cleanup failed'));
  const first = setTimeout(run, 60_000);
  const every = setInterval(run, HOUR * 1000);
  return () => {
    clearTimeout(first);
    clearInterval(every);
  };
}
