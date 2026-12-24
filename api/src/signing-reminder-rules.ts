// Reminders for documents waiting to be signed: a flow's settings, when they
// are due and the words. Pure, so it can be tested without a database
// (signing-reminders.ts sends them).

import { badRequest } from './errors.js';

export interface ReminderSettings {
  email: boolean;
  // only to contacts who agreed to text messages
  text: boolean;
  // days after it became the signer's turn
  after_days: number[];
  // days before the link expires (null: none)
  before_expiry_days: number | null;
  email_subject: string;
  email_body: string;
  text_body: string;
}

export const DEFAULT_REMINDER_SUBJECT = 'Reminder: please review and sign {{r.name}}';
export const DEFAULT_REMINDER_BODY = 'Hi,\n\nThis is a reminder that a document is waiting for you. Please use this link to review and sign it:\n\n{{link}}\n\nThank you.';
export const DEFAULT_REMINDER_TEXT = 'A reminder to review and sign "{{r.name}}": {{link}}';
export const MAX_AFTER = 3;
const DAY = 86_400_000;

// Off, with the usual times and words: flows from before reminders, and ones
// made without naming them.
export const noReminders = (): ReminderSettings => ({
  email: false, text: false, after_days: [3, 7], before_expiry_days: 2,
  email_subject: DEFAULT_REMINDER_SUBJECT, email_body: DEFAULT_REMINDER_BODY, text_body: DEFAULT_REMINDER_TEXT
});

const LINK = /\{\{\s*link\s*\}\}/;

export function readReminders(raw: unknown): ReminderSettings {
  const d = noReminders();
  if (raw === undefined || raw === null) return d;
  if (typeof raw !== 'object' || Array.isArray(raw)) throw badRequest('reminders must be an object.');
  const c = raw as Record<string, unknown>;
  const on = (v: unknown, what: string): boolean => {
    if (v === undefined || v === null) return false;
    if (typeof v !== 'boolean') throw badRequest(`reminders.${what} must be true or false.`);
    return v;
  };
  const day = (v: unknown, what: string): number => {
    if (!Number.isInteger(v) || (v as number) < 1 || (v as number) > 180) throw badRequest(`${what} must be whole days from 1 to 180.`);
    return v as number;
  };
  let after_days = d.after_days;
  if (c.after_days !== undefined && c.after_days !== null) {
    if (!Array.isArray(c.after_days)) throw badRequest('reminders.after_days must be a list of days.');
    after_days = [...new Set(c.after_days.filter((x) => x !== null).map((x) => day(x, 'Reminder days')))].sort((a, b) => a - b);
    if (after_days.length > MAX_AFTER) throw badRequest(`At most ${MAX_AFTER} reminders after sending.`);
  }
  const before_expiry_days = c.before_expiry_days === undefined ? d.before_expiry_days : c.before_expiry_days === null ? null : day(c.before_expiry_days, 'The reminder before the link expires');
  const words = (v: unknown, fallback: string, max: number, what: string, link: boolean): string => {
    if (v === undefined || v === null || v === '') return fallback;
    if (typeof v !== 'string' || v.length > max) throw badRequest(`${what} must be text of at most ${max} characters.`);
    if (link && !LINK.test(v)) throw badRequest(`${what} needs {{link}}, where the signer's link goes.`);
    return v;
  };
  const out: ReminderSettings = {
    email: on(c.email, 'email'), text: on(c.text, 'text'), after_days, before_expiry_days,
    email_subject: words(c.email_subject, d.email_subject, 300, 'The reminder email subject', false),
    email_body: words(c.email_body, d.email_body, 10_000, 'The reminder email text', true),
    text_body: words(c.text_body, d.text_body, 1000, 'The reminder text message', true)
  };
  if ((out.email || out.text) && !after_days.length && before_expiry_days === null) throw badRequest('Pick at least one day for reminders, or turn them off.');
  return out;
}

export interface Slot { slot: string; at: Date }

// Every reminder of one turn, soonest first. None at or after the link
// expires, and the one before that only when the signer has had a day.
export function reminderSlots(s: ReminderSettings, turnStart: Date, expiresAt: Date): Slot[] {
  const out: Slot[] = s.after_days.map((d) => ({ slot: `after:${d}`, at: new Date(turnStart.getTime() + d * DAY) }));
  if (s.before_expiry_days !== null) {
    const at = new Date(expiresAt.getTime() - s.before_expiry_days * DAY);
    if (at.getTime() >= turnStart.getTime() + DAY) out.push({ slot: `before:${s.before_expiry_days}`, at });
  }
  return out.filter((x) => x.at < expiresAt).sort((a, b) => a.at.getTime() - b.at.getTime());
}

// One due longer ago than this (the CRM was off) is left out: a later one follows.
const STALE = 2 * DAY;
export const dueSlots = (s: ReminderSettings, turnStart: Date, expiresAt: Date, now: Date): Slot[] =>
  expiresAt <= now ? [] : reminderSlots(s, turnStart, expiresAt).filter((x) => x.at <= now && now.getTime() - x.at.getTime() < STALE);

// Automatic reminders wait for the day: 9:00 to 18:00 in the CRM's time zone.
export function daytime(now: Date, timeZone: string): boolean {
  const hour = Number(new Intl.DateTimeFormat('en-US', { timeZone, hour: 'numeric', hourCycle: 'h23' }).format(now));
  return hour >= 9 && hour < 18;
}

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
// functions, so a $ in a name stays as it is
const fill = (s: string, link: string, name: string) => s.replace(/\{\{\s*link\s*\}\}/g, () => link).replace(/\{\{\s*r\.name\s*\}\}/g, () => name);

export function reminderEmail(s: ReminderSettings, link: string, name: string): { subject: string; html: string } {
  const html = fill(esc(s.email_body), `<a href="${esc(link)}">${esc(link)}</a>`, esc(name))
    .split(/\n{2,}/).map((p) => `<p>${p.replace(/\n/g, '<br>')}</p>`).join('');
  return { subject: fill(s.email_subject, link, name).replace(/[\r\n]+/g, ' ').trim().slice(0, 900), html };
}

// The business name goes in front and how to opt out at the end, unless the
// wording already says it.
export function reminderText(s: ReminderSettings, link: string, name: string, business: string | null): string {
  const body = fill(s.text_body, link, name.length > 100 ? `${name.slice(0, 97).trimEnd()}...` : name).trim();
  return `${business && !body.toLowerCase().includes(business.toLowerCase()) ? `${business}: ` : ''}${body}${/\bSTOP\b/.test(s.text_body) ? '' : '\nReply STOP to opt out.'}`;
}
