// Team notifications (defense package). Called from views with
// runAutomation('defense-notify-team', { users, subject, message, link,
// link_label }): sends the CRM's notification email to each chosen team
// member (CRM users only, never outside addresses). Used by the Pipeline's
// Red Star alert and by the Share buttons (Command dashboard, RFP generator).
// Answers { ok, sent } or { ok: false, error }.
import { step, notify } from '@pcrm/automation';

const ID = /^[0-9a-f]{10}$/;

export default async function run(ctx) {
  const d = ctx.input || {};
  const users = Array.isArray(d.users) ? [...new Set(d.users.filter((u) => typeof u === 'string' && ID.test(u)))].slice(0, 50) : [];
  if (!users.length) return { ok: false, error: 'Choose at least one person to notify.' };
  const subject = String(d.subject || '').trim().slice(0, 200);
  if (!subject) return { ok: false, error: 'The notification needs a subject.' };
  const text = String(d.message || '').trim().slice(0, 8000) || subject;
  const link = typeof d.link === 'string' && (d.link.startsWith('/') || /^https:\/\//i.test(d.link)) ? d.link.slice(0, 2000) : undefined;
  const r = await step('Notify team', () => notify({
    to: users,
    subject,
    text,
    link,
    link_label: link ? String(d.link_label || 'Open in the CRM').slice(0, 60) : undefined
  }), { keep: (x) => ({ recipients: x && x.ids ? x.ids.length : 0 }) });
  if (r && r.dry_run) return { ok: true, sent: 0, dry_run: true };
  return { ok: true, sent: r && r.ids ? r.ids.length : users.length };
}
