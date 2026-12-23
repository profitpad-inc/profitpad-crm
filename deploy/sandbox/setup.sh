#!/usr/bin/env bash
# First-time setup of the public sandbox CRM (sandbox.profitpad.com) on
# ProfitPad's own server, beside the live, defense and health installs, in
# its own folder, containers (pc-sandbox-*), volumes (pcrm_sandbox_*) and
# database. See docs/sandbox.md; the server's values are in LOCAL.md.
#
# Run on the server as root from a folder holding this file and the rest of
# deploy/sandbox/, plus scripts/generate_sample_data.py, scripts/landing-pages/
# and scripts/sample-views/ (scripts/deploy.sh sandbox --setup copies them):
#   sudo bash setup.sh          set up the install, the weekly wipe and nginx
#   sudo bash setup.sh keys     copy the keys from the live CRM again (after
#                               they change there), then restart the API
#
# The sandbox shares nothing with the live CRM but these values, copied from
# it into the sandbox's own .env (root only, never in git):
#   - Google and Microsoft sign-in (the same OAuth apps: they must list
#     https://sandbox.profitpad.com/v1/auth/{google,microsoft}/callback)
#   - the Anthropic key, the Google Maps server key, the Maps browser key and
#     Map ID, the Postmark server token, stream IDs and sender
#     (from names and addresses, mailing address), the Twilio
#     Account SID and Auth Token (PCRM_SANDBOX_*,
#     which the sandbox API writes into its own database when it starts)
# The number it texts from is its own, on the same Twilio account: set
# PCRM_SANDBOX_TWILIO_FROM (+1...) and PCRM_SANDBOX_TWILIO_SERVICE (its
# Messaging Service SID, if it has one) in the sandbox's .env by hand; copying
# the keys again keeps them. Texting stays off without a number.
# Its MASTER_ENCRYPTION_KEY, database passwords and file key are its own.
set -euo pipefail

dir=/opt/profitpad-sandbox-crm
live=/opt/profitpad-crm
live_api=pc-api
domain=sandbox.profitpad.com
port=8084
repo=profitpad-inc/profitpad-crm
src="$(cd "$(dirname "$0")" && pwd)"

die() { echo "sandbox setup: $*" >&2; exit 1; }
say() { printf '%s  %s\n' "$(date -u +%H:%M:%S)" "$*"; }
[[ $EUID -eq 0 ]] || die "run as root (sudo)"
env_of() { grep -E "^$2=" "$1" | tail -n 1 | cut -d= -f2- || true; }

# The live CRM's keys, read inside its API container (which holds the key
# that opens them) and written straight into the sandbox's .env: they are
# never printed.
live_keys() {
  docker exec -i "$live_api" node --import tsx --input-type=module <<'JS'
const { open } = await import('/app/src/secret-box.ts');
const { pool } = await import('/app/src/db.ts');
const one = async (sql) => (await pool.query(sql)).rows[0] ?? {};
const unseal = (b) => { try { return b ? open(b) : ''; } catch { return ''; } };
const card = await one('select anthropic_key from auth.card_scan_settings');
const addr = await one('select google_key, maps_browser_key, maps_map_id from auth.address_settings');
const mail = await one('select server_token, from_address, from_name, marketing_from_address, marketing_from_name, mailing_address, broadcast_stream, transactional_stream from auth.email_settings');
const text = await one('select account_sid, auth_token from auth.twilio_account');
const clean = (v) => String(v ?? '').replace(/[\r\n]/g, ' ').trim();
const out = {
  PCRM_SANDBOX_ANTHROPIC_KEY: unseal(card.anthropic_key),
  PCRM_SANDBOX_GOOGLE_MAPS_KEY: unseal(addr.google_key),
  PCRM_SANDBOX_MAPS_BROWSER_KEY: addr.maps_browser_key,
  PCRM_SANDBOX_MAPS_MAP_ID: addr.maps_map_id,
  PCRM_SANDBOX_POSTMARK_TOKEN: unseal(mail.server_token),
  PCRM_SANDBOX_EMAIL_FROM: mail.from_address,
  PCRM_SANDBOX_EMAIL_FROM_NAME: mail.from_name,
  PCRM_SANDBOX_EMAIL_MARKETING_FROM: mail.marketing_from_address,
  PCRM_SANDBOX_EMAIL_MARKETING_FROM_NAME: mail.marketing_from_name,
  // base64: a postal address has several lines, and .env values have one
  PCRM_SANDBOX_EMAIL_MAILING_ADDRESS_B64: Buffer.from(mail.mailing_address ?? '').toString('base64'),
  PCRM_SANDBOX_EMAIL_BROADCAST_STREAM: mail.broadcast_stream,
  PCRM_SANDBOX_EMAIL_TRANSACTIONAL_STREAM: mail.transactional_stream,
  PCRM_SANDBOX_TWILIO_SID: text.account_sid,
  PCRM_SANDBOX_TWILIO_TOKEN: unseal(text.auth_token)
};
for (const [k, v] of Object.entries(out)) console.log(`${k}=${clean(v)}`);
await pool.end();
JS
}

# Replaces the PCRM_SANDBOX_* keys (and the sign-in keys) in the sandbox's
# .env with the live CRM's; says which were found, never their values.
copy_keys() {
  local tmp keys k v
  docker inspect "$live_api" >/dev/null 2>&1 || die "the live CRM's API ($live_api) is not running"
  keys="$(live_keys)" || die "could not read the keys from the live CRM"
  umask 077
  tmp="$(mktemp "$dir/.env.XXXXXX")"
  grep -vE '^(PCRM_SANDBOX_(ANTHROPIC_KEY|GOOGLE_MAPS_KEY|MAPS_BROWSER_KEY|MAPS_MAP_ID|POSTMARK_TOKEN|EMAIL_FROM|EMAIL_FROM_NAME|EMAIL_MARKETING_FROM|EMAIL_MARKETING_FROM_NAME|EMAIL_MAILING_ADDRESS_B64|EMAIL_BROADCAST_STREAM|EMAIL_TRANSACTIONAL_STREAM|TWILIO_SID|TWILIO_TOKEN)|GOOGLE_CLIENT_ID|GOOGLE_CLIENT_SECRET|MICROSOFT_CLIENT_ID|MICROSOFT_CLIENT_SECRET)=' "$dir/.env" > "$tmp"
  {
    echo
    echo "# sign-in: the live CRM's OAuth apps (setup.sh keys copies them again)"
    for k in GOOGLE_CLIENT_ID GOOGLE_CLIENT_SECRET MICROSOFT_CLIENT_ID MICROSOFT_CLIENT_SECRET; do
      echo "$k=$(env_of "$live/.env" "$k")"
    done
    echo "# the live CRM's keys, written into the sandbox's database at every start"
    echo "$keys"
  } >> "$tmp"
  chmod 600 "$tmp"
  mv -f "$tmp" "$dir/.env"
  for k in GOOGLE_CLIENT_SECRET MICROSOFT_CLIENT_SECRET PCRM_SANDBOX_ANTHROPIC_KEY PCRM_SANDBOX_GOOGLE_MAPS_KEY \
    PCRM_SANDBOX_MAPS_BROWSER_KEY PCRM_SANDBOX_MAPS_MAP_ID PCRM_SANDBOX_POSTMARK_TOKEN PCRM_SANDBOX_EMAIL_FROM \
    PCRM_SANDBOX_EMAIL_MARKETING_FROM PCRM_SANDBOX_EMAIL_MARKETING_FROM_NAME PCRM_SANDBOX_EMAIL_MAILING_ADDRESS_B64 \
    PCRM_SANDBOX_EMAIL_BROADCAST_STREAM PCRM_SANDBOX_EMAIL_TRANSACTIONAL_STREAM \
    PCRM_SANDBOX_TWILIO_SID PCRM_SANDBOX_TWILIO_TOKEN PCRM_SANDBOX_TWILIO_FROM PCRM_SANDBOX_TWILIO_SERVICE; do
    v="$(env_of "$dir/.env" "$k")"
    if [[ -n "$v" ]]; then say "  $k: found"; else say "  $k: MISSING"; fi
  done
}

if [[ "${1:-}" == keys ]]; then
  [[ -f "$dir/.env" ]] || die "no sandbox install in $dir yet: sudo bash setup.sh"
  say "copying the keys from the live CRM"
  copy_keys
  (cd "$dir" && docker compose up -d </dev/null)
  say "done; the API restarted with the new keys"
  exit 0
fi

# ---- checks ------------------------------------------------------------------------
[[ ! -f "$dir/.env" ]] || die "already set up in $dir; update it with ./scripts/deploy.sh sandbox, copy keys again with: sudo bash setup.sh keys"
[[ -f "$live/.env" ]] || die "no live CRM in $live to copy the sign-in keys from"
for f in reset.sh docker-compose.override.yml profitpad-sandbox-reset.service profitpad-sandbox-reset.timer nginx-sandbox.conf generate_sample_data.py; do
  [[ -f "$src/$f" ]] || die "$f is missing next to setup.sh"
done
for d in landing-pages sample-views; do [[ -d "$src/$d" ]] || die "$d/ is missing next to setup.sh"; done
if ss -ltn | awk '{print $4}' | grep -qE "(^|:)$port\$"; then die "port $port is in use on this server"; fi
command -v python3 >/dev/null || die "python3 is needed for the sample data"

# ---- the install's folder ----------------------------------------------------------
say "setting up $dir"
mkdir -p "$dir" /var/lib/profitpad-crm/pg-installs-sandbox
cp "$src/reset.sh" "$src/generate_sample_data.py" "$src/docker-compose.override.yml" "$dir/"
rm -rf "$dir/landing-pages" "$dir/sample-views" && cp -r "$src/landing-pages" "$src/sample-views" "$dir/"
chmod 700 "$dir/reset.sh"

rand_hex() { openssl rand -hex 24; }
rand_b64() { openssl rand -base64 32; }
umask 077
echo "POSTGRES_PASSWORD=$(rand_hex)" > "$dir/db.env"
cat > "$dir/.env" <<EOF
# The public sandbox CRM (deploy/sandbox/setup.sh; docs/sandbox.md).
# Wiped every Sunday 00:00 UTC by reset.sh (profitpad-sandbox-reset.timer).

PCRM_URL=https://$domain
PCRM_SITE_ADDRESS=:80
PCRM_CADDY_TLS=off
PCRM_VERSION=latest
# names the containers (pc-sandbox-*) and volumes (pcrm_sandbox_*); reset.sh
# refuses to run without it. Never change it.
PCRM_INSTANCE=sandbox
MCP_SERVER_NAME=ProfitPad CRM Sandbox

PGPASSWORD=$(rand_hex)
FILES_URL_KEY=$(rand_b64)
MASTER_ENCRYPTION_KEY=$(rand_b64)

# Sandbox mode (api/src/sandbox-mode.ts): anyone who signs in is an admin, a
# few settings are locked, and the UI shows the weekly wipe banner. Read when
# the API starts. Never on any other install.
PCRM_SANDBOX_MODE=1
# Outbound email on, but only to the address the signed-in person signed in
# with (api/src/sandbox-mode.ts, sandboxEmailRefusal)
PCRM_SANDBOX_EMAIL_ENABLED=1
# Daily limits on ProfitPad's paid keys (sandboxUse); these are the defaults
PCRM_SANDBOX_CLAUDE_PER_USER_DAY=20
PCRM_SANDBOX_CLAUDE_PER_DAY=200
PCRM_SANDBOX_MAPS_PER_USER_DAY=300
PCRM_SANDBOX_MAPS_PER_DAY=3000
PCRM_SANDBOX_SMS_PER_USER_DAY=5
PCRM_SANDBOX_SMS_PER_DAY=50

# no Strict mode, no backups: everything is wiped every week anyway
PCRM_STRICT_MODE=
PCRM_BACKUP_TARGET=

# Postgres plans on 1 GB, and does not count as an install for the others
# (docker-compose.override.yml)
PCRM_PG_MEMORY_MB=1024
EOF
chmod 600 "$dir/.env" "$dir/db.env"
umask 022
say "copying the keys from the live CRM"
copy_keys

# ---- start it (install.sh from the newest release, as for every install) ------------
say "downloading install.sh"
curl -fsSL --retry 6 --retry-delay 5 "https://github.com/$repo/releases/latest/download/install.sh" -o "$dir/install.sh"
say "starting the sandbox"
(cd "$dir" && PCRM_BEHIND_PROXY=$port bash install.sh </dev/null)

# ---- the weekly wipe ---------------------------------------------------------------
say "installing profitpad-sandbox-reset.timer (Sundays 00:00 UTC)"
install -m 644 "$src/profitpad-sandbox-reset.service" "$src/profitpad-sandbox-reset.timer" /etc/systemd/system/
systemctl daemon-reload
systemctl enable --now profitpad-sandbox-reset.timer

# ---- nginx (plain HTTP until DNS is in place and certbot adds HTTPS) -----------------
site=/etc/nginx/sites-available/$domain
if [[ -f "$site" ]]; then
  say "keeping the nginx site that is already there ($site)"
else
  install -m 644 "$src/nginx-sandbox.conf" "$site"
  ln -sf "$site" "/etc/nginx/sites-enabled/$domain"
  nginx -t && systemctl reload nginx
  say "nginx serves http://$domain"
fi

# ---- the first fill, through the same script as every Sunday --------------------------
say "first reset (also the test of reset.sh)"
systemctl start profitpad-sandbox-reset.service
say "done. Next wipe: $(systemctl show profitpad-sandbox-reset.timer -p NextElapseUSecRealtime --value)"
echo "Once $domain resolves to this server: sudo certbot --nginx -d $domain"
