-- A switch per channel: whether someone new who writes on WhatsApp or Signal
-- becomes a contact (api/src/sms/send.ts, newContact). Off to begin with: a
-- linked Signal account may also get messages that are nobody's business.
alter table auth.message_channels add column create_contacts boolean not null default false;
