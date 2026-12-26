import { recordFilter, type Principal } from '../auth.js';
import { pool } from '../db.js';
import { getObject } from '../registry.js';

// An incoming attachment is read from Twilio until it is saved as a CRM file
// (save-media.ts). In Strict mode the saved file is marked as PHI and gets the
// rule of phiFilesFilter (auth.ts), so the unsaved one gets the same outcome:
//   - a role that opens any PHI file, or
//   - a role that opens PHI files, and Read on every contact the text is with
//     (the contacts the file will be associated with).
// Its uploader is the CRM itself, so nobody passes as the uploader. Outside
// Strict mode the saved file is an ordinary one, and so is this.
export async function mayOpenUnsaved(p: Principal, textId: string, phi: boolean): Promise<boolean> {
  if (!phi) return true;
  if (!p.userId) return false;
  const contacts = await getObject('contacts');
  const params: unknown[] = [p.userId, textId];
  const roleHas = (level: 'any' | 'contacts') =>
    `exists (select 1 from auth.role_assignments ra join auth.roles rr on rr.id = ra.role_id and rr.phi_files = '${level}'
      where ra.user_id = $1 or ra.team_id in (select other_record_id from crm.associations_both
        where object_type_id = 'pc_0000' and record_id = $1 and other_object_type_id = 'pc_0006'))`;
  const people = `select 1 from crm.associations_both x join crm.pc_0010 c on c.pc_0010_id = x.other_record_id
      where x.object_type_id = 'pc_0069' and x.record_id = $2 and x.other_object_type_id = 'pc_0010' and c.record_status in ('active', 'archived')`;
  const mayRead = !p.permissions || p.permissions.objects.get(contacts.object_type_id)?.read === true;
  const viaContacts = mayRead ? `(${roleHas('contacts')} and exists (${people}) and not exists (${people} and not (${recordFilter(p, contacts, params, 'c')})))` : 'false';
  const { rows } = await pool.query(`select $2::text is not null and (${roleHas('any')} or ${viaContacts}) as ok`, params);
  return rows[0]?.ok === true;
}
