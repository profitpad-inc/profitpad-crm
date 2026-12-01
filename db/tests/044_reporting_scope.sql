-- The reporting login reads as a CRM user (0181): rows, hidden columns and
-- associations follow auth.reporting_scope; pc_migrator is not restricted.
-- pc_reader stands in for reporting_reader (same grants). Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_u1 text;
  v_u2 text;
  v_mine text;
  v_theirs text;
  v_co text;
  v_n integer;
  v_s text;
begin
  perform set_config('crm.actor', 'test', true);
  perform meta.create_property('contacts', 'rep_secret', 'Rep secret', 'text');
  insert into crm.pc_0000 (name) values ('Rep One') returning pc_0000_id into v_u1;
  insert into crm.pc_0000 (name) values ('Rep Two') returning pc_0000_id into v_u2;
  insert into crm.pc_0010 (name, owner, rep_secret) values ('Rep mine', array[v_u1], 's1') returning pc_0010_id into v_mine;
  insert into crm.pc_0010 (name, owner, rep_secret) values ('Rep theirs', array[v_u2], 's2') returning pc_0010_id into v_theirs;
  insert into crm.pc_0011 (name, owner) values ('Rep Co', array[v_u1]) returning pc_0011_id into v_co;
  perform meta.associate('contacts', v_mine, 'companies', v_co);
  perform meta.associate('contacts', v_theirs, 'companies', v_co);

  -- nobody picked: nothing
  update auth.reporting_scope set access = 'none', user_id = null;
  set local role pc_reader;
  select count(*) into v_n from reporting.contacts where name like 'Rep %';
  reset role;
  if v_n <> 0 then raise exception 'no scope should read no contacts, read %', v_n; end if;

  -- restricted to own records, contacts and companies readable
  update auth.reporting_scope set access = 'restricted', user_id = v_u1, owner_ids = array[v_u1],
    readable_objects = '{pc_0010,pc_0011}', all_objects = '{}', rule_ids = '{}', hidden = '{}';
  set local role pc_reader;
  select count(*) into v_n from reporting.contacts where name like 'Rep %';
  reset role;
  if v_n <> 1 then raise exception 'own records: expected 1 contact, read %', v_n; end if;
  set local role pc_reader;
  select count(*) into v_n from reporting.associations where object_type_id = 'pc_0011' and record_id = v_co;
  reset role;
  if v_n <> 1 then raise exception 'own records: expected 1 association, read %', v_n; end if;

  -- a hidden property is null; the row still shows
  update auth.reporting_scope set hidden = '{pc_0010:rep_secret}';
  set local role pc_reader;
  select rep_secret into v_s from reporting.contacts where pc_0010_id = v_mine;
  reset role;
  if v_s is not null then raise exception 'hidden property should read null, read %', v_s; end if;
  update auth.reporting_scope set hidden = '{}';
  set local role pc_reader;
  select rep_secret into v_s from reporting.contacts where pc_0010_id = v_mine;
  reset role;
  if v_s is distinct from 's1' then raise exception 'visible property should read s1, read %', v_s; end if;

  -- an object the user cannot read: nothing
  update auth.reporting_scope set readable_objects = '{pc_0010}';
  set local role pc_reader;
  select count(*) into v_n from reporting.companies where pc_0011_id = v_co;
  reset role;
  if v_n <> 0 then raise exception 'unreadable object should read none, read %', v_n; end if;

  -- every contact
  update auth.reporting_scope set readable_objects = '{pc_0010,pc_0011}', all_objects = '{pc_0010}';
  set local role pc_reader;
  select count(*) into v_n from reporting.contacts where name like 'Rep %';
  reset role;
  if v_n <> 2 then raise exception 'all contacts: expected 2, read %', v_n; end if;

  -- admin
  update auth.reporting_scope set access = 'all', all_objects = '{}', readable_objects = '{}';
  set local role pc_reader;
  select count(*) into v_n from reporting.contacts where name like 'Rep %';
  reset role;
  if v_n <> 2 then raise exception 'admin scope: expected 2, read %', v_n; end if;

  -- pc_migrator (and the API, calculations) are never restricted
  update auth.reporting_scope set access = 'none';
  select count(*) into v_n from reporting.contacts where name like 'Rep %';
  if v_n <> 2 then raise exception 'pc_migrator should read 2, read %', v_n; end if;

  -- the reporting login cannot read or change its scope
  set local role pc_reader;
  foreach v_s in array array[
    'select * from auth.reporting_scope',
    'update auth.reporting_scope set access = ''all''',
    'select rls._shared_ids(''pc_0010'', ''{1}'')'
  ] loop
    begin
      execute v_s;
      raise exception 'reporting login should not run: %', v_s;
    exception when insufficient_privilege then
      null;
    end;
  end loop;
  reset role;
  raise notice 'ok reporting login follows its scope';
end $t$;

rollback;
