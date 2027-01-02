-- Security alert emails to the Super Admins (api/src/security-alerts.ts).

-- The Super Admins the last check saw: anyone not in it is new. Empty until
-- the first check, which fills it without emailing anyone.
create table auth.known_super_admins (
  user_id text primary key check (user_id ~ '^[0-9a-f]{10}$'),
  seen_at timestamptz not null default now()
);

-- When each alert last went out, so the same events are never told twice.
-- key: whom it is about (an export alert's user or API key), 'history' for change
-- history that is turned off, or '' for one alert in all.
create table auth.security_alerts (
  kind text not null check (kind in ('failed_sign_ins', 'exports', 'audit_log')),
  key text not null default '',
  sent_at timestamptz not null default now(),
  primary key (kind, key)
);

-- The browsers each user has signed in from (a random value in a cookie, kept
-- here as a hash): a sign-in from another one emails the user.
create table auth.known_devices (
  user_id text not null check (user_id ~ '^[0-9a-f]{10}$'),
  device_hash bytea not null,
  created_at timestamptz not null default now(),
  last_used_at timestamptz not null default now(),
  primary key (user_id, device_hash)
);

grant select, insert, update, delete on auth.known_super_admins, auth.security_alerts, auth.known_devices to pc_api;
