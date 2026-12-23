-- Which logged emails each user has opened, for the unread dot on the Emails
-- tab (api/src/email-reads.ts). Only incoming emails sent after this
-- migration ran, and after the user was added, can be unread: otherwise every
-- email already in the CRM would show a dot.

create table auth.email_reads (
  user_id text not null references crm.pc_0000 (pc_0000_id) on delete cascade,
  email_id text not null check (email_id ~ '^[0-9a-f]{10}$'),
  read_at timestamptz not null default now(),
  primary key (user_id, email_id)
);
grant select, insert, delete on auth.email_reads to pc_api;

-- One row: when the CRM started keeping track.
create table auth.email_reads_start (
  id boolean primary key default true check (id),
  since timestamptz not null default now()
);
insert into auth.email_reads_start (id) values (true);
grant select on auth.email_reads_start to pc_api;
