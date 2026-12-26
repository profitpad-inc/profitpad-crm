-- Migration 0241: what pc_reader (the reporting login) and pc_view_reader
-- (custom view queries) cannot reach. Rolled back.
\set ON_ERROR_STOP 1
begin;

do $t$
declare
  v_u1 text;
  v_u2 text;
  v_mine text;
  v_theirs text;
  v_co text;
  v_file text;
  v_n integer;
  v_s text;
  v_cols jsonb;
begin
  perform set_config('crm.actor', 'test', true);

  -- functions that run as the owner: only the ones that hold the reader's scope
  -- themselves, plus currency conversion. A new one needs
  -- "revoke all on function ... from public".
  select string_agg(r.rolname || ' ' || p.oid::regprocedure, ', ') into v_s
  from pg_proc p
  join pg_namespace n on n.oid = p.pronamespace
  cross join (values ('pc_reader'), ('pc_view_reader')) r (rolname)
  where p.prosecdef and p.prorettype <> 'trigger'::regtype
    and n.nspname in ('meta', 'auth', 'crm', 'ui', 'integrations', 'reporting', 'public')
    and p.oid <> 'public.currency_to_base(numeric, text, date)'::regprocedure
    and not exists (select 1 from pg_depend d where d.objid = p.oid and d.deptype = 'e')
    and has_schema_privilege(r.rolname, n.oid, 'usage') and has_function_privilege(r.rolname, p.oid, 'execute');
  if v_s is not null then raise exception 'readers can run functions that run as the owner: %', v_s; end if;
  foreach v_s in array array[
    'meta.set_name_calculation(text, text)', 'meta.set_option_details(text, text, text, jsonb)',
    'meta.set_search_properties(text, text[])', 'meta.note_mentions(text)', 'meta.record_change_targets(jsonb)',
    'meta.rebuild_search_text(text)', 'meta.queue_notification_email(text, text, text, text, text, text)'
  ] loop
    if not has_function_privilege('pc_api', v_s, 'execute') then raise exception 'the API lost %', v_s; end if;
  end loop;

  perform meta.create_property('contacts', 'rep_secret', 'Rep secret', 'text');
  insert into crm.pc_0000 (name) values ('Right One') returning pc_0000_id into v_u1;
  insert into crm.pc_0000 (name) values ('Right Two') returning pc_0000_id into v_u2;
  insert into crm.pc_0010 (first_name, owner, rep_secret) values ('1', array[v_u1], '1') returning pc_0010_id into v_mine;
  insert into crm.pc_0010 (first_name, owner, rep_secret) values ('Other', array[v_u2], 'topsecret') returning pc_0010_id into v_theirs;
  insert into crm.pc_0011 (name, owner) values ('1', array[v_u1]) returning pc_0011_id into v_co;
  insert into crm.pc_0011 (name, owner) values ('Right Co', array[v_u2]);
  insert into crm.pc_0050 (name, contains_phi, created_by) values ('Right file', '{true}', 'user:' || v_u1) returning pc_0050_id into v_file;
  perform meta.associate('contacts', v_mine, 'companies', v_co);
  perform meta.associate('contacts', v_theirs, 'companies', v_co);
  perform meta.associate('contacts', v_mine, 'files', v_file);

  -- a cast that fails on a row the reader may not see must not name its value
  update auth.reporting_scope set access = 'restricted', user_id = v_u1, owner_ids = array[v_u1],
    readable_objects = '{pc_0010,pc_0011}', all_objects = '{}', rule_ids = '{}', hidden = '{}';
  set local role pc_reader;
  select count(*) into v_n from reporting.contacts where rep_secret::int = 1;
  if v_n <> 1 then raise exception 'expected 1 contact by property, read %', v_n; end if;
  select count(*) into v_n from reporting.companies where name::int = 1;
  if v_n <> 1 then raise exception 'expected 1 company by name, read %', v_n; end if;
  select count(*) into v_n from reporting.associations
  where case when v_theirs in (record_id, other_record_id) then ('id ' || record_id)::int else 1 end = 1 and v_co in (record_id, other_record_id);
  if v_n <> 2 then raise exception 'expected both sides of 1 association, read %', v_n; end if;
  reset role;
  select count(*) into v_n from pg_class
  where oid in ('reporting.associations'::regclass, 'reporting.page_views'::regclass) and reloptions @> '{security_barrier=true}';
  if v_n <> 2 then raise exception 'reporting.associations and reporting.page_views need security_barrier'; end if;

  -- a viewer whose roles cannot read companies, though they own this one
  set local role pc_view_reader;
  perform set_config('pcrm.access', 'restricted', true), set_config('pcrm.owner_ids', format('{%s}', v_u1), true),
          set_config('pcrm.rule_ids', '{}', true), set_config('pcrm.all_objects', '{pc_0010,pc_0011,pc_0050}', true),
          set_config('pcrm.hidden_properties', '{"pc_0011:*"}', true);
  select count(*) into v_n from view_data.associations where v_co in (record_id, other_record_id);
  if v_n <> 0 then raise exception 'associations with an unreadable object should not show, saw %', v_n; end if;
  -- PHI files: not for viewers who read every file, nor for admins
  select count(*) into v_n from view_data.associations where v_file in (record_id, other_record_id);
  if v_n <> 0 then raise exception 'associations with a PHI file should not show, saw %', v_n; end if;
  perform set_config('pcrm.access', 'all', true), set_config('pcrm.hidden_properties', '', true);
  select count(*) into v_n from view_data.associations where v_file in (record_id, other_record_id);
  if v_n <> 0 then raise exception 'admins should not see associations with a PHI file, saw %', v_n; end if;
  select count(*) into v_n from view_data.associations where v_co in (record_id, other_record_id);
  if v_n <> 4 then raise exception 'admins should see both associations from both sides, saw %', v_n; end if;
  reset role;

  -- whole rows count as every column
  foreach v_s in array array[
    'select to_jsonb(c) as j from contacts c',
    'select j.v from (select c as v from contacts c) j',
    'select row_to_json(j) as j from (contacts c join companies o on o.name = c.name) j',
    'select to_jsonb(j) as j from (contacts c join companies o using (name)) j'
  ] loop
    v_cols := meta.analyze_view_query(v_s) -> 'columns';
    if not v_cols @> '[{"object": "pc_0010", "column": "rep_secret"}, {"object": "pc_0010", "column": "email__all"}]' then
      raise exception 'whole row not counted: %', v_s;
    end if;
  end loop;
  -- and a whole row of a subquery only as the columns it picked
  foreach v_s in array array[
    'select to_jsonb(q) as j from (select name from contacts) q',
    'select to_jsonb(q) as j from (select c.name from contacts c join companies o on o.name = c.name) q',
    'select count(*) as n, max(j.city) as c from (select c.name as city from contacts c) j'
  ] loop
    v_cols := meta.analyze_view_query(v_s) -> 'columns';
    if v_cols @> '[{"object": "pc_0010", "column": "rep_secret"}]' then
      raise exception 'counted columns the query does not read: %', v_s;
    end if;
  end loop;
  raise notice 'ok 080 reader rights';
end $t$;

rollback;
