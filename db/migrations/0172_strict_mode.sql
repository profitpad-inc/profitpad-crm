-- Strict mode (api/src/strict-mode.ts, Settings > Security).
--
-- Strict mode itself is PCRM_STRICT_MODE in the install's .env, read when the
-- API starts, so no CRM admin can turn it off. These tables hold what the
-- API needs around it:
--   auth.security_settings   one row: Strict mode as the API last saw it (so
--                            a change is logged once), the MCP switch,
--                            campaign open/click tracking, the idle timeout
--   auth.vendor_agreements   outside services an admin confirmed a data
--                            protection agreement (such as a BAA) with; in
--                            Strict mode nothing is sent to a service without
--                            one
--   auth.outbound_domains    in Strict mode, the only hosts webhooks and view
--                            integrations may call (a domain covers its
--                            subdomains)

create table auth.security_settings (
  id boolean primary key default true check (id),
  strict_mode boolean not null default false,
  -- when the API first started with Strict mode on (cleared when it is off)
  strict_mode_since timestamptz,
  -- outside AI apps may connect through the MCP server (oauth.ts, mcp.ts)
  mcp_enabled boolean not null default true,
  -- Postmark open and click tracking on campaign emails
  campaign_tracking boolean not null default true,
  -- sign out after this many minutes without a request (null: the built-in
  -- policy in auth.ts; Strict mode uses 30 when this is null)
  idle_minutes integer check (idle_minutes between 5 and 1440),
  updated_by text,
  updated_at timestamptz not null default now()
);
insert into auth.security_settings (id) values (true);
grant select, update on auth.security_settings to pc_api;

create table auth.vendor_agreements (
  vendor text primary key check (vendor in ('postmark', 'google_workspace', 'microsoft_365', 'zoom', 'anthropic', 'google_maps', 'stripe')),
  confirmed_by text not null check (char_length(confirmed_by) <= 100),
  confirmed_at timestamptz not null default now(),
  note text check (char_length(note) <= 500)
);
grant select, insert, update, delete on auth.vendor_agreements to pc_api;

create table auth.outbound_domains (
  domain text primary key check (domain = lower(domain) and domain ~ '^([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$' and char_length(domain) <= 253),
  added_by text not null check (char_length(added_by) <= 100),
  added_at timestamptz not null default now()
);
grant select, insert, delete on auth.outbound_domains to pc_api;
