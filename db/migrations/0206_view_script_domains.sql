-- Views: allowed script domains (the user's request, 2026-12-08; design in
-- docs/plans/view-outside-code.md, parts 2 and 3). Super Admins list the
-- domains custom views may load scripts, styles, fonts, images and modules
-- from and connect to (Settings > Security > View script domains). The view
-- frame's Content-Security-Policy is built from the allowed rows on every
-- load (api/src/view-outside-code.ts). An AI building a view may only ask
-- for one (MCP request_view_domain): that adds a 'requested' row, which does
-- nothing until a Super Admin allows it. In Strict mode a domain must also
-- be on auth.outbound_domains.

create table auth.view_script_domains (
  domain text primary key check (domain = lower(domain) and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' and char_length(domain) <= 253),
  status text not null check (status in ('requested', 'allowed')),
  -- why it was asked for (the AI's reason) or a Super Admin's note
  note text check (char_length(note) <= 500),
  requested_by text check (char_length(requested_by) <= 100),
  requested_at timestamptz,
  added_by text check (char_length(added_by) <= 100),
  added_at timestamptz,
  check (status <> 'allowed' or (added_by is not null and added_at is not null))
);
grant select, insert, update, delete on auth.view_script_domains to pc_api;
