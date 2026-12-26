import type { Db } from './db.js';
import { propertyAccess, type Principal } from './auth.js';
import { getObject, getProperty } from './registry.js';
import { copyPageHtml } from './landing-pages.js';
import { copyAutomationCode } from './automations/store.js';

// The record page's Clone (POST /v1/objects/:object/:id/clone) copies
// properties people can edit. Objects made of code keep that code in
// read-only properties or tables of their own, so a clone would come out
// empty. This copies it, inside the clone's transaction, always as a draft:
// the copy is never published, turned on or scheduled.
//
// Forms, email templates, booking pages and lists keep their content in
// editable properties, so the plain clone already copies them.
export async function copyCloneContent(c: Db, object: string, fromId: string, toId: string, p: Principal): Promise<void> {
  switch (object) {
    case 'landing_pages':
      return copyPageHtml(c, fromId, toId, p);
    case 'views':
      // the draft, or the published code when the draft is empty
      await c.query(
        `update crm.pc_0055 t set draft_source = coalesce(f.draft_source, case when $3 then f.source end),
           draft_queries = coalesce(f.draft_queries, case when $4 then f.queries end)
         from crm.pc_0055 f where f.pc_0055_id = $1 and t.pc_0055_id = $2`,
        [fromId, toId, ...(await publishedVisible(object, p))]
      );
      return;
    case 'document_templates':
      // object: which record type the template is for
      await c.query(
        `update crm.pc_0057 t set object = f.object, draft_source = coalesce(f.draft_source, case when $3 then f.source end),
           draft_queries = coalesce(f.draft_queries, case when $4 then f.queries end)
         from crm.pc_0057 f where f.pc_0057_id = $1 and t.pc_0057_id = $2`,
        [fromId, toId, ...(await publishedVisible(object, p))]
      );
      return;
    case 'automations':
      return copyAutomationCode(c, fromId, toId, p);
    case 'email_campaigns':
      return copyCampaignEmails(c, fromId, toId);
  }
}

// Whether the caller may see the published code and its queries. What is
// hidden from them must not reach the copy's draft, which they may see.
async function publishedVisible(object: string, p: Principal): Promise<[boolean, boolean]> {
  const obj = await getObject(object);
  const visible = (name: string) => { const prop = getProperty(obj, name); return !!prop && propertyAccess(p, prop) !== 'hidden'; };
  return [visible('source'), visible('queries')];
}

// A campaign's emails (auth.email_campaign_steps) and their variants. The new
// campaign's trigger made an empty email 1; it is replaced by copies of every
// email, all drafts. Send times are kept only when still ahead, follow-up
// conditions point at the copies, and A/B results are left behind.
async function copyCampaignEmails(c: Db, fromId: string, toId: string): Promise<void> {
  const { rows: steps } = await c.query<{ id: string; position: number; scheduled_at: Date | null; audience: string; audience_step_id: string | null;
    test_percent: number; test_wait_minutes: number; win_metric: string }>(
    `select id::text, position, scheduled_at, audience, audience_step_id::text, test_percent, test_wait_minutes, win_metric
     from auth.email_campaign_steps where campaign_id = $1 order by position`,
    [fromId]
  );
  if (!steps.length) return;
  await c.query('delete from auth.email_campaign_variants where step_id in (select id from auth.email_campaign_steps where campaign_id = $1)', [toId]);
  await c.query('delete from auth.email_campaign_steps where campaign_id = $1', [toId]);
  const newIds = new Map<string, string>();
  for (const s of steps) {
    const at = s.position > 1 && s.scheduled_at && s.scheduled_at.getTime() > Date.now() ? s.scheduled_at : null;
    // a follow-up points at an earlier email, already copied; one whose email
    // is gone goes to everyone, like a new email
    const ref = s.audience !== 'all' && s.audience_step_id ? newIds.get(s.audience_step_id) ?? null : null;
    const { rows } = await c.query<{ id: string }>(
      `insert into auth.email_campaign_steps (campaign_id, position, scheduled_at, audience, audience_step_id, test_percent, test_wait_minutes, win_metric)
       values ($1, $2, $3, $4, $5, $6, $7, $8) returning id::text`,
      [toId, s.position, at, ref ? s.audience : 'all', ref, s.test_percent, s.test_wait_minutes, s.win_metric]
    );
    newIds.set(s.id, rows[0].id);
    await c.query(
      `insert into auth.email_campaign_variants (step_id, label, template_id, subject, preheader, from_name, from_address)
       select $2, label, template_id, subject, preheader, from_name, from_address from auth.email_campaign_variants where step_id = $1 order by label`,
      [s.id, rows[0].id]
    );
  }
}
