-- The reporting login reads as a CRM user.
--
-- reporting_reader (and any other login that is a member of pc_reader but not
-- of pc_migrator) used to read every active record and every column through
-- reporting.*, past roles, record access and hidden properties. Now it sees
-- what one CRM user, picked by a Super Admin in Settings > Security, may see:
--   - rows: the same rule as custom views (meta.refresh_rls): every row for
--     admins, else Read on the object plus own or team records, "all records",
--     sharing rules; users are visible to anyone with access; PHI files only
--     with a role that opens any PHI file
--   - columns: a property the user's roles hide is null (its __label and
--     __all columns too)
--   - reporting.associations: rows whose both records are visible
--   - reporting.page_views: rows whose contact is visible (or no contact)
--   - integrations.*: only when the user is an admin
-- With nobody picked, the reporting login reads no records.
--
-- The API keeps auth.reporting_scope up to date (api/src/reporting-scope.ts):
-- when the user is picked and every minute after, so role, team and sharing
-- changes reach it within a minute. The reporting login cannot change it: it
-- has no access to auth, and the rls.rep_* functions only read it. Unlike the
-- pcrm.* settings custom views use, nothing the login sets in its own session
-- changes what it sees.
--
-- The API, migrations, calculations and anyone in pc_migrator are not
-- restricted (rls.reporting_restricted()).

create table auth.reporting_scope (
  id integer primary key default 1 check (id = 1),
  -- the CRM user the reporting login reads as; null: reads nothing
  user_id text,
  -- 'all' (admin), 'restricted' or 'none'
  access text not null default 'none' check (access in ('all', 'restricted', 'none')),
  owner_ids text[] not null default '{}',
  rule_ids bigint[] not null default '{}',
  -- objects the user reads at all, and objects whose every record they read
  readable_objects text[] not null default '{}',
  all_objects text[] not null default '{}',
  -- 'pc_0010:date_of_birth' for each hidden property
  hidden text[] not null default '{}',
  -- a role of theirs opens any PHI file
  phi_any boolean not null default false,
  refreshed_at timestamptz,
  updated_by text,
  updated_at timestamptz
);
insert into auth.reporting_scope (id) values (1);
grant select, update on auth.reporting_scope to pc_api;

-- ---- who is restricted ----------------------------------------------------------------

-- Runs as the caller (views keep current_user), so it sees the real login.
create function rls.reporting_restricted() returns boolean
language sql stable
set search_path to 'pg_catalog', 'pg_temp'
as $$
  select pg_has_role(current_user, 'pc_reader', 'MEMBER') and not pg_has_role(current_user, 'pc_migrator', 'MEMBER')
$$;

-- ---- the scope, read-only -----------------------------------------------------------

create function rls.rep_access() returns text
language sql stable security definer set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce((select access from auth.reporting_scope where id = 1), 'none') $$;

create function rls.rep_owner_ids() returns text[]
language sql stable security definer set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce((select owner_ids from auth.reporting_scope where id = 1), '{}') $$;

create function rls.rep_creator_ids() returns text[]
language sql stable
set search_path to 'pg_catalog', 'pg_temp'
as $$ select array(select 'user:' || u from unnest(rls.rep_owner_ids()) u) $$;

create function rls.rep_rule_ids() returns bigint[]
language sql stable security definer set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce((select rule_ids from auth.reporting_scope where id = 1), '{}') $$;

create function rls.rep_readable() returns text[]
language sql stable security definer set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce((select readable_objects from auth.reporting_scope where id = 1), '{}') $$;

create function rls.rep_all_objects() returns text[]
language sql stable security definer set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce((select all_objects from auth.reporting_scope where id = 1), '{}') $$;

create function rls.rep_hidden() returns text[]
language sql stable security definer set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce((select hidden from auth.reporting_scope where id = 1), '{}') $$;

create function rls.rep_phi_any() returns boolean
language sql stable security definer set search_path to 'pg_catalog', 'pg_temp'
as $$ select coalesce((select phi_any from auth.reporting_scope where id = 1), false) $$;

-- whether a column of p_code's property p_prop shows to the caller
create function rls.reporting_shows(p_code text, p_prop text) returns boolean
language sql stable
set search_path to 'pg_catalog', 'pg_temp'
as $$ select not rls.reporting_restricted() or not ((p_code || ':' || p_prop) = any (rls.rep_hidden())) $$;

-- ---- sharing rules for a given list of rules ------------------------------------

-- rls.shared_ids (custom views, rules from pcrm.rule_ids) and rls.rep_shared_ids
-- (reporting, rules from auth.reporting_scope) share one body.
do $m$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('rls.shared_ids(text)'::regprocedure);
  v_new := replace(v_def, 'FUNCTION rls.shared_ids(p_code text)', 'FUNCTION rls._shared_ids(p_code text, p_rules bigint[])');
  v_new := replace(v_new, $s$if rls.access() <> 'restricted' or cardinality(rls.rule_ids()) = 0 then$s$, $s$if cardinality(coalesce(p_rules, '{}')) = 0 then$s$);
  v_new := replace(v_new, 'r.id = any (rls.rule_ids())', 'r.id = any (p_rules)');
  if v_new = v_def or v_new like '%rls.rule_ids()%' or v_new like '%rls.access()%' then
    raise exception 'shared_ids patch did not apply';
  end if;
  execute v_new;
end $m$;
revoke all on function rls._shared_ids(text, bigint[]) from public;

create or replace function rls.shared_ids(p_code text) returns text[]
language sql stable security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
  select case when rls.access() = 'restricted' then rls._shared_ids(p_code, rls.rule_ids()) else '{}'::text[] end
$$;

create function rls.rep_shared_ids(p_code text) returns text[]
language sql stable security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
  select case when rls.rep_access() = 'restricted' then rls._shared_ids(p_code, rls.rep_rule_ids()) else '{}'::text[] end
$$;

-- ---- whether the caller sees one record (associations, page views) -----------

-- Runs as the caller, through reporting.<object>, so the views' own filter
-- decides. Unrestricted callers see everything.
create function rls.rep_can_see(p_code text, p_id text) returns boolean
language plpgsql stable
set search_path to 'pg_catalog', 'public', 'pg_temp'
cost 200
as $$
declare
  v_api text;
  v_found boolean;
begin
  if not rls.reporting_restricted() then return true; end if;
  if rls.rep_access() = 'none' then return false; end if;
  if rls.rep_access() = 'restricted' and not (p_code = any (rls.rep_readable())) and p_code <> 'pc_0000' then return false; end if;
  if p_code <> 'pc_0050' and (rls.rep_access() = 'all' or p_code = 'pc_0000' or p_code = any (rls.rep_all_objects())) then return true; end if;
  select api_name into v_api from reporting.objects where object_type_id = p_code;
  if v_api is null or p_code !~ '^pc_[0-9]{4}$' then return false; end if;
  execute format('select exists (select 1 from reporting.%I where %I = $1)', v_api, p_code || '_id') into v_found using p_id;
  return coalesce(v_found, false);
exception when undefined_table or insufficient_privilege then
  return false;
end $$;

-- ---- reporting.<object> -----------------------------------------------------------

-- The select behind reporting.<object>: crm.<object>'s columns, with hidden
-- properties nulled and the rows filtered, for restricted callers only. Each
-- check is a (select ...) so it runs once per query, not once per row.
create function meta._reporting_select(p_code text) returns text
language plpgsql stable
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_obj meta.pc_0001;
  v_col record;
  v_prop text;
  v_cols text[] := '{}';
  v_owner meta.pc_0002;
  v_base text;
  v_rows text;
begin
  select * into v_obj from meta.pc_0001 where object_type_id = p_code;
  for v_col in
    select a.attname from pg_attribute a
    where a.attrelid = format('crm.%I', v_obj.api_name)::regclass and a.attnum > 0 and not a.attisdropped
    order by a.attnum
  loop
    v_prop := regexp_replace(v_col.attname, '__(label|all)$', '');
    if exists (select 1 from meta.pc_0002 where object_type_id = p_code and api_name = v_prop and not is_base) then
      v_cols := v_cols || format('case when (select rls.reporting_shows(%L, %L)) then t.%I end as %I', p_code, v_prop, v_col.attname, v_col.attname);
    else
      v_cols := v_cols || format('t.%I', v_col.attname);
    end if;
  end loop;

  if p_code = 'pc_0000' then
    v_rows := '(select rls.rep_access()) in (''all'', ''restricted'')';
  else
    select * into v_owner from meta.pc_0002
    where object_type_id = p_code and api_name = 'owner' and type = 'dropdown' and record_status = 'active';
    if v_owner.pc_0002_id is null then
      v_base := 't.created_by = any ((select rls.rep_creator_ids())::text[])';
    elsif coalesce((v_owner.options ->> 'single_value')::boolean, false) then
      v_base := 't.owner = any ((select rls.rep_owner_ids())::text[])';
    else
      v_base := 't.owner && (select rls.rep_owner_ids())';
    end if;
    v_rows := format(
      '(select rls.rep_access()) = ''all'' or ((select rls.rep_access()) = ''restricted'' and %1$L = any ((select rls.rep_readable())::text[]) and (%1$L = any ((select rls.rep_all_objects())::text[]) or %2$s or t.%3$I = any ((select rls.rep_shared_ids(%1$L))::text[])))',
      p_code, v_base, p_code || '_id');
    if p_code = 'pc_0050' and exists (select 1 from meta.pc_0002 where object_type_id = 'pc_0050' and api_name = 'contains_phi' and record_status = 'active') then
      v_rows := format('(%s) and (coalesce(t.contains_phi::text, '''') <> ''true'' or (select rls.rep_phi_any()))', v_rows);
    end if;
  end if;

  return format('select %s from crm.%I t where t.record_status = ''active'' and (not (select rls.reporting_restricted()) or (%s))',
    array_to_string(v_cols, ', '), v_obj.api_name, v_rows);
end $$;

-- meta._refresh_views builds reporting.<object> from it
do $m$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta._refresh_views(text)'::regprocedure);
  v_new := replace(v_def,
    $s$execute format('create or replace view reporting.%I as select * from crm.%I where record_status = %L', v_obj.api_name, v_obj.api_name, 'active');$s$,
    $s$execute format('create or replace view reporting.%I as %s', v_obj.api_name, meta._reporting_select(p_object_type_id));$s$);
  v_new := replace(v_new,
    $s$execute format('create view reporting.%I as select * from crm.%I where record_status = %L', v_obj.api_name, v_obj.api_name, 'active');$s$,
    $s$execute format('create view reporting.%I as %s', v_obj.api_name, meta._reporting_select(p_object_type_id));$s$);
  if v_new like '%select * from crm.%I where record_status%' then
    raise exception '_refresh_views patch did not apply';
  end if;
  execute v_new;
end $m$;

-- ---- associations and page views ----------------------------------------------

create or replace view reporting.associations as
 select associations_both.association_id,
    associations_both.label_id,
    associations_both.label,
    associations_both.object_type_id,
    associations_both.record_id,
    associations_both.other_object_type_id,
    associations_both.other_record_id,
    associations_both.side,
    associations_both.created_at
   from crm.associations_both
  where not (select rls.reporting_restricted())
     or (rls.rep_can_see(associations_both.object_type_id, associations_both.record_id)
         and rls.rep_can_see(associations_both.other_object_type_id, associations_both.other_record_id));

create or replace view reporting.page_views as
 select v.id,
    v.viewed_at,
    v.source,
    v.url,
    v.host,
    v.path,
    v.title,
    v.referrer,
    v.landing_page_id,
    v.visitor_id,
    v.utm_source,
    v.utm_medium,
    v.utm_campaign,
    v.utm_term,
    v.utm_content,
    v.gclid,
    v.gbraid,
    v.wbraid,
    v.fbclid,
    v.msclkid,
    v.ttclid,
    v.li_fat_id,
    coalesce(c.merged_into_id, v.contact_id) as contact_id
   from auth.page_views v
     left join crm.pc_0010 c on c.pc_0010_id = v.contact_id and c.record_status = 'merged'
  where not (select rls.reporting_restricted())
     or (select rls.rep_access()) = 'all'
     or ((select rls.rep_access()) = 'restricted'
         and (coalesce(c.merged_into_id, v.contact_id) is null or rls.rep_can_see('pc_0010', coalesce(c.merged_into_id, v.contact_id))));

-- ---- integration tables: admins only ---------------------------------------------

do $m$
declare
  v_def text;
  v_new text;
begin
  v_def := pg_get_functiondef('meta.create_integration_table(text, jsonb, text)'::regprocedure);
  v_new := replace(v_def,
    $s$format('grant select on integrations.%I to pc_api, pc_reader', p_name)$s$,
    $s$format('grant select on integrations.%I to pc_api, pc_reader', p_name),
    format('alter table integrations.%I enable row level security', p_name),
    format('create policy reporting_read on integrations.%I using (not rls.reporting_restricted() or rls.rep_access() = ''all'') with check (true)', p_name)$s$);
  if v_new = v_def then raise exception 'create_integration_table patch did not apply'; end if;
  execute v_new;
end $m$;

do $m$
declare
  v_t record;
begin
  for v_t in select c.relname from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname = 'integrations' and c.relkind = 'r' loop
    execute format('alter table integrations.%I enable row level security', v_t.relname);
    execute format('drop policy if exists reporting_read on integrations.%I', v_t.relname);
    execute format('create policy reporting_read on integrations.%I using (not rls.reporting_restricted() or rls.rep_access() = ''all'') with check (true)', v_t.relname);
  end loop;
end $m$;

-- ---- grants ------------------------------------------------------------------------

grant usage on schema rls to pc_reader;
revoke all on function rls.rep_access(), rls.rep_owner_ids(), rls.rep_rule_ids(), rls.rep_readable(), rls.rep_all_objects(),
  rls.rep_hidden(), rls.rep_phi_any(), rls.rep_shared_ids(text) from public;
grant execute on function rls.reporting_restricted(), rls.reporting_shows(text, text), rls.rep_can_see(text, text),
  rls.rep_access(), rls.rep_owner_ids(), rls.rep_rule_ids(), rls.rep_creator_ids(), rls.rep_readable(), rls.rep_all_objects(),
  rls.rep_hidden(), rls.rep_phi_any(), rls.rep_shared_ids(text) to pc_reader, pc_api;

-- ---- rebuild every object's reporting view ------------------------------------------

do $m$
declare
  v_code text;
begin
  for v_code in
    select o.object_type_id from meta.pc_0001 o
    where o.record_status = 'active' and to_regclass(format('crm.%I', o.object_type_id)) is not null
      and to_regclass(format('reporting.%I', o.api_name)) is not null
      -- only the views meta._refresh_views makes (not associations)
      and pg_get_viewdef(format('reporting.%I', o.api_name)::regclass) ~ ('FROM crm\.' || o.api_name || '\M')
    order by o.object_type_id
  loop
    perform meta._refresh_views(v_code);
  end loop;
end $m$;
