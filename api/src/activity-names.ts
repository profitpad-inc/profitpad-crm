import type pg from 'pg';
import { quoteIdent } from './db.js';
import { propertyAccess, recordFilter } from './auth.js';
import { onWrite, type CreateContext } from './records.js';
import { cachedObject } from './registry.js';

// Calls and notes logged without a name get a readable one on create, so
// tables, search and the activity stream never fall back to the record id:
// "Call with Rita Tester, Dec 2, 2026" (its contact, else company, the way the
// record page titles an unnamed call), "Call, Dec 2, 2026" when it has neither
// (Meeting for meetings), or a note's first 60 characters (mentions as
// "@Name", Markdown markers removed, see plainNoteText).
// A name given on create, or set later, is kept as it is.

const MAX_NOTE_NAME = 60;

const isBlank = (v: unknown) => v === undefined || v === null || (typeof v === 'string' && v.trim() === '');

// "Dec 2, 2026" in UTC (the server has no workspace time zone to go by)
export function shortDate(d: Date): string {
  return d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric', timeZone: 'UTC' });
}

export function callName(properties: Record<string, unknown>, now: Date, withName: string | null = null): string {
  const type = Array.isArray(properties.call_type) ? properties.call_type[0] : properties.call_type;
  const kind = typeof type === 'string' && /meeting/i.test(type) ? 'Meeting' : 'Call';
  const started = typeof properties.started_at === 'string' ? new Date(properties.started_at) : null;
  const when = started && !Number.isNaN(started.getTime()) ? started : now;
  return withName ? `${kind} with ${withName}, ${shortDate(when)}` : `${kind}, ${shortDate(when)}`;
}

// The simple Markdown a note body may use (the activity stream draws it),
// taken out so the name reads as plain words: mentions "@[Rita](u1)" become
// "@Rita", links keep their text, and heading, list, quote, bold, italic,
// strike and code markers go.
export function plainNoteText(text: string): string {
  return text
    .replace(/@\[([^\]]+)\]\([^)]*\)/g, '@$1')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+[.)])\s+/gm, '')
    .replace(/(\*\*|__|~~)(\S(?:.*?\S)?)\1/g, '$2')
    .replace(/(^|[^\w*])\*(\S(?:.*?\S)?)\*(?!\w)/g, '$1$2')
    .replace(/(^|[^\w])_(\S(?:.*?\S)?)_(?!\w)/g, '$1$2')
    .replace(/`([^`]*)`/g, '$1');
}

// The note's text without markup, cut at a word near 60 characters; null when
// the note has no text yet.
export function noteName(body: unknown): string | null {
  if (typeof body !== 'string') return null;
  const text = plainNoteText(body
    .replace(/<(br|\/p|\/div|\/li|\/h\d)\s*\/?>/gi, '\n')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/g, ' ').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;/g, "'"))
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return null;
  if (text.length <= MAX_NOTE_NAME) return text;
  const cut = text.slice(0, MAX_NOTE_NAME);
  const space = cut.lastIndexOf(' ');
  return (space > MAX_NOTE_NAME / 2 ? cut.slice(0, space) : cut).trimEnd() + '…';
}

// A name is filled in only when the person creating the record may write it
// (a read-only name would refuse the whole create).
function mayWriteName(objectKey: string, create: CreateContext | undefined): boolean {
  const prop = cachedObject(objectKey)?.byName.get('name');
  return !!create && !!prop && propertyAccess(create.principal, prop) === 'full';
}

// The name of the first contact the new call is associated with, else the
// first company; null when there is none (or the registry is not loaded), or
// when the caller may not see the record or its name.
async function callWith(client: pg.PoolClient, { principal, associations }: CreateContext): Promise<string | null> {
  for (const key of ['contacts', 'companies']) {
    const obj = cachedObject(key);
    const name = obj?.byName.get('name');
    if (!obj || !name || propertyAccess(principal, name) === 'hidden') continue;
    if (principal.permissions && !principal.permissions.objects.get(obj.object_type_id)?.read) continue;
    const a = associations.find((x) => cachedObject(x.object)?.object_type_id === obj.object_type_id);
    if (!a) continue;
    const params: unknown[] = [a.id];
    const access = recordFilter(principal, obj, params);
    const { rows } = await client.query<{ name: string | null }>(
      `select nullif(btrim(t.name), '') as name from crm.${quoteIdent(obj.object_type_id)} t
       where t.${quoteIdent(obj.id_column)} = $1 and t.record_status <> 'deleted' and ${access}`, params);
    if (rows[0]?.name) return rows[0].name.slice(0, 80);
  }
  return null;
}

onWrite('calls', async (client, properties, existing, create) => {
  if (existing || !create || !isBlank(properties.name) || !mayWriteName('calls', create)) return properties;
  return { ...properties, name: callName(properties, new Date(), await callWith(client, create)) };
});

onWrite('notes', async (_client, properties, existing, create) => {
  if (existing || !isBlank(properties.name) || !mayWriteName('notes', create)) return properties;
  const name = noteName(properties.body);
  return name ? { ...properties, name } : properties;
});
