-- Emergency access (api/src/break-glass.ts, api/src/cli/break-glass.ts).
--
-- When Google or Microsoft sign-in is down, someone with shell access to the
-- server can issue a one-time link for an existing Super Admin. The link works
-- once, within 15 minutes, and opens a session that ends after one hour.
-- Issuing and using it are written to the security log, and every Super Admin
-- gets an email each time. There is no standing password login.

create table auth.break_glass_links (
  id bigserial primary key,
  user_id text not null check (user_id ~ '^[0-9a-f]{10}$'),
  token_hash bytea not null unique,
  reason text not null check (char_length(reason) between 5 and 500),
  -- who ran the command (their shell user name, as they gave it)
  issued_by text not null check (char_length(issued_by) <= 100),
  issued_at timestamptz not null default now(),
  expires_at timestamptz not null,
  used_at timestamptz,
  used_ip text check (char_length(used_ip) <= 64)
);
grant select, insert, update on auth.break_glass_links to pc_api;
grant usage on sequence auth.break_glass_links_id_seq to pc_api;
