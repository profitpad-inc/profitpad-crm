-- Example records a new CRM ships with, so its pages and the Standard quote
-- template have something to show before any real data arrives:
--   company  Example (example.com)
--   contact  Jane Doe: jane.doe@example.com (personal), a work and a personal phone
--   contact  John Doe: john.doe@example.com (work), john.example@gmail.com (personal), no phone
-- Both contacts are linked to the company. The phone numbers are in the
-- 555-0100 to 555-0199 range set aside for fiction.
--
-- Only on a new CRM: when the database already has a contact or a company
-- (an existing CRM taking this migration), nothing is added. db/test-local.sh
-- sets pcrm.skip_example_records = on, since the SQL tests need an empty
-- database. The records are
-- ordinary ones, so they can be edited, archived or deleted like any other.

do $$
declare
  v_company text;
  v_jane text;
  v_john text;
  v_label text;
begin
  if coalesce(current_setting('pcrm.skip_example_records', true), '') = 'on'
     or exists (select 1 from crm.pc_0010) or exists (select 1 from crm.pc_0011) then
    return;
  end if;

  insert into crm.pc_0011 (name, domain, created_by, updated_by)
  values ('Example', 'example.com', 'system:migration', 'system:migration')
  returning pc_0011_id into v_company;

  insert into crm.pc_0010 (name, first_name, last_name, email, phone, created_by, updated_by)
  values ('Jane Doe', 'Jane', 'Doe',
          '[{"value": "jane.doe@example.com", "label": "personal"}]',
          '[{"value": "+12025550143", "label": "work"}, {"value": "+12025550187", "label": "personal"}]',
          'system:migration', 'system:migration')
  returning pc_0010_id into v_jane;

  insert into crm.pc_0010 (name, first_name, last_name, email, created_by, updated_by)
  values ('John Doe', 'John', 'Doe',
          '[{"value": "john.doe@example.com", "label": "work"}, {"value": "john.example@gmail.com", "label": "personal"}]',
          'system:migration', 'system:migration')
  returning pc_0010_id into v_john;

  -- the plain (unlabelled) contacts to companies link
  select pc_0004_id into strict v_label
  from meta.pc_0004
  where from_object_type = 'pc_0010' and to_object_type = 'pc_0011' and is_default and record_status = 'active';

  insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id, created_by)
  values (v_label, 'pc_0010', v_jane, 'pc_0011', v_company, 'system:migration'),
         (v_label, 'pc_0010', v_john, 'pc_0011', v_company, 'system:migration');
end $$;
