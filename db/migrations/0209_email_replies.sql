-- Replies and forwards from the CRM (api/src/mailbox/reply.ts): the logged
-- email a sent one answers or forwards, so it goes out with that email's
-- Message-ID in In-Reply-To and References and lands in the same conversation
-- for everyone. Read when it is sent, which can be later (Send later).
alter table auth.mailbox_sends
  add column reply_to_email_id text check (reply_to_email_id ~ '^[0-9a-f]{10}$');
