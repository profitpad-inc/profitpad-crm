-- Enrolling records into an automation by hand (the Enroll records dialog on
-- an automation's page, POST /v1/automations/:key/enroll,
-- api/src/automations/enroll.ts): each enrolled record gets a run with
-- trigger 'enroll', acting as the automation user like a trigger's run, with
-- retries and the pause after repeated failures.

alter table auth.automation_runs drop constraint automation_runs_trigger_check;
alter table auth.automation_runs add constraint automation_runs_trigger_check
  check (trigger in ('record', 'criteria', 'schedule', 'webhook', 'email', 'view', 'automation', 'mcp', 'manual', 'test', 'replay', 'scheduled_run', 'enroll'));
