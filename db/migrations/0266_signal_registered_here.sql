-- pcrm:online
-- Whether the Signal account was registered from the CRM, without a phone
-- (api/src/sms/signal-register.ts), or is linked to one.
alter table auth.message_channels add column registered_here boolean not null default false;
