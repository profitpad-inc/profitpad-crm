import type { FastifyInstance } from 'fastify';
import { pool } from '../db.js';
import { badRequest, notFound } from '../errors.js';
import { recordFilter, requireObjectPermission, requireScope } from '../auth.js';
import { getObject } from '../registry.js';
import { assertAccessible } from '../records.js';
import { findSurveyForm, surveyLinkFor, themePrimary } from '../survey-links.js';
import { PERIODS, surveyResults, type Period } from '../surveys.js';

// NPS and CSAT surveys for signed-in staff, automations and views
// (src/surveys.ts, src/survey-links.ts).
export async function surveyRoutes(app: FastifyInstance) {
  // The published CSAT and NPS forms the caller may read, for picking one to send.
  app.get('/v1/surveys', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const forms = await getObject('forms');
    requireObjectPermission(p, forms, 'read');
    const params: unknown[] = [];
    const { rows } = await pool.query(
      `select t.pc_0052_id as id, t.name, t.definition from crm.pc_0052 t
       where t.record_status = 'active' and t.status[1] = 'published' and nullif(t.slug, '') is not null
         and t.definition like '%"survey"%' and ${recordFilter(p, forms, params, 't')} order by lower(t.name), t.pc_0052_id`,
      params
    );
    const typeOf = (definition: string): unknown => {
      try { return (JSON.parse(definition) as { survey?: { type?: unknown } }).survey?.type; } catch { return null; }
    };
    return { results: rows.map((r) => ({ id: r.id as string, name: r.name as string | null, type: typeOf(r.definition) })).filter((r) => r.type === 'nps' || r.type === 'csat') };
  });

  // A survey form's Results card: the score, groups, distribution, trend and
  // latest comments. Needs read access to the form and to form submissions.
  app.get<{ Params: { id: string }; Querystring: { period?: string } }>('/v1/objects/forms/:id/survey-results', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const forms = await getObject('forms');
    requireObjectPermission(p, forms, 'read');
    requireObjectPermission(p, await getObject('form_submissions'), 'read');
    await assertAccessible(pool, forms, p, [req.params.id]);
    const period = (req.query.period ?? '90d') as Period;
    if (!(period in PERIODS)) throw badRequest(`period must be one of ${Object.keys(PERIODS).join(', ')}`);
    const form = await findSurveyForm(req.params.id);
    if (!form || form.id !== req.params.id) throw notFound('form not found');
    if (!form.survey) throw badRequest('this form is not a CSAT or NPS survey');
    return surveyResults(pool, form.id, form.survey, period);
  });

  // A contact's personal link to a survey, with one-click score buttons for
  // an email: {contact_id, about?: {object, id}}. about is the record the
  // survey is about (a ticket for a CSAT after it closes); the answer is
  // associated with it. due is false when the contact answered a survey of
  // the same type inside the form's re-survey window (skip sending then).
  app.post<{ Params: { id: string }; Body: { contact_id?: unknown; about?: unknown } }>('/v1/objects/forms/:id/survey-link', async (req) => {
    const p = req.principal!;
    requireScope(p, 'read');
    const forms = await getObject('forms');
    requireObjectPermission(p, forms, 'read');
    const form = await findSurveyForm(req.params.id);
    if (!form) throw notFound(`no form "${req.params.id}"`);
    await assertAccessible(pool, forms, p, [form.id]);
    const contactId = req.body?.contact_id;
    if (typeof contactId !== 'string' || !contactId) throw badRequest('contact_id is required');
    const contacts = await getObject('contacts');
    requireObjectPermission(p, contacts, 'read');
    await assertAccessible(pool, contacts, p, [contactId]);
    let about: { object: string; id: string } | null = null;
    if (req.body?.about !== undefined && req.body.about !== null) {
      const a = req.body.about as { object?: unknown; id?: unknown };
      if (typeof a !== 'object' || typeof a.object !== 'string' || typeof a.id !== 'string') throw badRequest('about must be {object, id}');
      const obj = await getObject(a.object);
      requireObjectPermission(p, obj, 'read');
      await assertAccessible(pool, obj, p, [a.id]);
      about = { object: obj.api_name, id: a.id };
    }
    try {
      const link = await surveyLinkFor(form, contactId, about, await themePrimary());
      return { ...link, form: { id: form.id, name: form.name, type: form.survey, published: form.published } };
    } catch (err) {
      throw badRequest((err as Error).message);
    }
  });
}
