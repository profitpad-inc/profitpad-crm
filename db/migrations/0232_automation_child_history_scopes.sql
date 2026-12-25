-- The scopes of the child versions that gave a run data while it waited for
-- them (runAutomation), for who may read the run's details. New runs start
-- with none; null (runs from before) means unknown.
alter table auth.automation_runs add column child_history_scopes text[];
