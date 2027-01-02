-- Which signal-cli this install runs, and the one it should (deploy/install/signal.txt,
-- api/src/sms/signal-version.ts). Signal stops taking old versions.
alter table auth.message_channels
  add column client_version text check (char_length(client_version) <= 50),
  add column client_newest text check (char_length(client_newest) <= 50),
  add column client_checked_at timestamptz,
  -- the version Signal refused, as too old; the Super Admins are told once
  add column client_refused text check (char_length(client_refused) <= 50);

alter table auth.notification_emails drop constraint notification_emails_kind_check;
alter table auth.notification_emails add constraint notification_emails_kind_check
  check (kind in ('mention', 'task_assigned', 'invite', 'api', 'test', 'sign_in_as', 'signing', 'call', 'whatsapp', 'signal'));
