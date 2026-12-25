-- Person-started runs retain the initiating credential's effective CRM scopes.
-- NULL leaves authority unknown for old runs; the worker refuses to resume them
-- as a person. Runs as the automation user do not use this column.
alter table auth.automation_runs add column person_scopes text[]
  check (person_scopes <@ array['read', 'write']::text[]);
