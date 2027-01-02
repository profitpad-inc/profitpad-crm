-- Which signal-cli this install runs, and whether it is getting too old
-- (api/src/sms/signal-version.ts). Signal stops taking old versions.
alter table auth.message_channels
  add column client_version text check (char_length(client_version) <= 50),
  add column client_newest text check (char_length(client_newest) <= 50),
  add column client_checked_at timestamptz,
  -- when the first release after the one that runs came out
  add column client_behind_since timestamptz,
  -- the version Signal refused, as too old
  add column client_refused text check (char_length(client_refused) <= 50),
  -- what the Super Admins were last told, such as "old 0.14.11"
  add column client_told text check (char_length(client_told) <= 100);

alter table auth.notification_emails drop constraint notification_emails_kind_check;
alter table auth.notification_emails add constraint notification_emails_kind_check
  check (kind in ('mention', 'task_assigned', 'invite', 'api', 'test', 'sign_in_as', 'signing', 'call', 'whatsapp', 'signal'));
