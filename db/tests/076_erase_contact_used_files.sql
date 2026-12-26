-- Erasing a contact keeps files that other records hold in a file property
-- (0239). Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_a text;
  v_other text;
  v_archived text;
  v_mine text;
  v_shared text;
  v_kept text;
  v_plan jsonb;
begin
  insert into crm.pc_0050 (name, status) values ('mine.jpg', '{ready}') returning pc_0050_id into v_mine;
  insert into crm.pc_0050 (name, status) values ('shared.jpg', '{ready}') returning pc_0050_id into v_shared;
  insert into crm.pc_0050 (name, status) values ('on-archived.jpg', '{ready}') returning pc_0050_id into v_kept;
  insert into crm.pc_0010 (name, business_card) values ('Erase me', array[v_shared]) returning pc_0010_id into v_a;
  insert into crm.pc_0010 (name, business_card) values ('Someone else', array[v_shared]) returning pc_0010_id into v_other;
  insert into crm.pc_0010 (name, business_card) values ('Archived', array[v_kept]) returning pc_0010_id into v_archived;
  update crm.pc_0010 set record_status = 'archived' where pc_0010_id = v_archived;
  perform meta.associate('contacts', v_a, 'files', v_mine);
  perform meta.associate('contacts', v_a, 'files', v_kept);

  select jsonb_object_agg(record_id, action) into v_plan from meta.erase_contact_plan(v_a) where object_type_id = 'pc_0050';
  if v_plan ->> v_shared <> 'keep_shared' then raise exception 'a file another contact holds is planned as %', v_plan ->> v_shared; end if;
  if v_plan ->> v_kept <> 'keep_shared' then raise exception 'a file an archived contact holds is planned as %', v_plan ->> v_kept; end if;
  if v_plan ->> v_mine <> 'erase' then raise exception 'the file only this contact has is planned as %', v_plan ->> v_mine; end if;

  perform meta.erase_contact(v_a);
  if (select record_status from crm.pc_0050 where pc_0050_id = v_shared) <> 'active' then raise exception 'the file another contact holds is gone'; end if;
  if (select business_card from crm.pc_0010 where pc_0010_id = v_other) <> array[v_shared] then raise exception 'the other contact lost its file'; end if;
  if (select record_status from crm.pc_0050 where pc_0050_id = v_mine) <> 'deleted' then raise exception 'the contact''s own file is left'; end if;

  -- once nobody else holds it, it goes with the last contact
  perform meta.erase_contact(v_other);
  if (select record_status from crm.pc_0050 where pc_0050_id = v_shared) <> 'deleted' then raise exception 'the file is left after its last contact'; end if;
  raise notice 'ok erase contact keeps used files';
end
$t$;

rollback;
