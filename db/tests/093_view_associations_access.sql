-- Migration 0250: custom views see the same associations as before, whoever
-- looks, from view_data.associations and from view_own.associations (viewers
-- who do not see every record). Compared with the view of migration 0242, which
-- asked rls.can_see about both ends of every association. Rolled back.
\set ON_ERROR_STOP 1
begin;

create schema assoc_before;
grant usage on schema assoc_before to pc_view_reader;
create view assoc_before.associations as
 select a.association_id, a.label_id,
    case when a.side = 'from' then l.label else coalesce(l.inverse_label, l.label) end as label,
    a.object_type_id, a.record_id, a.other_object_type_id, a.other_record_id, a.side, a.created_at,
    o.api_name as object, oo.api_name as other_object
   from (
     select pc_0005_id as association_id, label_id, from_object_type as object_type_id, from_id as record_id,
        to_object_type as other_object_type_id, to_id as other_record_id, 'from'::text as side, created_at
       from crm.pc_0005
     union all
     select pc_0005_id, label_id, to_object_type, to_id, from_object_type, from_id, 'to'::text, created_at
       from crm.pc_0005
   ) a
     left join meta.pc_0004 l on l.pc_0004_id = a.label_id
     join meta.pc_0001 o on o.object_type_id = a.object_type_id
     join meta.pc_0001 oo on oo.object_type_id = a.other_object_type_id
  where rls.can_see(a.object_type_id, a.record_id) and rls.can_see(a.other_object_type_id, a.other_record_id);
grant select on assoc_before.associations to pc_view_reader;

create table assoc_before.recs (code text, id text, what text);
-- not every pair may be associated; the view must not depend on that
alter table meta.pc_0004 disable trigger user;
alter table crm.pc_0005 disable trigger user;
create table assoc_before.seen (profile text primary key, n integer);

create function assoc_before.check_view_own(p_when text) returns void language plpgsql as $$
declare
  v_seen text; v_sql text;
begin
  if has_schema_privilege('pc_view_reader', 'view_own', 'create') then raise exception '%: pc_view_reader may create in view_own', p_when; end if;
  select string_agg(relname, ',' order by relname) into v_seen from pg_class
    where relnamespace = 'view_own'::regnamespace and has_table_privilege('pc_view_reader', oid, 'select');
  if v_seen is distinct from 'associations' then raise exception '%: pc_view_reader reads % in view_own', p_when, v_seen; end if;
  if exists (select 1 from pg_class where relnamespace = 'view_own'::regnamespace and relkind <> 'v') then raise exception '%: view_own holds more than views', p_when; end if;
  foreach v_sql in array array['create view view_own.contacts as select 1 as id', 'create or replace view view_own.pc_0010_ids as select ''x''::text as id',
    'alter view view_own.pc_0010_ids rename to contacts', 'select * from view_own.pc_0010_ids', 'drop view view_own.associations',
    'drop view view_own.pc_0010_ids'] loop
    begin
      set local role pc_view_reader;
      execute v_sql;
      raise exception 'it worked';
    exception when insufficient_privilege or dependent_objects_still_exist then null;
      when others then raise exception '%: pc_view_reader ran "%": %', p_when, v_sql, sqlerrm;
    end;
    reset role;
  end loop;
end $$;

do $t$
declare
  v_u1 text; v_u2 text; v_new text; v_code text; v_id text; v_who text; v_status text;
  v_role bigint; v_rule bigint; v_all text;
  v_p record; v_view text; v_n integer; v_old integer; v_def text;
  -- Postgres 16 renamed the setting
  v_force text := case when current_setting('server_version_num')::int >= 160000 then 'debug_parallel_query' else 'force_parallel_mode' end;
begin
  perform set_config('crm.actor', 'test', true);
  insert into crm.pc_0000 (name) values ('Access One') returning pc_0000_id into v_u1;
  insert into crm.pc_0000 (name) values ('Access Two') returning pc_0000_id into v_u2;
  insert into assoc_before.recs values ('pc_0000', v_u1, 'mine'), ('pc_0000', v_u2, 'theirs');

  -- pc_view_reader makes nothing in view_own and reads one view of it, before
  -- and after an object is made
  perform assoc_before.check_view_own('before');
  -- an object made now is known to the view at once
  v_new := meta.create_object('access_things', 'Access thing', 'Access things');
  if pg_get_viewdef('view_own.associations'::regclass) !~ (v_new || '_ids') then raise exception 'a new object is not in view_own.associations'; end if;

  perform assoc_before.check_view_own('after an object is made');

  -- records with an owner, records that go by who made them, settings objects
  -- (checked by can_see), files; each one mine, theirs, archived and shared
  foreach v_code in array array['pc_0010', 'pc_0011', 'pc_0012', 'pc_0050', 'pc_0051', v_new] loop
    foreach v_who in array array['mine', 'theirs', 'shared', 'gone'] loop
      perform set_config('crm.actor', 'user:' || case when v_who in ('mine', 'gone') then v_u1 else v_u2 end, true);
      v_status := case when v_who = 'gone' then 'archived' else 'active' end;
      execute format('insert into crm.%I (name) values ($1) returning %I', v_code, v_code || '_id') into v_id using 'Access ' || v_who;
      if v_code in ('pc_0010', 'pc_0011', 'pc_0012') then
        execute format('update crm.%I set owner = $1 where %I = $2', v_code, v_code || '_id')
          using array[case when v_who in ('mine', 'gone') then v_u1 else v_u2 end], v_id;
      end if;
      if v_status = 'archived' then
        execute format('update crm.%I set record_status = $1 where %I = $2', v_code, v_code || '_id') using v_status, v_id;
      end if;
      insert into assoc_before.recs values (v_code, v_id, v_who);
    end loop;
  end loop;
  perform set_config('crm.actor', 'user:' || v_u1, true);
  insert into crm.pc_0050 (name, contains_phi) values ('Access phi', '{true}') returning pc_0050_id into v_id;
  insert into assoc_before.recs values ('pc_0050', v_id, 'phi');
  perform set_config('crm.actor', 'test', true);

  -- every record with every other one
  insert into meta.pc_0004 (from_object_type, to_object_type, label)
    select a.code, b.code, 'Access ' || a.code || ' ' || b.code
    from (select distinct code from assoc_before.recs) a join (select distinct code from assoc_before.recs) b on a.code < b.code;
  insert into crm.pc_0005 (label_id, from_object_type, from_id, to_object_type, to_id)
    select l.pc_0004_id, a.code, a.id, b.code, b.id
    from assoc_before.recs a join assoc_before.recs b on a.code < b.code
    join meta.pc_0004 l on l.from_object_type = a.code and l.to_object_type = b.code and l.label = 'Access ' || a.code || ' ' || b.code;

  -- a rule that shares contacts by name, and their companies
  insert into auth.roles (name) values ('Access test') returning id into v_role;
  insert into auth.role_sharing_rules (role_id, name, object_type_id, filter_groups)
    values (v_role, 'Shared contacts', 'pc_0010', '[{"filters": [{"property": "name", "operator": "eq", "value": "Access shared"}]}]') returning id into v_rule;
  insert into auth.role_sharing_rule_associations (rule_id, object_type_id) values (v_rule, 'pc_0011');
  select format('{%s}', string_agg(object_type_id, ',')) into v_all from meta.pc_0001;

  for v_p in
    select * from (values
      ('admin', 'all', '{}', '{}', '', ''),
      ('admin, an object hidden', 'all', '{}', '{}', '', '{"pc_0012:*"}'),
      ('own records only', 'restricted', format('{%s}', v_u1), '{}', '', ''),
      ('team', 'restricted', format('{%s,%s}', v_u1, v_u2), '{}', '', ''),
      ('nobody''s records', 'restricted', '{}', '{}', '', ''),
      ('sharing rule', 'restricted', format('{%s}', v_u1), format('{%s}', v_rule), '', ''),
      ('every contact', 'restricted', format('{%s}', v_u1), '{}', '{pc_0010}', ''),
      ('every record of every object', 'restricted', format('{%s}', v_u1), '{}', v_all, ''),
      ('every company, companies hidden', 'restricted', format('{%s}', v_u1), '{}', '{pc_0011}', '{"pc_0011:*"}'),
      ('own, an object hidden', 'restricted', format('{%s}', v_u1), '{}', '', '{"pc_0010:*"}'),
      ('own, settings and new object hidden', 'restricted', format('{%s}', v_u1), '{}', '', format('{"pc_0051:*","%s:*"}', v_new)),
      ('own, a property hidden', 'restricted', format('{%s}', v_u1), '{}', '', '{"pc_0010:email"}'),
      ('no access', '', format('{%s}', v_u1), '{}', v_all, ''),
      ('unknown access', 'everything', format('{%s}', v_u1), '{}', v_all, '')
    ) p (profile, access, owners, rules, all_objects, hidden)
  loop
    -- as the API runs them: in parallel workers too (migration 0261), except with sharing rules
    perform set_config(v_force, case when v_p.rules = '{}' then 'on' else 'off' end, true),
      set_config('max_parallel_workers_per_gather', case when v_p.rules = '{}' then '2' else '0' end, true);
    set local role pc_view_reader;
    perform set_config('pcrm.access', v_p.access, true), set_config('pcrm.owner_ids', v_p.owners, true), set_config('pcrm.rule_ids', v_p.rules, true),
      set_config('pcrm.all_objects', v_p.all_objects, true), set_config('pcrm.hidden_properties', v_p.hidden, true);
    select count(*) into v_old from assoc_before.associations;
    foreach v_view in array array['view_data', 'view_own'] loop
      execute format('select count(*) from ((select * from assoc_before.associations except all select * from %1$I.associations)
        union all (select * from %1$I.associations except all select * from assoc_before.associations)) d', v_view) into v_n;
      if v_n <> 0 then raise exception '%: % rows of %.associations differ from before', v_p.profile, v_n, v_view; end if;
    end loop;
    reset role;
    perform set_config(v_force, 'off', true);
    insert into assoc_before.seen values (v_p.profile, v_old);
  end loop;

  -- the profiles do see different things, or the comparison proves nothing
  if exists (select 1 from assoc_before.seen where profile in ('no access', 'unknown access') and n <> 0) then raise exception 'rows without access'; end if;
  -- (without records of their own there is only the user at one end, so nothing)
  if exists (select 1 from assoc_before.seen where profile not in ('no access', 'unknown access', 'nobody''s records') and n = 0) then raise exception 'a profile saw nothing: %', (select string_agg(profile, ', ') from assoc_before.seen where n = 0); end if;
  if (select count(distinct n) from assoc_before.seen where profile in ('admin', 'own records only', 'nobody''s records', 'sharing rule', 'every contact', 'own, an object hidden')) <> 6 then
    raise exception 'profiles that should differ do not: %', (select string_agg(profile || ' ' || n, ', ') from assoc_before.seen);
  end if;

  -- PHI files stay out, even for viewers who read everything
  set local role pc_view_reader;
  perform set_config('pcrm.access', 'all', true), set_config('pcrm.hidden_properties', '', true);
  if rls.sees_all('pc_0050') then raise exception 'files must be looked up'; end if;
  if not rls.sees_all('pc_0010') then raise exception 'an admin sees every contact'; end if;
  select count(*) into v_n from view_data.associations a where a.other_object_type_id = 'pc_0050' and a.other_record_id = v_id;
  reset role;
  if v_n <> 0 then raise exception 'associations of a PHI file are shown'; end if;

  -- other roles see every association in view_data, as before
  if rls.sees_all('pc_0010') then raise exception 'sees_all is for pc_view_reader'; end if;
  select count(*) into v_n from view_data.associations;
  if v_n <> 2 * (select count(*) from crm.pc_0005) then raise exception 'the owner should see every association'; end if;

  -- owner, grants and columns as they were
  foreach v_view in array array['view_data', 'view_own'] loop
    if (select relowner::regrole::text || ' ' || array_to_string(array(select x::text from unnest(relacl) x order by 1), ' ') from pg_class where oid = format('%I.associations', v_view)::regclass)
       <> format('pc_migrator pc_migrator=arwdDxt%s/pc_migrator pc_view_reader=r/pc_migrator',
         case when current_setting('server_version_num')::int >= 170000 then 'm' else '' end) then -- m: maintain, new in Postgres 17
      raise exception 'owner or grants of %.associations differ', v_view;
    end if;
  end loop;
  if has_schema_privilege('pc_reader', 'view_own', 'usage') then raise exception 'reporting can reach view_own'; end if;
  foreach v_view in array array['view_data', 'view_own'] loop
    if (select array_agg(attname || ' ' || atttypid::regtype order by attnum) from pg_attribute where attrelid = format('%I.associations', v_view)::regclass and attnum > 0)
       is distinct from (select array_agg(attname || ' ' || atttypid::regtype order by attnum) from pg_attribute where attrelid = 'assoc_before.associations'::regclass and attnum > 0) then
      raise exception 'columns of %.associations differ', v_view;
    end if;
  end loop;

  -- a query may not name view_own
  begin
    perform meta.analyze_view_query('select * from view_own.associations');
    raise exception 'view_own can be queried';
  exception when others then
    if sqlerrm !~ 'may only read view_data' then raise; end if;
  end;
  raise notice 'ok view associations: same rows for every viewer';
end $t$;

rollback;
