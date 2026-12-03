import type { FastifyInstance } from 'fastify';
import { pool } from './db.js';
import { badRequest, forbidden, notFound } from './errors.js';
import { requireScope, type Principal } from './auth.js';
import { isAdmin } from './routes/ui.js';

// Keyboard shortcuts people add themselves (migration 0191, Settings >
// Keyboard shortcuts). Each opens a place: a CRM path (/objects/deals,
// /view/#pipeline, a record) or a web address, which opens in a new tab.
//
// Keys are Alt (Option on a Mac), optionally with Shift, and one letter or
// digit ("alt+d", "alt+shift+d"), or two letters or digits pressed in turn
// ("g c"). A shortcut is the owner's own unless shared; only Super Admins add
// or change shared ones. A personal shortcut with a shared one's keys
// replaces it for its owner.

export const KEYS_RE = /^(alt\+(shift\+)?[a-z0-9]|[a-z0-9] [a-z0-9])$/;
// Alt+D, Alt+E and Alt+F belong to the browser on Windows and Linux
export const BROWSER_KEYS = new Set(['alt+d', 'alt+e', 'alt+f']);

interface ShortcutRow {
  id: string;
  keys: string;
  label: string;
  target: string;
  shared: boolean;
  owner_user_id: string | null;
  owner_name?: string | null;
  created_at: Date;
  updated_at: Date;
}

const isOwner = (p: Principal, s: ShortcutRow) => s.owner_user_id !== null && s.owner_user_id === p.userId;
const canSee = (p: Principal, s: ShortcutRow) => s.shared || isOwner(p, s);
// a personal one: its owner; a shared one: Super Admins
const canEdit = (p: Principal, s: ShortcutRow) => (s.shared ? isAdmin(p) : isOwner(p, s));

function shortcutOut(s: ShortcutRow, p: Principal) {
  return {
    id: String(s.id),
    keys: s.keys,
    label: s.label,
    target: s.target,
    shared: s.shared,
    added_by: s.owner_user_id ? { id: s.owner_user_id, name: s.owner_name ?? null } : null,
    can_edit: canEdit(p, s),
    created_at: s.created_at,
    updated_at: s.updated_at
  };
}

const SELECT_SHORTCUTS = `select s.*, coalesce(nullif(btrim(u.name), ''), nullif(btrim(concat_ws(' ', u.first_name, u.last_name)), ''), u.email -> 0 ->> 'value') as owner_name
  from ui.keyboard_shortcuts s left join crm.pc_0000 u on u.pc_0000_id = s.owner_user_id`;

// "Alt+Shift+D" or "G C" as typed into the API: lowercase, single spaces
export function normalizeKeys(raw: string): string {
  return raw.trim().toLowerCase().replace(/\s*\+\s*/g, '+').replace(/\s+/g, ' ').replace(/^option\+/, 'alt+');
}

// A CRM path (one leading /, not //) or an http(s) web address.
export function validTarget(t: string): boolean {
  if (t.length > 2000 || /\s/.test(t)) return false;
  if (t.startsWith('/')) return !t.startsWith('//') && !t.startsWith('/\\');
  try {
    const u = new URL(t);
    return (u.protocol === 'https:' || u.protocol === 'http:') && !!u.hostname;
  } catch {
    return false;
  }
}

function cleanInput(raw: { keys?: unknown; label?: unknown; target?: unknown; shared?: unknown }, partial: boolean) {
  const out: { keys?: string; label?: string; target?: string; shared?: boolean } = {};
  if (raw.shared !== undefined) {
    if (typeof raw.shared !== 'boolean') throw badRequest('shared must be true or false', { property: 'shared' });
    out.shared = raw.shared;
  }
  if (raw.keys !== undefined || !partial) {
    if (typeof raw.keys !== 'string') throw badRequest('keys is required', { property: 'keys' });
    const k = normalizeKeys(raw.keys);
    if (!KEYS_RE.test(k)) {
      throw badRequest('Use Alt (Option on a Mac) and a letter or digit, with Shift if you like ("alt+d", "alt+shift+d"), or two letters or digits pressed one after the other ("g c").', { property: 'keys' });
    }
    if (BROWSER_KEYS.has(k)) throw badRequest(`${k} belongs to the browser on Windows and Linux; pick another.`, { property: 'keys' });
    out.keys = k;
  }
  if (raw.label !== undefined || !partial) {
    if (typeof raw.label !== 'string' || !raw.label.trim() || raw.label.trim().length > 100) throw badRequest('label is required (up to 100 characters)', { property: 'label' });
    out.label = raw.label.trim();
  }
  if (raw.target !== undefined || !partial) {
    if (typeof raw.target !== 'string' || !validTarget(raw.target.trim())) {
      throw badRequest('target must be a CRM page starting with / (like /objects/deals) or a web address starting with https://', { property: 'target' });
    }
    out.target = raw.target.trim();
  }
  return out;
}

const uniqueTaken = (err: unknown) => (err as { code?: string }).code === '23505';
const keysTaken = (keys: string | undefined, shared: boolean) =>
  badRequest(`${keys} is already used by ${shared ? 'a shared shortcut' : 'one of your shortcuts'}`, { property: 'keys' });

async function loadShortcut(id: string): Promise<ShortcutRow> {
  if (!/^\d{1,18}$/.test(id)) throw notFound('shortcut not found');
  const { rows } = await pool.query(`${SELECT_SHORTCUTS} where s.id = $1`, [id]);
  if (!rows[0]) throw notFound('shortcut not found');
  return rows[0];
}

async function visibleShortcut(p: Principal, id: string): Promise<ShortcutRow> {
  const s = await loadShortcut(id);
  if (!canSee(p, s)) throw notFound('shortcut not found');
  return s;
}

function requireEdit(p: Principal, s: ShortcutRow): void {
  if (!canEdit(p, s)) throw forbidden(s.shared ? 'only a Super Admin can change a shared shortcut' : 'only the person who added this shortcut can change it');
}

export async function keyboardShortcutRoutes(app: FastifyInstance) {
  // The caller's shortcuts: the shared ones and their own, theirs first.
  app.get('/v1/keyboard-shortcuts', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const { rows } = await pool.query(
      `${SELECT_SHORTCUTS} where s.shared or s.owner_user_id = $1
       order by s.shared, s.keys, s.id`,
      [p.userId]
    );
    return { results: rows.map((s: ShortcutRow) => shortcutOut(s, p)) };
  });

  // shared defaults to false; only Super Admins share.
  app.post<{ Body: { keys?: unknown; label?: unknown; target?: unknown; shared?: unknown } }>('/v1/keyboard-shortcuts', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const v = cleanInput(req.body ?? {}, false);
    const shared = v.shared ?? !p.userId;
    if (shared && !isAdmin(p)) throw forbidden('only a Super Admin can share a shortcut with everyone');
    if (!shared && !p.userId) throw badRequest('personal shortcuts need a signed-in user; set shared to true', { property: 'shared' });
    try {
      const { rows } = await pool.query(
        `insert into ui.keyboard_shortcuts (keys, label, target, shared, owner_user_id, created_by, updated_by)
         values ($1, $2, $3, $4, $5, $6, $6) returning id`,
        [v.keys, v.label, v.target, shared, p.userId ?? null, p.actor]
      );
      reply.code(201);
      return shortcutOut(await loadShortcut(String(rows[0].id)), p);
    } catch (err) {
      if (uniqueTaken(err)) throw keysTaken(v.keys, shared);
      throw err;
    }
  });

  app.patch<{ Params: { id: string }; Body: { keys?: unknown; label?: unknown; target?: unknown; shared?: unknown } }>('/v1/keyboard-shortcuts/:id', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const s = await visibleShortcut(p, req.params.id);
    requireEdit(p, s);
    const v = cleanInput(req.body ?? {}, true);
    if (v.shared !== undefined && v.shared !== s.shared) {
      // sharing needs a Super Admin; taking one back needs someone to own it
      if (!isAdmin(p)) throw forbidden('only a Super Admin can share a shortcut with everyone');
      if (!v.shared && !isOwner(p, s)) throw forbidden('only the person who added this shortcut can keep it for themself');
    }
    try {
      await pool.query(
        `update ui.keyboard_shortcuts set keys = coalesce($2, keys), label = coalesce($3, label), target = coalesce($4, target),
           shared = coalesce($5, shared), updated_at = now(), updated_by = $6
         where id = $1`,
        [s.id, v.keys ?? null, v.label ?? null, v.target ?? null, v.shared ?? null, p.actor]
      );
      return shortcutOut(await loadShortcut(String(s.id)), p);
    } catch (err) {
      if (uniqueTaken(err)) throw keysTaken(v.keys ?? s.keys, v.shared ?? s.shared);
      throw err;
    }
  });

  app.delete<{ Params: { id: string } }>('/v1/keyboard-shortcuts/:id', async (req, reply) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const s = await visibleShortcut(p, req.params.id);
    requireEdit(p, s);
    await pool.query('delete from ui.keyboard_shortcuts where id = $1', [s.id]);
    reply.code(204);
  });
}
