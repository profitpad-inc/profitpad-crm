import type pg from 'pg';
import { pool } from './db.js';
import { getObject } from './registry.js';
import { readSurveyToken, answeredWithin, type SurveyLinkClaims } from './survey-links.js';
import { cleanAnswers, scoreGroup, summarize, surveyColumns, type FormDefinition, type SurveyType } from './forms.js';
import { updateRecord } from './records.js';
import type { Principal } from './auth.js';

// NPS and CSAT surveys (migration 0193): the personal link on the public
// form, and the numbers on a survey's Results card.

// ---- personal links on the public form ----------------------------------------

export interface PersonalSurvey {
  claims: SurveyLinkClaims;
  firstName: string | null;
  // set when the contact answered a survey of this type inside the form's
  // re-survey window: the page shows only a thank-you
  answeredAt: string | null;
  // the record the survey is about, when it still exists
  about: { object: string; id: string } | null;
}

// The personal link's contact, checked against this form. Null when there is
// no token, it is not valid, it is for another form, or the contact is gone
// (the form then works like any form, asking for an email).
export async function personalSurvey(form: { id: string; definition: FormDefinition }, token: unknown): Promise<PersonalSurvey | null> {
  if (!form.definition.survey || token === undefined || token === null || token === '') return null;
  const claims = readSurveyToken(token);
  if (!claims || claims.formId !== form.id) return null;
  // a merged contact's answers go to the record it was merged into
  const { rows } = await pool.query(
    `select coalesce(w.pc_0010_id, c.pc_0010_id) as id, coalesce(w.first_name, c.first_name) as first_name
     from crm.pc_0010 c left join crm.pc_0010 w on w.pc_0010_id = c.merged_into_id and w.record_status = 'active'
     where c.pc_0010_id = $1 and (c.record_status = 'active' or w.pc_0010_id is not null)`,
    [claims.contactId]
  );
  if (!rows[0]) return null;
  claims.contactId = rows[0].id;
  let about: PersonalSurvey['about'] = null;
  if (claims.about) {
    const obj = await getObject(claims.about.object).catch(() => null);
    if (obj) {
      const { rows: found } = await pool.query(
        `select 1 from crm.${obj.object_type_id} where ${obj.id_column} = $1 and record_status = 'active'`,
        [claims.about.id]
      );
      if (found.length) about = { object: obj.api_name, id: claims.about.id };
    }
  }
  const answeredAt = await answeredWithin(claims.contactId, form.definition.survey.type, form.definition.survey.resurvey_days);
  return { claims, firstName: rows[0].first_name ?? null, answeredAt, about };
}

// Fields a personal link skips: the contact Email (the link names the contact).
export function personalSkip(def: FormDefinition): Set<string> {
  return new Set(def.fields.filter((f) => f.property?.object === 'contacts' && f.property.name === 'email').map((f) => f.name));
}

// After a one-click score the page adds the other answers to the same
// submission (survey-links.ts edit tokens). The new answers are checked
// together with the stored ones, then the submission is updated.
export async function updateSurveySubmission(
  client: pg.PoolClient, principal: Principal, form: { id: string; definition: FormDefinition }, submissionId: string, input: unknown
): Promise<boolean> {
  const { rows } = await client.query(
    `select submission_values from crm.pc_0053 where pc_0053_id = $1 and form_id = $2 and record_status = 'active' for update`,
    [submissionId, form.id]
  );
  if (!rows[0]) return false;
  let stored: Record<string, unknown> = {};
  try {
    stored = JSON.parse(rows[0].submission_values ?? '{}');
  } catch {
    stored = {};
  }
  const given = input && typeof input === 'object' && !Array.isArray(input) ? (input as Record<string, unknown>) : {};
  const skip = personalSkip(form.definition);
  const merged: Record<string, unknown> = {};
  for (const f of form.definition.fields) {
    if (f.hidden || skip.has(f.name)) continue;
    const v = f.name in given ? given[f.name] : stored[f.name];
    if (v !== undefined) merged[f.name] = v;
  }
  const values = cleanAnswers(form.definition, merged, skip);
  const submissions = await getObject('form_submissions');
  await updateRecord(client, submissions, principal, submissionId, {
    submission_values: JSON.stringify(values),
    summary: JSON.stringify(summarize(form.definition, values)),
    ...surveyColumns(form.definition, values)
  });
  return true;
}

// ---- results ------------------------------------------------------------------

export const PERIODS = { '30d': 30, '90d': 90, '12m': 365, all: null } as const;
export type Period = keyof typeof PERIODS;

export interface SurveyResults {
  type: SurveyType;
  period: Period;
  responses: number;
  // NPS: promoters % minus detractors %, -100 to 100. CSAT: satisfied %.
  score: number | null;
  average: number | null;
  groups: { group: string; count: number; percent: number }[];
  distribution: { score: number; count: number }[];
  // the last 12 months, oldest first
  trend: { month: string; responses: number; score: number | null }[];
  comments: { submission_id: string; submitted_at: string; score: number; group: string; comment: string; contact: { id: string; name: string | null } | null }[];
}

const GROUPS: Record<SurveyType, string[]> = { nps: ['promoter', 'passive', 'detractor'], csat: ['satisfied', 'neutral', 'dissatisfied'] };

// The headline number for a set of scores.
export function headline(type: SurveyType, scores: number[]): number | null {
  if (!scores.length) return null;
  if (type === 'nps') {
    const promoters = scores.filter((s) => s >= 9).length;
    const detractors = scores.filter((s) => s <= 6).length;
    return Math.round(((promoters - detractors) / scores.length) * 100);
  }
  return Math.round((scores.filter((s) => s >= 4).length / scores.length) * 100);
}

// Results from score rows (also used by the tests).
export function summarizeScores(
  type: SurveyType, period: Period, rows: { score: number; submitted_at: Date | string }[], now = new Date()
): Omit<SurveyResults, 'comments'> {
  const scores = rows.map((r) => r.score);
  const count = (g: string) => scores.filter((s) => scoreGroup(type, s) === g).length;
  const { min, max } = type === 'nps' ? { min: 0, max: 10 } : { min: 1, max: 5 };
  const months: SurveyResults['trend'] = [];
  for (let i = 11; i >= 0; i--) {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - i, 1));
    const month = d.toISOString().slice(0, 7);
    const inMonth = rows.filter((r) => new Date(r.submitted_at).toISOString().slice(0, 7) === month).map((r) => r.score);
    months.push({ month, responses: inMonth.length, score: headline(type, inMonth) });
  }
  return {
    type,
    period,
    responses: scores.length,
    score: headline(type, scores),
    average: scores.length ? Math.round((scores.reduce((a, b) => a + b, 0) / scores.length) * 10) / 10 : null,
    groups: GROUPS[type].map((group) => ({ group, count: count(group), percent: scores.length ? Math.round((count(group) / scores.length) * 100) : 0 })),
    distribution: Array.from({ length: max - min + 1 }, (_, i) => ({ score: min + i, count: scores.filter((s) => s === min + i).length })),
    trend: months
  };
}

// A survey form's results. The trend always covers the last 12 months; the
// rest follows the period.
export async function surveyResults(db: pg.Pool | pg.PoolClient, formId: string, type: SurveyType, period: Period): Promise<SurveyResults> {
  const days = PERIODS[period];
  const since = days === null ? null : new Date(Date.now() - days * 86_400_000).toISOString();
  const yearAgo = new Date(Date.now() - 366 * 86_400_000).toISOString();
  const { rows } = await db.query<{ score: number; submitted_at: Date }>(
    `select score::int as score, submitted_at from crm.pc_0053
     where form_id = $1 and record_status = 'active' and score is not null and survey_type = array[$2]
       and submitted_at >= least(coalesce($3::timestamptz, '-infinity'), $4::timestamptz)`,
    [formId, type, since, yearAgo]
  );
  const inPeriod = since ? rows.filter((r) => new Date(r.submitted_at) >= new Date(since)) : rows;
  const base = summarizeScores(type, period, inPeriod);
  base.trend = summarizeScores(type, period, rows).trend;
  const { rows: comments } = await db.query(
    `select s.pc_0053_id as submission_id, s.submitted_at, s.score::int as score, s.score_group[1] as group, s.comment,
            c.pc_0010_id as contact_id, c.name as contact_name
     from crm.pc_0053 s
     left join lateral (
       select c.pc_0010_id, c.name from crm.associations_both a join crm.pc_0010 c on c.pc_0010_id = a.other_record_id and c.record_status = 'active'
       where a.object_type_id = 'pc_0053' and a.record_id = s.pc_0053_id and a.other_object_type_id = 'pc_0010' limit 1
     ) c on true
     where s.form_id = $1 and s.record_status = 'active' and s.score is not null and s.survey_type = array[$2]
       and nullif(btrim(s.comment), '') is not null and ($3::timestamptz is null or s.submitted_at >= $3)
     order by s.submitted_at desc limit 10`,
    [formId, type, since]
  );
  return {
    ...base,
    comments: comments.map((c) => ({
      submission_id: c.submission_id,
      submitted_at: new Date(c.submitted_at).toISOString(),
      score: c.score,
      group: c.group,
      comment: c.comment,
      contact: c.contact_id ? { id: c.contact_id, name: c.contact_name } : null
    }))
  };
}
