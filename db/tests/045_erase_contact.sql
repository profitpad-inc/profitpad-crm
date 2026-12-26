-- Erasing a person (0182). Runs in a transaction that is rolled back.
\set ON_ERROR_STOP 1
begin;
set local crm.actor = 'test';

do $t$
declare
  v_a text;
  v_loser text;
  v_other text;
  v_company text;
  v_note text;
  v_shared_call text;
  v_comment text;
  v_file text;
  v_brochure text;
  v_back text;
  v_vid uuid := '3f2504e0-4f89-41d3-9a0c-0305e82c3302';
  v_n bigint;
  v_res jsonb;
begin
  insert into crm.pc_0010 (name, first_name, email) values ('Erase me', 'Erase', '[{"value": "erase.me@example.com"}]') returning pc_0010_id into v_a;
  insert into crm.pc_0010 (name, first_name, email) values ('Erase me too', 'Erase', '[{"value": "old.address@example.com"}]') returning pc_0010_id into v_loser;
  insert into crm.pc_0010 (name, first_name) values ('Someone else', 'Else') returning pc_0010_id into v_other;
  insert into crm.pc_0011 (name) values ('Kept company') returning pc_0011_id into v_company;
  perform meta.merge_records('contacts', v_a, v_loser);

  -- a note only about the person, with a comment and a file on it
  insert into crm.pc_0032 (body) values ('About Erase') returning pc_0032_id into v_note;
  perform meta.associate('contacts', v_a, 'notes', v_note);
  insert into crm.pc_0034 (body) values ('On the note') returning pc_0034_id into v_comment;
  perform meta.associate('pc_0034', v_comment, 'pc_0032', v_note);
  insert into crm.pc_0050 (name, status) values ('private.pdf', '{ready}') returning pc_0050_id into v_file;
  perform meta.associate('notes', v_note, 'files', v_file);
  -- a file also on the company stays
  insert into crm.pc_0050 (name, status) values ('brochure.pdf', '{ready}') returning pc_0050_id into v_brochure;
  perform meta.associate('notes', v_note, 'files', v_brochure);
  perform meta.associate('companies', v_company, 'files', v_brochure);
  -- a call another contact is on stays
  insert into crm.pc_0030 (name) values ('Group call') returning pc_0030_id into v_shared_call;
  perform meta.associate('contacts', v_a, 'calls', v_shared_call);
  perform meta.associate('contacts', v_other, 'calls', v_shared_call);
  perform meta.associate('contacts', v_a, 'companies', v_company);

  -- tracking
  insert into auth.web_visitors (visitor_id, contact_id) values (v_vid, v_a);
  insert into auth.page_views (visitor_id, contact_id, source, url, host, path) values (v_vid, v_a, 'website', 'https://example.com/', 'example.com', '/');
  insert into auth.email_soft_bounces (email, count) values ('erase.me@example.com', 1);
  insert into auth.email_events (event_key, record_type, message_id, recipient, payload) values ('k1', 'Delivery', 'm1', 'Erase.Me@example.com', '{}');

  -- the plan
  if (select action from meta.erase_contact_plan(v_a) where object_type_id = 'pc_0032' and record_id = v_note) <> 'erase' then raise exception 'the note is not erased'; end if;
  if (select action from meta.erase_contact_plan(v_a) where object_type_id = 'pc_0030' and record_id = v_shared_call) <> 'keep_shared' then raise exception 'the shared call is not kept'; end if;
  if (select action from meta.erase_contact_plan(v_a) where object_type_id = 'pc_0011' and record_id = v_company) <> 'unassociate' then raise exception 'the company is not just unassociated'; end if;
  if (select action from meta.erase_contact_plan(v_a) where object_type_id = 'pc_0050' and record_id = v_brochure) <> 'keep_shared' then raise exception 'the shared file is not kept'; end if;
  if (select action from meta.erase_contact_plan(v_a) where object_type_id = 'pc_0050' and record_id = v_file) <> 'erase' then raise exception 'the private file is not erased'; end if;
  if (select action from meta.erase_contact_plan(v_a) where object_type_id = 'pc_0010' and record_id = v_loser) <> 'erase' then raise exception 'the merged contact is not erased'; end if;
  begin
    perform * from meta.erase_contact_plan(v_loser);
    raise exception 'a merged contact was planned';
  exception when others then
    if sqlerrm not like '%merged%' then raise; end if;
  end;

  v_res := meta.erase_contact(v_a);
  set constraints all immediate;
  set constraints all deferred;

  if (select record_status from crm.pc_0010 where pc_0010_id = v_a) <> 'deleted' then raise exception 'the contact is not deleted'; end if;
  if (select name from crm.pc_0010 where pc_0010_id = v_loser) is not null then raise exception 'the merged contact kept its name'; end if;
  if (select record_status from crm.pc_0032 where pc_0032_id = v_note) <> 'deleted' then raise exception 'the note is not deleted'; end if;
  if (select record_status from crm.pc_0034 where pc_0034_id = v_comment) <> 'deleted' then raise exception 'the comment is not deleted'; end if;
  if (select record_status from crm.pc_0050 where pc_0050_id = v_file) <> 'deleted' then raise exception 'the file is not deleted'; end if;
  if (select record_status from crm.pc_0050 where pc_0050_id = v_brochure) <> 'active' then raise exception 'the shared file is gone'; end if;
  if (select record_status from crm.pc_0030 where pc_0030_id = v_shared_call) <> 'active' then raise exception 'the shared call is gone'; end if;
  if (select record_status from crm.pc_0011 where pc_0011_id = v_company) <> 'active' then raise exception 'the company is gone'; end if;
  if exists (select 1 from auth.page_views where visitor_id = v_vid) or exists (select 1 from auth.web_visitors where visitor_id = v_vid) then
    raise exception 'page views are left';
  end if;
  if exists (select 1 from auth.email_soft_bounces where email = 'erase.me@example.com') then raise exception 'soft bounces are left'; end if;
  if exists (select 1 from auth.email_events where event_key = 'k1') then raise exception 'email events are left'; end if;
  if exists (select 1 from meta.record_history where object_type_id = 'pc_0010' and record_id = v_a and property <> 'record_status') then
    raise exception 'history is left';
  end if;
  select count(*) into v_n from auth.erased_emails where email_hash in (meta.email_hash('erase.me@example.com'), meta.email_hash(' OLD.address@example.com '));
  if v_n <> 2 then raise exception 'both addresses should be on the suppression list, got %', v_n; end if;
  if (v_res -> 'records' ->> 'pc_0010')::int <> 2 then raise exception 'counts: %', v_res; end if;

  -- an import of the same address later is opted out
  perform set_config('crm.source', 'import', true);
  insert into crm.pc_0010 (name, email) values ('Back again', '[{"value": "erase.me@example.com"}]') returning pc_0010_id into v_back;
  if (select email_opt_out from crm.pc_0010 where pc_0010_id = v_back) <> '{true}'
     or (select email_opt_out_reason from crm.pc_0010 where pc_0010_id = v_back) <> '{erased}' then
    raise exception 'an erased address came back without being opted out';
  end if;
  -- a public form does not take the address off the list (0240): anyone can type it there
  perform set_config('crm.source', 'public_form', true);
  insert into crm.pc_0010 (name, email) values ('By themselves', '[{"value": "old.address@example.com"}]') returning pc_0010_id into v_back;
  if not exists (select 1 from auth.erased_emails where email_hash = meta.email_hash('old.address@example.com'))
     or (select email_opt_out from crm.pc_0010 where pc_0010_id = v_back) is distinct from '{true}' then
    raise exception 'a public form took an erased address off the list';
  end if;
  -- staff can opt the person back in, with a reason
  perform set_config('crm.source', 'crm_ui', true);
  update crm.pc_0010 set email_opt_out = '{false}', email_opt_out_reason = null, email_opt_out_at = null, email_opt_in_reason = 'Asked by phone'
  where pc_0010_id = v_back;
  if (select email_opt_out from crm.pc_0010 where pc_0010_id = v_back) is distinct from '{false}' then
    raise exception 'staff could not opt an erased person back in';
  end if;
  perform set_config('crm.source', '', true);

  -- Strict mode keeps history rows with blank values
  update auth.security_settings set strict_mode = true;
  update crm.pc_0010 set first_name = 'Changed' where pc_0010_id = v_other;
  perform meta.erase_contact(v_other);
  if not exists (select 1 from meta.record_history where object_type_id = 'pc_0010' and record_id = v_other and property = 'first_name') then
    raise exception 'Strict mode lost the history rows';
  end if;
  if exists (select 1 from meta.record_history where object_type_id = 'pc_0010' and record_id = v_other and property = 'first_name'
             and (old_value is not null or new_value is not null)) then
    raise exception 'Strict mode kept history values';
  end if;
  update auth.security_settings set strict_mode = false;
  raise notice 'ok erase contact';
end
$t$;

rollback;
