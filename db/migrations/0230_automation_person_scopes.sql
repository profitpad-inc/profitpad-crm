-- Runs started by a person keep the read and write scopes of the credential
-- that started them, also after a delay and in the runs they start. Null:
-- unknown, so the run is not resumed. Runs as the automation user do not use it.
alter table auth.automation_runs add column person_scopes text[]
  check (person_scopes <@ array['read', 'write']::text[]);

-- Runs still going keep the access they were started with (until now always
-- both), so nobody's delayed run stops at the update.
update auth.automation_runs set person_scopes = '{read,write}'
where acts_as <> 'automation' and status in ('queued', 'waiting', 'running');
