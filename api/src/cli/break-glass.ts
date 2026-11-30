// Emergency sign-in for a Super Admin while Google or Microsoft sign-in is
// down (break-glass.ts, migration 0174). Run on the server:
//   docker compose exec api node --import tsx src/cli/break-glass.ts \
//     --email admin@example.com --reason "Google sign-in outage" --by "Jane, IT"
// Prints a link that works once within 15 minutes; the session lasts an hour.
// Every Super Admin is emailed, and both steps are in the security log.
import { parseArgs } from 'node:util';
import { pool } from '../db.js';
import { issueBreakGlass, LINK_MINUTES, SESSION_MINUTES } from '../break-glass.js';

const { values } = parseArgs({ options: { email: { type: 'string' }, reason: { type: 'string' }, by: { type: 'string' } } });
const usage = 'usage: break-glass --email <super admin email> --reason "<why, 5 to 500 characters>" --by "<your name>"';
const reason = values.reason?.trim() ?? '';
const by = values.by?.trim() ?? '';
if (!values.email || reason.length < 5 || reason.length > 500 || !by || by.length > 100) {
  console.error(usage);
  process.exit(1);
}
const base = (process.env.PUBLIC_API_URL || process.env.UI_URL || '').replace(/\/$/, '');
try {
  const { token, name } = await issueBreakGlass(values.email, reason, by);
  console.log(`Emergency sign-in link for ${name ?? values.email} (works once, for ${LINK_MINUTES} minutes; the session ends after ${SESSION_MINUTES} minutes):`);
  console.log(`${base || '<the CRM address>'}/v1/auth/break-glass?token=${token}`);
  console.log('Every Super Admin has been emailed, and this is in the security log.');
} catch (err) {
  console.error((err as Error).message);
  process.exitCode = 1;
} finally {
  await pool.end();
}
