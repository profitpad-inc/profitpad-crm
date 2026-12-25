-- NULL means the requirements of any historical child calls are unknown.
-- New writers explicitly initialize the array; old writers leave it NULL.
alter table auth.automation_runs add column child_history_scopes text[];
