import { databaseLost } from './db.js';

// Counts the audit entries that could not be saved (the security log and the
// record view log), so the Super Admins hear of a gap (security-alerts.ts).
// Kept in memory on purpose: the database may be what is broken. They are
// told once it can take the email.
export type AuditLog = 'security log' | 'record view log';
export interface AuditGap { log: AuditLog; why: string; missed: number; since: Date; last: Date }
const gaps = new Map<string, AuditGap>();

// In plain words; the server's own log has the error itself
function reason(err: unknown): string {
  if (databaseLost(err)) return 'the database did not answer';
  const code = (err as { code?: string } | null)?.code;
  if (code === '53100') return 'the server is out of disk space';
  if (code === '42501') return 'the CRM is not allowed to write to it';
  return 'the database refused it';
}

// Saves an entry, and notes it when that fails. The error goes on to the caller.
export async function auditWrite<T>(log: AuditLog, save: () => Promise<T>): Promise<T> {
  try {
    return await save();
  } catch (err) {
    const why = reason(err);
    const now = new Date();
    const gap = gaps.get(`${log} ${why}`) ?? { log, why, missed: 0, since: now, last: now };
    gap.missed++;
    gap.last = now;
    gaps.set(`${log} ${why}`, gap);
    console.error(`an entry of the ${log} was not saved: ${(err as Error).message}`);
    throw err;
  }
}

export const auditGaps = (): AuditGap[] => [...gaps.values()].map((g) => ({ ...g }));

// Told: what was missed since stays for the next time
export function auditGapsTold(told: AuditGap[]): void {
  for (const t of told) {
    const key = `${t.log} ${t.why}`;
    const gap = gaps.get(key);
    if (!gap) continue;
    gap.missed -= t.missed;
    if (gap.missed <= 0) gaps.delete(key);
    else gap.since = t.last;
  }
}
