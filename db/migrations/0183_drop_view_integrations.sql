-- View integrations are gone: views reach outside services through
-- automations (runAutomation), and document templates read read-only
-- automations instead of integrations ({"automation": "key", "input": ...}).
-- Automations gained callable.read_only (views call them without asking the
-- viewer) and callable.interactive (120 view calls a minute, for typing);
-- both live in the automation's config, so they need no column.
--
-- Both CRMs had no integration rows left when this was written (the defense
-- package moved its four to automations on 2026-11-30).

-- runs of a read-only automation that a document template draws with
alter table auth.automation_runs drop constraint automation_runs_trigger_check;
alter table auth.automation_runs add constraint automation_runs_trigger_check
  check (trigger in ('record', 'criteria', 'schedule', 'webhook', 'email', 'view', 'template', 'automation', 'mcp', 'manual', 'test', 'replay', 'scheduled_run', 'enroll'));

-- packages no longer create integrations
delete from meta.package_items where kind = 'integration';
alter table meta.package_items drop constraint package_items_kind_check;
alter table meta.package_items add constraint package_items_kind_check
  check (kind in ('object', 'property', 'option', 'option_scope', 'association_label', 'record', 'view', 'option_list', 'option_list_link', 'nav', 'document_template', 'automation'));

drop table auth.view_integrations;
