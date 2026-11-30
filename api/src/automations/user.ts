import { pool, withTx } from '../db.js';

// The automation user (migration 0179): one row in the users table that
// automations act as. It has no sign-in, no roles and no keys; the database
// refuses to change, archive or delete it. Made here the first time the API
// starts, not by the migration, so the SQL tests keep a database without users.

let cached: string | null = null;

export async function ensureAutomationUser(): Promise<string> {
  if (cached) return cached;
  const found = await pool.query<{ id: string }>(`select pc_0000_id as id from crm.pc_0000 where user_type @> '{automation}' limit 1`);
  if (found.rows[0]) {
    cached = found.rows[0].id;
    // no roles, ever (migration 0179 also refuses new ones)
    await pool.query('delete from auth.role_assignments where user_id = $1', [cached]);
    await pool.query('update auth.automation_settings set automation_user_id = $1 where automation_user_id is distinct from $1', [cached]);
    return cached;
  }
  cached = await withTx({ actor: 'system:automations', source: 'automations' }, async (c) => {
    // one API at a time (several containers may start together)
    await c.query("select pg_advisory_xact_lock(hashtext('pcrm.automation_user'))");
    const again = await c.query<{ id: string }>(`select pc_0000_id as id from crm.pc_0000 where user_type @> '{automation}' limit 1`);
    if (again.rows[0]) return again.rows[0].id;
    const { rows } = await c.query<{ id: string }>(
      `insert into crm.pc_0000 (name, first_name, user_type, status)
       values ('Automations', 'Automations', '{automation}', '{active}') returning pc_0000_id as id`
    );
    return rows[0].id;
  });
  await pool.query('update auth.automation_settings set automation_user_id = $1', [cached]);
  return cached;
}

export async function automationUserId(): Promise<string> {
  return cached ?? ensureAutomationUser();
}

export const isAutomationUserId = (id: string | null | undefined) => !!id && id === cached;
