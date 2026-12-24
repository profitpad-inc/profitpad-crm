import { createHmac, timingSafeEqual } from 'node:crypto';
import { deriveKey } from './secret-box.js';
import { pool } from './db.js';
import { getObject } from './registry.js';
import { SURVEY_SCALE, type FormDefinition, type SurveyType } from './forms.js';

// Personal survey links (NPS and CSAT forms, migration 0193).
//
// Link token: <contact id>.<form id>.<about>.<HMAC>, where <about> is
// "<object api name>-<record id>" for the record the survey is about (a
// ticket for a CSAT after it closes) or "0". Like unsubscribe tokens
// (email/links.ts) it needs no table and cannot be made up for another
// contact, form or record. Signed with a key derived from
// MASTER_ENCRYPTION_KEY (secret-box.ts); without one there are no personal
// links, and surveys ask for an email like any form.
//
// Edit token: after a one-click score, the page may add the comment and the
// other answers to the same submission for 24 hours:
// <submission id>.<expires, unix seconds>.<HMAC>.

const ID = /^[0-9a-f]{10}$/;
const ABOUT = /^([a-z][a-z0-9_]{0,62})-([0-9a-f]{10})$/;
export const EDIT_HOURS = 24;

export interface SurveyLinkClaims {
  contactId: string;
  formId: string;
  about: { object: string; id: string } | null;
}

function sign(purpose: string, payload: string): string | null {
  const k = deriveKey(purpose);
  return k ? createHmac('sha256', k).update(payload).digest('base64url').slice(0, 24) : null;
}

function same(got: string, want: string | null): boolean {
  return !!want && got.length === want.length && timingSafeEqual(Buffer.from(got), Buffer.from(want));
}

export function surveyToken(contactId: string, formId: string, about?: { object: string; id: string } | null): string | null {
  if (!ID.test(contactId) || !ID.test(formId)) return null;
  const a = about ? `${about.object}-${about.id}` : '0';
  if (a !== '0' && !ABOUT.test(a)) return null;
  const payload = `${contactId}.${formId}.${a}`;
  const m = sign('survey-link', payload);
  return m ? `${payload}.${m}` : null;
}

export function readSurveyToken(token: unknown): SurveyLinkClaims | null {
  if (typeof token !== 'string' || token.length > 200) return null;
  const parts = token.split('.');
  if (parts.length !== 4) return null;
  const [contactId, formId, a, got] = parts;
  if (!ID.test(contactId) || !ID.test(formId)) return null;
  const about = a === '0' ? null : ABOUT.exec(a);
  if (a !== '0' && !about) return null;
  if (!same(got, sign('survey-link', `${contactId}.${formId}.${a}`))) return null;
  return { contactId, formId, about: about ? { object: about[1], id: about[2] } : null };
}

export function editToken(submissionId: string, now = Date.now()): string | null {
  const expires = Math.floor(now / 1000) + EDIT_HOURS * 3600;
  const m = sign('survey-edit', `${submissionId}.${expires}`);
  return m ? `${submissionId}.${expires}.${m}` : null;
}

export function readEditToken(token: unknown, now = Date.now()): string | null {
  if (typeof token !== 'string' || token.length > 100) return null;
  const parts = token.split('.');
  if (parts.length !== 3) return null;
  const [id, expires, got] = parts;
  if (!ID.test(id) || !/^\d{1,12}$/.test(expires) || Number(expires) * 1000 < now) return null;
  return same(got, sign('survey-edit', `${id}.${expires}`)) ? id : null;
}

const uiBase = () => (process.env.UI_URL ?? '').replace(/\/$/, '');

// The survey page for this contact (and score, for the buttons in an email).
export function surveyUrl(formKey: string, token: string, score?: number): string | null {
  if (!uiBase()) return null;
  return `${uiBase()}/p/form/#${encodeURIComponent(formKey)}?t=${encodeURIComponent(token)}${score === undefined ? '' : `&score=${score}`}`;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

// A row of score links for an email: one click opens the survey with that
// score already sent. Table markup and inline styles, which mail apps keep.
export function scoreButtonsHtml(
  urlFor: (score: number) => string | null, type: SurveyType, opts: { color?: string; lowLabel?: string; highLabel?: string } = {}
): string | null {
  const { min, max } = SURVEY_SCALE[type];
  const color = /^#[0-9a-fA-F]{3,8}$/.test(opts.color ?? '') ? opts.color! : '#1f6feb';
  const cells: string[] = [];
  for (let n = min; n <= max; n++) {
    const url = urlFor(n);
    if (!url) return null;
    cells.push(
      `<td style="padding:2px"><a href="${esc(url)}" style="display:inline-block;min-width:28px;padding:8px 4px;border:1px solid ${color};border-radius:6px;color:${color};text-decoration:none;text-align:center;font:600 15px/1 Arial,sans-serif">${n}</a></td>`
    );
  }
  const ends = opts.lowLabel || opts.highLabel
    ? `<tr><td colspan="${Math.ceil(cells.length / 2)}" style="padding-top:4px;font:12px Arial,sans-serif;color:#666;text-align:left">${esc(opts.lowLabel ?? '')}</td><td colspan="${Math.floor(cells.length / 2)}" style="padding-top:4px;font:12px Arial,sans-serif;color:#666;text-align:right">${esc(opts.highLabel ?? '')}</td></tr>`
    : '';
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr>${cells.join('')}</tr>${ends}</table>`;
}

// ---- links for senders (campaigns, automations, manual emails) ----------------

export interface SurveyFormRow {
  id: string;
  key: string; // public key or page address
  name: string | null;
  published: boolean;
  definition: FormDefinition | null;
  survey: SurveyType | null;
}

// A survey form by id or page address.
export async function findSurveyForm(idOrKey: string): Promise<SurveyFormRow | null> {
  const { rows } = await pool.query(
    `select pc_0052_id as id, slug as key, name, status[1] = 'published' as published, definition
     from crm.pc_0052 where record_status = 'active' and (pc_0052_id = $1 or lower(slug) = lower($1))
     order by pc_0052_id = $1 desc limit 1`,
    [idOrKey]
  );
  const r = rows[0];
  if (!r) return null;
  let definition: FormDefinition | null = null;
  try {
    definition = r.definition ? JSON.parse(r.definition) : null;
  } catch {
    definition = null;
  }
  const t = definition?.survey?.type;
  return { id: r.id, key: r.key, name: r.name, published: r.published, definition, survey: t === 'csat' || t === 'nps' ? t : null };
}

// When the contact last answered a survey of this type, if inside the window.
export async function answeredWithin(contactId: string, type: SurveyType, days: number): Promise<string | null> {
  if (days <= 0) return null;
  const { rows } = await pool.query(
    `select max(s.submitted_at) as at from crm.associations_both a
     join crm.pc_0053 s on s.pc_0053_id = a.other_record_id and s.record_status = 'active'
     where a.object_type_id = 'pc_0010' and a.record_id = $1 and a.other_object_type_id = 'pc_0053'
       and s.survey_type = array[$2] and s.score is not null and s.submitted_at > now() - make_interval(days => $3)`,
    [contactId, type, days]
  );
  return rows[0]?.at ? new Date(rows[0].at).toISOString() : null;
}

export interface SurveyLink {
  url: string;
  buttons_html: string;
  // false: the contact answered a survey of this type inside the form's
  // re-survey window, so the link would only show a thank-you
  due: boolean;
  answered_at: string | null;
}

// The personal link for one contact. Throws plain Errors with a message for
// the caller to show.
export async function surveyLinkFor(
  form: SurveyFormRow, contactId: string, about?: { object: string; id: string } | null, color?: string
): Promise<SurveyLink> {
  if (!form.survey || !form.definition) throw new Error(`form "${form.name ?? form.id}" is not a CSAT or NPS survey`);
  if (!form.key) throw new Error(`form "${form.name ?? form.id}" has no public link yet: create one on the form's page`);
  if (about) {
    const obj = await getObject(about.object).catch(() => null);
    if (!obj) throw new Error(`unknown object "${about.object}" for what the survey is about`);
    about = { object: obj.api_name, id: about.id };
  }
  const token = surveyToken(contactId, form.id, about);
  if (!token) throw new Error('personal survey links need MASTER_ENCRYPTION_KEY to be set on the server');
  const url = surveyUrl(form.key, token);
  const score = form.definition.fields.find((f) => f.name === 'score');
  const buttons = scoreButtonsHtml((n) => surveyUrl(form.key, token, n), form.survey, { color, lowLabel: score?.low_label, highLabel: score?.high_label });
  if (!url || !buttons) throw new Error('personal survey links need UI_URL to be set on the server');
  const answered = await answeredWithin(contactId, form.survey, form.definition.survey?.resurvey_days ?? 0);
  return { url, buttons_html: buttons, due: !answered, answered_at: answered };
}

// ---- Liquid: {{ survey.<form>.url }}, {{ survey.<form>.buttons }}, {{ survey.<form>.due }}

// <form> is the form's page address: survey.nps_2026.url, or
// survey["nps-2026"].url when it has hyphens. Only the forms a template names
// are looked up and signed.
const SURVEY_REF = /\bsurvey(?:\.([A-Za-z0-9_]+)|\[\s*["']([^"'\]]{1,80})["']\s*\])/g;

export function surveyRefs(...sources: (string | null | undefined)[]): string[] {
  const out = new Set<string>();
  for (const src of sources) {
    for (const m of (src ?? '').matchAll(SURVEY_REF)) out.add(m[1] ?? m[2]);
  }
  return [...out];
}

export interface SurveyLiquid {
  // the `survey` value for the Liquid data
  data: Record<string, { url: string; buttons: string; due: boolean }>;
  // puts the button HTML in place of its markers once Liquid has run (Liquid
  // escapes every output, so the buttons go in afterwards)
  finish: (html: string) => string;
}

const marker = (i: number) => `PCRMSURVEYBUTTONS${i}X`;

// The survey fields for one recipient. contactId null (a preview or a test
// sent to staff): plain links to the survey, which ask for an email, so a
// click in a test never answers for the contact. Throws a plain Error naming
// a form that is not a survey or has no link.
export async function surveyLiquid(
  sources: (string | null | undefined)[], contactId: string | null, about: { object: string; id: string } | null,
  color: string | undefined, cache: Map<string, SurveyFormRow | null> = new Map()
): Promise<SurveyLiquid> {
  const refs = surveyRefs(...sources);
  const data: SurveyLiquid['data'] = {};
  const buttons: string[] = [];
  for (const ref of refs) {
    if (!cache.has(ref)) cache.set(ref, await findSurveyForm(ref));
    const form = cache.get(ref)!;
    if (!form) throw new Error(`survey "${ref}": no form has that page address or key`);
    if (!form.survey || !form.definition) throw new Error(`survey "${ref}": form "${form.name ?? form.id}" is not a CSAT or NPS survey`);
    let link: { url: string; buttons_html: string; due: boolean };
    if (contactId) {
      link = await surveyLinkFor(form, contactId, about, color);
    } else {
      const url = uiBase() && form.key ? `${uiBase()}/p/form/#${encodeURIComponent(form.key)}` : '';
      const score = form.definition.fields.find((f) => f.name === 'score');
      const html = scoreButtonsHtml((n) => (url ? `${url}?score=${n}` : '#'), form.survey, { color, lowLabel: score?.low_label, highLabel: score?.high_label });
      link = { url, buttons_html: html ?? '', due: true };
    }
    buttons.push(link.buttons_html);
    data[ref] = { url: link.url, buttons: marker(buttons.length - 1), due: link.due };
  }
  return {
    data,
    finish: (html) => buttons.reduce((out, b, i) => out.split(marker(i)).join(b), html)
  };
}

// The theme's main color, for the score buttons.
export async function themePrimary(): Promise<string | undefined> {
  const { rows } = await pool.query("select value ->> 'primary' as primary from ui.settings where key = 'theme'");
  return rows[0]?.primary ?? undefined;
}

// Manual emails (email templates in the composer) are not Liquid: their
// {{ survey.<form>.url }} and {{ survey.<form>.buttons }} tags are filled here.
const SURVEY_TAG = /\{\{\s*survey(?:\.([A-Za-z0-9_]+)|\[\s*["']([^"'\]]{1,80})["']\s*\])\.(url|buttons)\s*\}\}/g;
export function fillSurveyTags(text: string, s: SurveyLiquid): string {
  return s.finish(text.replace(SURVEY_TAG, (all, a: string | undefined, b: string | undefined, what: 'url' | 'buttons') => {
    const d = s.data[a ?? b ?? ''];
    return d ? d[what] : all;
  }));
}

// Texts: {{ survey.<form>.url }} becomes this contact's personal link when the
// text is sent or scheduled. Score buttons only work in emails.
export async function fillSurveyLinks(text: string, contactId: string): Promise<string> {
  const links = new Map<string, string>();
  for (const m of text.matchAll(SURVEY_TAG)) {
    const ref = m[1] ?? m[2]!;
    if (m[3] !== 'url') throw new Error(`survey "${ref}": score buttons only work in emails. Use {{ survey.${ref}.url }} in a text`);
    if (links.has(ref)) continue;
    const form = await findSurveyForm(ref);
    if (!form) throw new Error(`survey "${ref}": no form has that page address or key`);
    if (!form.published) throw new Error(`survey "${ref}": publish the form first`);
    links.set(ref, (await surveyLinkFor(form, contactId)).url);
  }
  return links.size ? text.replace(SURVEY_TAG, (_all, a: string | undefined, b: string | undefined) => links.get(a ?? b ?? '')!) : text;
}

// For an email written from a record: the contact the survey link is for
// (the record itself, or its first associated contact) and what it is about.
export async function surveyTarget(object: string | undefined, recordId: string | undefined): Promise<{ contactId: string | null; about: { object: string; id: string } | null }> {
  if (!object || !recordId) return { contactId: null, about: null };
  const obj = await getObject(object).catch(() => null);
  if (!obj) return { contactId: null, about: null };
  if (obj.api_name === 'contacts') return { contactId: recordId, about: null };
  const { rows } = await pool.query(
    `select c.pc_0010_id as id from crm.associations_both a join crm.pc_0010 c on c.pc_0010_id = a.other_record_id and c.record_status = 'active'
     where a.object_type_id = $1 and a.record_id = $2 and a.other_object_type_id = 'pc_0010' order by c.created_at limit 1`,
    [obj.object_type_id, recordId]
  );
  return { contactId: rows[0]?.id ?? null, about: { object: obj.api_name, id: recordId } };
}
