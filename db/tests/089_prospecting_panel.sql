-- Migration 0246: Prospecting keeps its SMS tab, and its rows have the updated
-- date. A view someone changed keeps what they changed. Rolled back.
\set ON_ERROR_STOP 1
begin;
do $t$
declare v record;
begin
  select * into v from crm.pc_0055 where slug = 'prospecting-lead-stages' and created_by = 'system:migration';
  if v.source !~ 'tabs="sms" hidden=\{tab !== ''sms''\}' or v.source ~ 'tab === ''sms'' &&' then raise exception 'the SMS tab is not kept'; end if;
  if v.source ~ 'lp-seg button\.on [^}]*font-weight' then raise exception 'the owner switch still goes bold'; end if;
  if v.queries::jsonb -> 'rows' ->> 'sql' !~ 'ct\.updated_at' then raise exception 'the rows have no updated date'; end if;
  if v.source <> v.draft_source or v.queries::jsonb <> v.draft_queries::jsonb then raise exception 'the draft differs from what is published'; end if;
  if exists (select 1 from crm.pc_0055 where slug = 'deals-board' and created_by = 'system:migration' and source ~ 'db-seg button\.on [^}]*font-weight') then raise exception 'the Deals board switch still goes bold'; end if;
end $t$;
update crm.pc_0055 set source = 'export default () => null', draft_source = null where slug = 'prospecting-lead-stages';
\ir ../migrations/0246_prospecting_panel.sql
do $t$ begin
  if (select source from crm.pc_0055 where slug = 'prospecting-lead-stages') <> 'export default () => null' then raise exception 'a changed view was touched'; end if;
  raise notice 'ok prospecting panel';
end $t$;
rollback;
