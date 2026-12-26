-- An erased address stays opted out when it comes back through a public form or
-- a booking (0240). Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_source text;
  v_id text;
  v_mail text;
  r record;
begin
  foreach v_source in array array['public_form', 'booking_page'] loop
    v_mail := v_source || '.erased@example.com';
    insert into crm.pc_0010 (name, email) values ('Erase me', jsonb_build_array(jsonb_build_object('value', v_mail))) returning pc_0010_id into v_id;
    perform meta.erase_contact(v_id);

    perform set_config('crm.source', v_source, true);
    insert into crm.pc_0010 (name, email) values ('Back', jsonb_build_array(jsonb_build_object('value', v_mail))) returning pc_0010_id into v_id;
    perform set_config('crm.source', '', true);
    if not exists (select 1 from auth.erased_emails where email_hash = meta.email_hash(v_mail)) then
      raise exception '%: the address left the suppression list', v_source;
    end if;
    select * into r from crm.pc_0010 where pc_0010_id = v_id;
    if r.email_opt_out is distinct from '{true}' or r.email_opt_out_reason is distinct from '{erased}' then
      raise exception '%: the contact is not opted out', v_source;
    end if;

    -- staff opt them back in with a reason; a later form or another address does not undo it
    update crm.pc_0010 set email_opt_out = '{false}', email_opt_out_reason = null, email_opt_out_at = null, email_opt_in_reason = 'Asked by phone'
    where pc_0010_id = v_id;
    perform set_config('crm.source', v_source, true);
    update crm.pc_0010 set first_name = 'Back' where pc_0010_id = v_id;
    update crm.pc_0010 set email = email || jsonb_build_array(jsonb_build_object('value', 'other.' || v_mail)) where pc_0010_id = v_id;
    perform set_config('crm.source', '', true);
    if (select email_opt_out from crm.pc_0010 where pc_0010_id = v_id) is distinct from '{false}' then
      raise exception '%: the choice of staff was undone', v_source;
    end if;
  end loop;

  -- an erased address added to another contact still opts it out
  insert into crm.pc_0010 (name, email) values ('Gone', '[{"value": "gone@example.com"}]') returning pc_0010_id into v_id;
  perform meta.erase_contact(v_id);
  insert into crm.pc_0010 (name, email) values ('Other', '[{"value": "kept@example.com"}]') returning pc_0010_id into v_id;
  update crm.pc_0010 set email = email || '[{"value": "gone@example.com"}]' where pc_0010_id = v_id;
  if (select email_opt_out from crm.pc_0010 where pc_0010_id = v_id) is distinct from '{true}' then
    raise exception 'an added erased address did not opt the contact out';
  end if;
  raise notice 'ok erased email opt out';
end
$t$;

rollback;
