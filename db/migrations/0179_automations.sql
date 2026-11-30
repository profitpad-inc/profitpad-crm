-- Automations (pc_0065, docs/automations.md): JavaScript the admins' AI
-- writes through the API or MCP, run on record events, criteria, schedules,
-- inbound webhooks or on request, in a sandbox (api/src/automations/). Like
-- custom views they have a draft and a published version, version history,
-- read-only SQL queries (run as pc_view_reader) and no builder UI. Writes go
-- through the API itself, so every normal check applies.
--
-- (Written as 0180 while strict mode's 0172 to 0178 were being made in the
-- main checkout; renumbered 0179 when merged after them.)
--
--   crm.pc_0065                     the automations (code and settings are
--                                   read-only here; only the automations API
--                                   writes them, after its checks)
--   folder on views, landing pages and automations (one flat folder each)
--   users.user_type                 person or automation; the automation
--                                   user is left out of owner dropdowns
--   meta.record_history             automation_id and automation_run_id, from
--                                   per-transaction settings, so a record's
--                                   Changes tab can link the run
--   ui.automation_versions          every saved draft and every publish
--   auth.automation_settings        the global switch, history tiers, AI
--   auth.automation_runs / _steps   execution history (three tiers)
--   auth.automation_enrollments     which records are in which automation
--   auth.automation_watch           objects with a record trigger, read by
--   meta.automation_outbox          the capture trigger, as for webhooks
--   auth.automation_timers          the next due time of schedules and polls
--   auth.automation_connections     credentials for outside APIs (sealed)
--   auth.inbound_webhook_sources    who may start automations from outside

-- ---- the object ---------------------------------------------------------------

select meta._create_object_table('pc_0065', 'automations', 'Automation', 'Automations', 'native',
  'JavaScript that runs on record changes, schedules, webhooks or on request, written by AI through the MCP');
select meta.set_object_aliases('automations', array['workflows', 'automation', 'flows', 'zaps', 'triggers']);
select meta.set_object_icon('automations', 'workflow');

select meta.create_property(
  p_object => 'automations', p_api_name => 'description', p_label => 'Description', p_type => 'text',
  p_description => 'What it does, in a sentence or two.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'key', p_label => 'Key', p_type => 'text',
  p_options => '{"regex": "^[a-z0-9](?:[a-z0-9-]{1,58}[a-z0-9])$", "unique": true, "single_line": true, "case_insensitive": true}',
  p_description => 'How views and other automations call it: runAutomation(''<key>''). Lowercase letters, digits and dashes.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'folder', p_label => 'Folder', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'One folder name, to group automations.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'status', p_label => 'Status', p_type => 'dropdown',
  p_options => '{"single_value": true, "default_value": "draft"}',
  p_dropdown_options => '[{"api_value": "draft", "label": "Draft"}, {"api_value": "published", "label": "Published"}]',
  p_description => 'Draft until first published; published once a version is live.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'state', p_label => 'State', p_type => 'dropdown',
  p_options => '{"single_value": true, "default_value": "off"}',
  p_dropdown_options => '[{"api_value": "off", "label": "Off"}, {"api_value": "on", "label": "On"}, {"api_value": "paused", "label": "Paused"}]',
  p_description => 'On: its triggers start runs. Paused: stopped by the CRM after failures in a row (paused_reason says why).', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'paused_reason', p_label => 'Paused because', p_type => 'text',
  p_description => 'Why the CRM paused it, such as failures in a row.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'draft_source', p_label => 'Draft code', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'The JavaScript being edited.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'source', p_label => 'Published code', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'The JavaScript that runs.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'draft_queries', p_label => 'Draft queries', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'Read-only SQL queries of the draft (JSON).', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'queries', p_label => 'Published queries', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'Read-only SQL queries that run (JSON).', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'draft_config', p_label => 'Draft settings', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'Triggers, enrollment, scopes and history settings (JSON).', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'config', p_label => 'Published settings', p_type => 'text',
  p_options => '{"display": "code"}', p_description => 'Triggers, enrollment, scopes and history settings that run (JSON).', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'draft_handoff', p_label => 'Draft handoff', p_type => 'text',
  p_description => 'HANDOFF.md for the draft, with six sections: Why, Triggers, What it does, Reads and writes, Edge cases, Change log. Publishing needs all six.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'handoff', p_label => 'Handoff', p_type => 'text',
  p_description => 'HANDOFF.md of the published version.', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'published_at', p_label => 'Published at', p_type => 'datetime',
  p_description => 'When the running version was published.', p_is_native => true);
-- kept by the engine (api/src/automations/engine.ts noteRun) without record
-- history, so each run does not add a change; tests and dry runs do not count
select meta.create_property(
  p_object => 'automations', p_api_name => 'first_run_at', p_label => 'First run at', p_type => 'datetime',
  p_description => 'When it first ran for real (not a test or dry run).', p_is_native => true);
select meta.create_property(
  p_object => 'automations', p_api_name => 'last_run_at', p_label => 'Last run at', p_type => 'datetime',
  p_description => 'When it last started a real run (not a test or dry run).', p_is_native => true);

update meta.pc_0002 set read_only = true
where object_type_id = 'pc_0065' and api_name in (
  'status', 'state', 'paused_reason', 'draft_source', 'source', 'draft_queries', 'queries',
  'draft_config', 'config', 'draft_handoff', 'handoff', 'published_at', 'first_run_at', 'last_run_at');
select meta._log_change('update_property', 'pc_0065', null,
  '{"read_only": ["status", "state", "paused_reason", "draft_source", "source", "draft_queries", "queries", "draft_config", "config", "draft_handoff", "handoff", "published_at", "first_run_at", "last_run_at"]}');

-- status and state show as coloured pills in tables and on the record
update meta.pc_0002 set options = options || '{"color_display": "pill"}'
where object_type_id = 'pc_0065' and api_name in ('status', 'state');
select meta._log_change('update_property', 'pc_0065', null, '{"color_display": {"status": "pill", "state": "pill"}}');
select meta.set_option_details('automations', 'status', 'draft', '{"color": "#d97706"}');
select meta.set_option_details('automations', 'status', 'published', '{"color": "#2563eb"}');
select meta.set_option_details('automations', 'state', 'on', '{"color": "#16a34a"}');
select meta.set_option_details('automations', 'state', 'off', '{"color": "#6b7280"}');
select meta.set_option_details('automations', 'state', 'paused', '{"color": "#dc2626"}');

-- Same as 0154, plus: automations link to nothing.
create or replace function meta.association_allowed(p_a text, p_b text) returns boolean
language sql immutable as $$
  select case
    when 'pc_0034' in (p_a, p_b) then least(p_a, p_b) <> greatest(p_a, p_b)
      and (case when p_a = 'pc_0034' then p_b else p_a end) in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0053', 'pc_0061', 'pc_0063')
    when least(p_a, p_b) = 'pc_0022' and greatest(p_a, p_b) = 'pc_0053' then false
    when 'pc_0000' in (p_a, p_b) then least(p_a, p_b) = 'pc_0000' and greatest(p_a, p_b) = 'pc_0006'
    when 'pc_0064' in (p_a, p_b) then least(p_a, p_b) = 'pc_0058' and greatest(p_a, p_b) = 'pc_0064'
    when p_a = 'pc_0051' then p_b = 'pc_0058'
    when p_b = 'pc_0051' then p_a = 'pc_0058'
    when p_a = 'pc_0058' then p_b = 'pc_0031'
    when p_b = 'pc_0058' then p_a = 'pc_0031'
    when 'pc_0055' in (p_a, p_b) then false
    when 'pc_0059' in (p_a, p_b) then false
    when 'pc_0065' in (p_a, p_b) then false
    when p_a = 'pc_0056' then p_b in ('pc_0010', 'pc_0011', 'pc_0060', 'pc_0061')
    when p_b = 'pc_0056' then p_a in ('pc_0010', 'pc_0011', 'pc_0060', 'pc_0061')
    when p_a = 'pc_0057' then p_b = 'pc_0022'
    when p_b = 'pc_0057' then p_a = 'pc_0022'
    when p_a = 'pc_0020' then p_b = 'pc_0021' or meta.is_line_parent(p_b)
    when p_b = 'pc_0020' then p_a = 'pc_0021' or meta.is_line_parent(p_a)
    when p_a in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033') then p_b not in (
      'pc_0030', 'pc_0031', 'pc_0032', 'pc_0033', 'pc_0020', 'pc_0052', 'pc_0060', 'pc_0061',
      'pc_0062', 'pc_0063', 'pc_0025', 'pc_0022', 'pc_0024', 'pc_0023')
    when p_b in ('pc_0030', 'pc_0031', 'pc_0032', 'pc_0033') then p_a not in (
      'pc_0020', 'pc_0052', 'pc_0060', 'pc_0061', 'pc_0062', 'pc_0063', 'pc_0025', 'pc_0022', 'pc_0024', 'pc_0023')
    else true
  end
$$;

-- ---- folders on views and landing pages -------------------------------------------

select meta.create_property(
  p_object => 'views', p_api_name => 'folder', p_label => 'Folder', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'One folder name, to group views.', p_is_native => true);
select meta.create_property(
  p_object => 'landing_pages', p_api_name => 'folder', p_label => 'Folder', p_type => 'text',
  p_options => '{"single_line": true}', p_description => 'One folder name, to group landing pages.', p_is_native => true);

-- ---- the automation user ------------------------------------------------------------

select meta.create_property(
  p_object => 'users', p_api_name => 'user_type', p_label => 'User type', p_type => 'dropdown',
  p_options => '{"single_value": true}',
  p_dropdown_options => '[{"api_value": "person", "label": "Person"}, {"api_value": "automation", "label": "Automation"}]',
  p_description => 'Automation: the user automations act as. It cannot sign in and cannot be changed or deleted.', p_is_native => true);
-- Existing users are people. Filled before the default is set: a default
-- makes the property required, and the required check covers existing rows.
update crm.pc_0000 set user_type = '{person}' where user_type is null or cardinality(user_type) = 0;
select meta.update_property(p_object => 'users', p_api_name => 'user_type',
  p_options => '{"single_value": true, "default_value": "person"}');
update meta.pc_0002 set read_only = true where object_type_id = 'pc_0000' and api_name = 'user_type';
select meta._log_change('update_property', 'pc_0000', null, '{"read_only": ["user_type"]}');

-- Users dropdowns (owners and the like) list people only: the automation user
-- is never an owner choice. Same as the baseline otherwise.
create or replace function meta._sync_user_options_for_property(p_property_id text) returns void
language plpgsql as $$
declare
  v_user record;
  v_label text;
  v_changed boolean := false;
begin
  for v_user in
    select pc_0000_id as id, coalesce(nullif(btrim(name), ''), pc_0000_id) as name from crm.pc_0000
    where record_status = 'active' and not coalesce(status, '{}') @> '{deactivated}'
      and not coalesce(user_type, '{}') @> '{automation}'
  loop
    v_label := left(v_user.name, 63);
    if exists (select 1 from meta.pc_0003 where property_id = p_property_id and lower(label) = lower(v_label) and api_value <> v_user.id) then
      v_label := left(v_user.name, 50) || ' (' || v_user.id || ')';
    end if;
    if exists (select 1 from meta.pc_0003 where property_id = p_property_id and api_value = v_user.id) then
      update meta.pc_0003 set label = v_label, record_status = 'active'
      where property_id = p_property_id and api_value = v_user.id and (label <> v_label or record_status <> 'active');
      v_changed := v_changed or found;
    else
      insert into meta.pc_0003 (property_id, api_value, label, display_order)
      values (p_property_id, v_user.id, v_label, (select coalesce(max(display_order), 0) + 1 from meta.pc_0003 where property_id = p_property_id));
      v_changed := true;
    end if;
  end loop;

  update meta.pc_0003 o set record_status = 'archived'
  from crm.pc_0000 u
  where o.property_id = p_property_id and o.api_value = u.pc_0000_id and o.record_status = 'active'
    and (u.record_status <> 'active' or coalesce(u.status, '{}') @> '{deactivated}' or coalesce(u.user_type, '{}') @> '{automation}');
  v_changed := v_changed or found;

  if v_changed then
    perform meta._apply_property_rules(p_property_id, false);
    perform meta._log_change('sync_user_options', (select object_type_id from meta.pc_0002 where pc_0002_id = p_property_id), p_property_id, '{}'::jsonb);
  end if;
end $$;

-- The automation user itself is made by the API the first time it starts
-- (ensureAutomationUser in api/src/automations/user.ts), not here: the SQL
-- tests need a database without users. It is never changed, archived or
-- deleted (the API refuses too; this holds for SQL as well, except in
-- migrations), and there is only ever one.
create or replace function meta.tg_users_automation_locked() returns trigger
language plpgsql as $$
begin
  if current_setting('crm.source', true) = 'migration' or current_user = 'pc_migrator' then
    return coalesce(new, old);
  end if;
  if tg_op = 'DELETE' and coalesce(old.user_type, '{}') @> '{automation}' then
    raise exception 'the automation user cannot be deleted' using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and coalesce(old.user_type, '{}') @> '{automation}' and (
       new.user_type is distinct from old.user_type or new.record_status is distinct from old.record_status
       or new.status is distinct from old.status or new.email is distinct from old.email) then
    raise exception 'the automation user cannot be changed' using errcode = 'check_violation';
  end if;
  if tg_op = 'UPDATE' and coalesce(new.user_type, '{}') @> '{automation}' and not coalesce(old.user_type, '{}') @> '{automation}' then
    raise exception 'a person cannot become the automation user' using errcode = 'check_violation';
  end if;
  if tg_op = 'INSERT' and coalesce(new.user_type, '{}') @> '{automation}'
     and exists (select 1 from crm.pc_0000 where user_type @> '{automation}') then
    raise exception 'there is only one automation user' using errcode = 'check_violation';
  end if;
  return coalesce(new, old);
end $$;
create trigger users_automation_locked before insert or update or delete on crm.pc_0000
  for each row execute function meta.tg_users_automation_locked();

-- The automation user has no roles: its power comes only from each
-- automation's scopes. A role given to it (the default role new users get,
-- or by hand) is dropped without error, so creating it never fails.
create or replace function meta.tg_role_assignments_no_automation() returns trigger
language plpgsql as $$
begin
  if new.user_id is not null and exists (select 1 from crm.pc_0000 where pc_0000_id = new.user_id and user_type @> '{automation}') then
    return null;
  end if;
  return new;
end $$;
create trigger role_assignments_no_automation before insert or update on auth.role_assignments
  for each row execute function meta.tg_role_assignments_no_automation();

-- ---- who changed a record -----------------------------------------------------------

alter table meta.record_history
  add column automation_id text default nullif(current_setting('crm.automation_id', true), ''),
  add column automation_run_id bigint default nullif(current_setting('crm.automation_run_id', true), '')::bigint;
create index record_history_automation_idx on meta.record_history (object_type_id, record_id, automation_id) where automation_id is not null;

-- ---- versions -----------------------------------------------------------------------

create table ui.automation_versions (
  id bigint generated always as identity primary key,
  automation_id text not null,
  kind text not null check (kind in ('draft', 'published')),
  source text not null,
  queries jsonb not null default '{}',
  config jsonb not null default '{}',
  handoff text,
  created_by text,
  created_at timestamptz not null default now()
);
create index automation_versions_idx on ui.automation_versions (automation_id, id desc);

-- ---- settings -----------------------------------------------------------------------

create table auth.automation_settings (
  id boolean primary key default true check (id),
  enabled boolean not null default true,
  automation_user_id text,
  full_days integer not null default 7 check (full_days between 0 and 365),
  partial_days integer not null default 90 check (partial_days between 0 and 3650),
  summary_days integer check (summary_days is null or summary_days between 1 and 36500),
  ai_connection text,
  ai_monthly_cap_usd numeric(12, 2),
  max_chain_depth integer not null default 5 check (max_chain_depth between 1 and 20),
  export_enabled boolean not null default false,
  export_connection text,
  export_prefix text not null default 'profitpad-automations',
  last_export_day date,
  last_export_error text,
  -- the built-in example automations were added (once, as drafts, off)
  examples_added boolean not null default false,
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into auth.automation_settings default values;

-- ---- runs and steps -----------------------------------------------------------------

create table auth.automation_runs (
  id bigint generated always as identity primary key,
  automation_id text not null,
  version_id bigint,
  draft boolean not null default false,
  dry_run boolean not null default false,
  trigger text not null check (trigger in ('record', 'criteria', 'schedule', 'webhook', 'email', 'view', 'automation', 'mcp', 'manual', 'test', 'replay', 'scheduled_run')),
  trigger_detail jsonb not null default '{}',
  object_type_id text,
  record_id text,
  acts_as text not null,
  started_by text,
  status text not null default 'queued' check (status in ('queued', 'running', 'waiting', 'succeeded', 'failed', 'canceled')),
  run_at timestamptz not null default now(),
  attempt integer not null default 0,
  locked_until timestamptz,
  chain_depth integer not null default 0,
  parent_run_id bigint,
  enrollment_id bigint,
  input jsonb,
  state jsonb not null default '{}',
  output jsonb,
  scopes_used text[] not null default '{}',
  records_touched jsonb not null default '[]',
  error text,
  ai_tokens integer not null default 0,
  ai_cost_usd numeric(12, 6) not null default 0,
  full_purged boolean not null default false,
  created_at timestamptz not null default now(),
  started_at timestamptz,
  finished_at timestamptz
);
create index automation_runs_due_idx on auth.automation_runs (run_at) where status in ('queued', 'waiting');
create index automation_runs_automation_idx on auth.automation_runs (automation_id, id desc);
create index automation_runs_record_idx on auth.automation_runs (object_type_id, record_id, id desc) where record_id is not null;
create index automation_runs_created_idx on auth.automation_runs (created_at);

create table auth.automation_steps (
  id bigint generated always as identity primary key,
  run_id bigint not null references auth.automation_runs (id) on delete cascade,
  seq integer not null,
  name text not null,
  kind text not null,
  status text not null check (status in ('ok', 'failed', 'dry_run', 'skipped', 'waiting')),
  started_at timestamptz not null default now(),
  ms integer,
  summary jsonb not null default '{}',
  detail jsonb,
  kept jsonb,
  error text,
  unique (run_id, seq)
);
create index automation_steps_started_idx on auth.automation_steps (started_at);

-- ---- enrollment ---------------------------------------------------------------------

create table auth.automation_enrollments (
  id bigint generated always as identity primary key,
  automation_id text not null,
  object_type_id text not null,
  record_id text not null,
  status text not null check (status in ('active', 'finished', 'unenrolled', 'failed')),
  matching boolean not null default true,
  times integer not null default 1,
  watch_values jsonb not null default '{}',
  run_id bigint,
  enrolled_at timestamptz not null default now(),
  left_at timestamptz,
  reason text,
  unique (automation_id, object_type_id, record_id)
);
create index automation_enrollments_record_idx on auth.automation_enrollments (object_type_id, record_id);

-- ---- record events --------------------------------------------------------------------

create table auth.automation_watch (
  automation_id text not null,
  object_type_id text not null,
  primary key (automation_id, object_type_id)
);
create index automation_watch_object_idx on auth.automation_watch (object_type_id);

create table meta.automation_outbox (
  id bigint generated always as identity primary key,
  txid bigint not null default txid_current(),
  history_id bigint not null,
  object_type_id text not null,
  record_id text not null,
  property text not null,
  old_value jsonb,
  new_value jsonb,
  changed_at timestamptz not null,
  changed_by text,
  source text,
  automation_id text,
  automation_run_id bigint
);

create or replace function meta.tg_automation_capture() returns trigger
language plpgsql security definer
set search_path to 'pg_catalog', 'public', 'pg_temp'
as $$
declare
  v_count integer;
begin
  insert into meta.automation_outbox (history_id, object_type_id, record_id, property, old_value, new_value, changed_at, changed_by, source, automation_id, automation_run_id)
  select n.id, n.object_type_id, n.record_id, n.property, n.old_value, n.new_value, n.changed_at, n.changed_by, n.source, n.automation_id, n.automation_run_id
  from new_rows n
  where n.object_type_id in (select w.object_type_id from auth.automation_watch w);
  get diagnostics v_count = row_count;
  if v_count > 0 then
    perform pg_notify('automation_outbox', '');
  end if;
  return null;
end $$;
create trigger automation_capture after insert on meta.record_history
  referencing new table as new_rows for each statement execute function meta.tg_automation_capture();

create table auth.automation_timers (
  automation_id text not null,
  trigger_index integer not null,
  next_at timestamptz not null,
  primary key (automation_id, trigger_index)
);
create index automation_timers_due_idx on auth.automation_timers (next_at);

-- ---- credentials and inbound webhooks ---------------------------------------------------

create table auth.automation_connections (
  id bigint generated always as identity primary key,
  name text not null unique check (name ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
  type text not null check (type in ('header', 'bearer', 'basic', 'query', 'anthropic', 'openai', 'gemini', 's3')),
  description text,
  settings jsonb not null default '{}',
  allowed_hosts text[] not null default '{}',
  secret bytea,
  secret_hint text,
  created_by text,
  created_at timestamptz not null default now(),
  updated_by text,
  updated_at timestamptz not null default now(),
  last_used_at timestamptz
);

create table auth.inbound_webhook_sources (
  id bigint generated always as identity primary key,
  key text not null unique check (key ~ '^[a-z0-9][a-z0-9_-]{0,62}$'),
  name text not null,
  path_token text not null unique,
  verification text not null default 'header' check (verification in ('header', 'hmac')),
  header_name text not null default 'X-Webhook-Secret',
  algorithm text not null default 'sha256' check (algorithm in ('sha256', 'sha1')),
  signature_prefix text not null default '',
  secret bytea,
  secret_hint text,
  enabled boolean not null default false,
  rate_per_minute integer not null default 60 check (rate_per_minute between 1 and 6000),
  last_received_at timestamptz,
  received_count bigint not null default 0,
  rejected_count bigint not null default 0,
  created_by text,
  created_at timestamptz not null default now(),
  updated_by text,
  updated_at timestamptz not null default now()
);

grant select, insert, update, delete on
  ui.automation_versions, auth.automation_settings, auth.automation_runs, auth.automation_steps,
  auth.automation_enrollments, auth.automation_watch, meta.automation_outbox, auth.automation_timers,
  auth.automation_connections, auth.inbound_webhook_sources
to pc_api;

-- Packages can ship automations (manifest "automations", api/src/packages.ts),
-- installed as drafts that are off.
alter table meta.package_items drop constraint package_items_kind_check;
alter table meta.package_items add constraint package_items_kind_check
  check (kind in ('object', 'property', 'option', 'option_scope', 'association_label', 'record', 'view', 'option_list', 'option_list_link', 'nav', 'integration', 'document_template', 'automation'));
