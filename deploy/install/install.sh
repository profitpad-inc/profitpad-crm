#!/usr/bin/env bash
# Installs or updates ProfitPad CRM in the current folder, from published
# images (nothing to clone or build). Needs Docker with the compose plugin.
#
#   mkdir -p /opt/profitpad-crm && cd /opt/profitpad-crm
#   curl -fsSLO --retry 6 --retry-delay 5 https://github.com/profitpad-inc/profitpad-crm/releases/latest/download/install.sh
#   sudo bash install.sh
#
# First run: asks for the address, the sign-in provider, Strict mode (for
# health records, docs/hipaa.md), a bucket for nightly backups and the first
# admin, writes .env and db.env with new random passwords and keys, and starts
# everything. Later runs fetch the release's docker-compose.yml, pull the new
# images and restart; .env and db.env are never overwritten. Safe to run again
# after a failed start: it picks up where it stopped.
#
# PCRM_VERSION=1.4.0 bash install.sh   pins a release (also saved in .env);
#                                      main follows every push to main
# By default (first run) Caddy serves plain HTTP on 127.0.0.1:8080 (the
# next free port if that one is taken, written to
# docker-compose.override.yml), and this server's own reverse proxy (nginx,
# Traefik) does HTTPS on 80 and 443, so those ports stay free for anything
# else on the server.
# PCRM_BEHIND_PROXY=8090 bash install.sh
#                                      first run only: start from another port
# PCRM_BEHIND_PROXY=off bash install.sh
#                                      first run only: no reverse proxy; Caddy
#                                      takes ports 80 and 443 and gets the
#                                      HTTPS certificate itself
# PCRM_INSTANCE=demo bash install.sh   first run only: a second install on a
#                                      server that already has one, in its
#                                      own folder. Names its containers
#                                      (pc-demo-api) and volumes
#                                      (pcrm_demo_files); saved in .env
# PCRM_PG_MEMORY_MB=4096 bash install.sh
#                                      first run only: saves PCRM_PG_MEMORY_MB
#                                      in .env, so Postgres plans on this much
#                                      memory instead of its share of the
#                                      server's (worked out at every start)
#
# Backups: with PCRM_BACKUP_TARGET in .env, every run installs (or updates) a
# systemd timer, profitpad-crm-backup.timer (profitpad-crm-<instance>-backup
# for a named install), that backs up and uploads every night at
# PCRM_BACKUP_TIME (UTC, default 02:30). Without it, the timer is removed.
set -euo pipefail

repo=profitpad-inc/profitpad-crm
die() { echo "install: $*" >&2; exit 1; }
# answers come from the terminal even when the script itself arrives on stdin
ask() {
  local reply
  if { : </dev/tty; } 2>/dev/null; then read -r -p "$1" reply </dev/tty; else read -r reply; fi
  printf '%s' "$reply"
}
yes_no() { case "$1" in y|Y|yes|Yes|YES) return 0 ;; *) return 1 ;; esac; }
rand_hex() { openssl rand -hex 24; }
rand_b64() { openssl rand -base64 32; }

command -v docker >/dev/null || die "Docker is not installed (https://docs.docker.com/engine/install/)"
docker compose version >/dev/null 2>&1 || die "the Docker compose plugin is not installed"
command -v openssl >/dev/null || die "openssl is not installed"

# value of KEY in .env, if any
env_value() { [[ -f .env ]] && grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- || true; }

# Postgres memory is worked out by the db container each time it starts
# (docker-compose.yml). Installs from before that had it written into .env
# once, under this comment; those lines are taken out so the container's
# sizing applies. Values a person set by hand (no such comment) are kept.
pg_marker='^# Postgres memory, set at install for a '
drop_installer_pg_settings() {
  [[ -f .env ]] && grep -qE "$pg_marker" .env || return 0
  sed -i.bak -E \
    -e "/$pg_marker/d" \
    -e '/^# Change them for a different server size/d' \
    -e '/^PCRM_PG_(SHARED_BUFFERS|EFFECTIVE_CACHE_SIZE|WORK_MEM|MAINTENANCE_WORK_MEM)=/d' \
    .env && rm -f .env.bak
  echo "Postgres memory is now worked out when the database starts; removed the sizes the installer had written to .env"
}

# Is something already listening on this TCP port? This install's own web
# container holding it does not count (an update recreates it).
port_taken() {
  local p="$1"
  if docker port "pc${instance:+-$instance}-web" 80/tcp 2>/dev/null | grep -qE "(^|:)$p\$"; then return 1; fi
  if docker port "pc${instance:+-$instance}-web" 443/tcp 2>/dev/null | grep -qE "(^|:)$p\$"; then return 1; fi
  if command -v ss >/dev/null; then
    ss -Hltn "sport = :$p" 2>/dev/null | grep -q .
  elif command -v lsof >/dev/null; then
    lsof -nP -iTCP:"$p" -sTCP:LISTEN >/dev/null 2>&1
  else
    (exec 3<>"/dev/tcp/127.0.0.1/$p") 2>/dev/null
  fi
}
free_port_from() {
  local p="$1"
  for _ in $(seq 1 50); do
    port_taken "$p" || { echo "$p"; return 0; }
    p=$((p + 1))
  done
  die "no free port between $1 and $((p - 1)); set PCRM_BEHIND_PROXY to one that is free"
}
write_override() {
  cat > docker-compose.override.yml <<EOF
# Behind this server's own reverse proxy (install.sh PCRM_BEHIND_PROXY):
# Caddy serves plain HTTP on 127.0.0.1:$1, the proxy does HTTPS. Add your
# own changes below; install.sh only rewrites the port when it is taken.
services:
  web:
    ports: !override
      - "127.0.0.1:$1:80"
EOF
}

saved_instance="$(env_value PCRM_INSTANCE)"
instance="${PCRM_INSTANCE:-$saved_instance}"
[[ -z "$instance" || "$instance" =~ ^[a-z0-9]+$ ]] || die "PCRM_INSTANCE must be lowercase letters and digits only, e.g. demo"
if [[ -f .env && "$instance" != "$saved_instance" ]]; then
  die "this install is named '${saved_instance:-(none)}' in .env; the name cannot change after the first start (its data is in volumes named after it)"
fi
if [[ ! -f .env ]]; then
  # A fresh folder must not take over another install's containers or data.
  db_volume="pcrm${instance:+_$instance}_db_data"
  if docker volume inspect "$db_volume" >/dev/null 2>&1 || docker container inspect "pc${instance:+-$instance}-db" >/dev/null 2>&1; then
    if [[ -z "$instance" ]]; then
      die "another ProfitPad install on this server already uses the default names. Run this in the folder of that install to update it, or start a second one with: sudo PCRM_INSTANCE=demo bash install.sh"
    fi
    die "an install named '$instance' already exists on this server (volume $db_volume). Run this in its folder, or pick another name"
  fi
fi

version="${PCRM_VERSION:-$(env_value PCRM_VERSION)}"
if [[ "$version" == main ]]; then
  compose_url="https://raw.githubusercontent.com/$repo/main/deploy/install/docker-compose.yml"
elif [[ "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  compose_url="https://github.com/$repo/releases/download/v${version}/docker-compose.yml"
else
  # latest, or a major version such as 1: the newest release's compose file
  compose_url="https://github.com/$repo/releases/latest/download/docker-compose.yml"
fi
# testing an unreleased compose file: PCRM_COMPOSE_URL=file:///path/docker-compose.yml
compose_url="${PCRM_COMPOSE_URL:-$compose_url}"
# behind this server's reverse proxy on 8080 unless told otherwise
proxy_port="${PCRM_BEHIND_PROXY:-8080}"
[[ "$proxy_port" == off ]] && proxy_port=""
[[ -z "$proxy_port" || "$proxy_port" =~ ^[0-9]+$ ]] || die "PCRM_BEHIND_PROXY must be a port number or off"
echo "fetching docker-compose.yml"
# --retry: GitHub's downloads sometimes time out (502, 503, 504) for a while
curl -fsSL --retry 6 --retry-delay 5 "$compose_url" -o docker-compose.yml.new \
  || die "could not download $compose_url (GitHub may be having trouble; run this again in a few minutes)"
if [[ -n "$instance" ]] && ! grep -q PCRM_INSTANCE docker-compose.yml.new; then
  rm -f docker-compose.yml.new
  die "this release's docker-compose.yml cannot run a second install (PCRM_INSTANCE); use a newer release"
fi
mv docker-compose.yml.new docker-compose.yml

if [[ ! -f .env ]]; then
  if [[ -n "$proxy_port" ]]; then
    wanted="$proxy_port"
    proxy_port="$(free_port_from "$wanted")"
    [[ "$proxy_port" == "$wanted" ]] || echo "port $wanted is in use on this server; using $proxy_port instead"
  else
    for p in 80 443; do
      port_taken "$p" && die "port $p is already in use (another web server?). To run behind it, start again without PCRM_BEHIND_PROXY=off: sudo bash install.sh"
    done
  fi

  echo
  if [[ -n "$proxy_port" ]]; then
    echo "The CRM's address, e.g. crm.example.com. Your reverse proxy serves it"
    echo "over HTTPS and forwards it to http://127.0.0.1:$proxy_port."
  else
    echo "The CRM's address, e.g. crm.example.com. Point its DNS (an A record) at"
    echo "this server first: the HTTPS certificate is requested on first start."
  fi
  domain="$(ask 'Address: ')"
  domain="${domain#https://}"; domain="${domain#http://}"; domain="${domain%/}"
  [[ -n "$domain" ]] || die "an address is needed"

  echo
  echo "People sign in with Google or Microsoft (there are no passwords)."
  echo "  1) Google   2) Microsoft   3) both"
  choice="$(ask 'Sign-in [1/2/3]: ')"
  case "$choice" in
    1|g|G|google|Google) use_google=true; use_ms=false ;;
    2|m|M|microsoft|Microsoft) use_google=false; use_ms=true ;;
    3|b|B|both|Both) use_google=true; use_ms=true ;;
    *) die "answer 1, 2 or 3" ;;
  esac
  google_id=""; google_secret=""; ms_id=""; ms_secret=""
  if $use_google; then
    echo
    echo "Google: an OAuth client of type Web application, with the redirect URI"
    echo "  https://$domain/v1/auth/google/callback"
    echo "Leave blank to fill in .env later."
    google_id="$(ask 'Google client ID: ')"
    [[ -n "$google_id" ]] && google_secret="$(ask 'Google client secret: ')"
  fi
  if $use_ms; then
    echo
    echo "Microsoft: an Entra app registration with the Web redirect URI"
    echo "  https://$domain/v1/auth/microsoft/callback"
    echo "Leave blank to fill in .env later."
    ms_id="$(ask 'Microsoft application (client) ID: ')"
    [[ -n "$ms_id" ]] && ms_secret="$(ask 'Microsoft client secret: ')"
  fi

  echo
  echo "Strict mode is for a CRM that holds health records (PHI) or other sensitive"
  echo "data (docs/hipaa.md). While it is on, nothing is sent to an outside service"
  echo "until an admin confirms an agreement (such as a BAA) with it, webhooks and"
  echo "view integrations reach only allowed domains, the MCP server and campaign"
  echo "tracking start off, and idle sessions end after 30 minutes. Only this"
  echo "server's .env can turn it off, not an admin in the CRM."
  strict=""
  yes_no "$(ask 'Turn on Strict mode? [y/N]: ')" && strict=1

  echo
  echo "Nightly backups: the database and the stored files, encrypted, uploaded to a"
  echo "bucket you own: s3://bucket/folder (AWS S3 or S3-compatible storage) or"
  echo "gs://bucket/folder (Google Cloud Storage). Leave blank to set up later"
  echo "(docs/self-hosting.md, Backups)."
  backup_target="$(ask 'Backup bucket: ')"
  s3_endpoint=""; s3_region=""; s3_key=""; s3_secret=""; gcs_key_file=""
  case "$backup_target" in
    "") ;;
    s3://?*)
      s3_endpoint="$(ask 'S3 endpoint (blank for AWS, e.g. https://s3.example.com otherwise): ')"
      s3_region="$(ask 'Region (e.g. us-east-1): ')"
      s3_key="$(ask 'Access key ID (blank to use the server'"'"'s IAM role): ')"
      [[ -n "$s3_key" ]] && s3_secret="$(ask 'Secret access key: ')"
      ;;
    gs://?*)
      gcs_key_file="$(ask 'Service account key file in this folder (blank to use the VM'"'"'s service account): ')"
      [[ -z "$gcs_key_file" || -f "$gcs_key_file" ]] || die "$gcs_key_file not found"
      [[ -z "$gcs_key_file" ]] || chmod 600 "$gcs_key_file"
      ;;
    *) die "the bucket must look like s3://bucket/folder or gs://bucket/folder" ;;
  esac

  site_address="$domain"
  caddy_tls=on
  [[ -n "$proxy_port" ]] && { site_address=":80"; caddy_tls=off; }
  umask 077
  cat > .env <<EOF
# ProfitPad CRM settings (docs/self-hosting.md lists the optional ones).
# Back this file up: the keys below cannot be recovered from the server.

# the address people open; the UI and the API share it
PCRM_URL=https://$domain
# what Caddy listens on: the address (it then handles HTTPS itself), or :80
# behind your own reverse proxy
PCRM_SITE_ADDRESS=$site_address
# on when Caddy does HTTPS itself (TLS 1.2+ only, strong ciphers); always off
# with PCRM_SITE_ADDRESS=:80, where your reverse proxy does TLS
PCRM_CADDY_TLS=$caddy_tls
# release to run: latest, a major version (1), an exact one (1.4.0) or main
PCRM_VERSION=${version:-latest}
# names this install's containers and volumes when a server has more than
# one (empty: pc-api, pcrm_files). Never change it after the first start.
PCRM_INSTANCE=$instance

# the API's database password (the migrate step sets the login to match)
PGPASSWORD=$(rand_hex)

# Keep these. Changing FILES_URL_KEY breaks file links already shared;
# changing MASTER_ENCRYPTION_KEY makes every stored secret unreadable.
FILES_URL_KEY=$(rand_b64)
MASTER_ENCRYPTION_KEY=$(rand_b64)

# sign-in (one or both); restart after filling in: docker compose up -d
GOOGLE_CLIENT_ID=$google_id
GOOGLE_CLIENT_SECRET=$google_secret
MICROSOFT_CLIENT_ID=$ms_id
MICROSOFT_CLIENT_SECRET=$ms_secret

# Strict mode, for health records and other sensitive data (docs/hipaa.md):
# 1 is on. Read when the API starts: after changing it, sudo docker compose up -d
PCRM_STRICT_MODE=$strict

# Nightly backups (docs/self-hosting.md, Backups): s3://bucket/folder or
# gs://bucket/folder; empty is off. After changing these: sudo bash install.sh
PCRM_BACKUP_TARGET=$backup_target
# Encrypts every backup. Keep a copy away from this server (a password
# manager): without it no backup can be restored.
PCRM_BACKUP_PASSPHRASE=$(openssl rand -hex 32)
# days to keep backups in the bucket (0 keeps everything)
PCRM_BACKUP_RETENTION_DAYS=30
# when the backup runs, UTC
PCRM_BACKUP_TIME=02:30
# S3: endpoint and region (blank endpoint is AWS); no keys uses the server's role
PCRM_BACKUP_S3_ENDPOINT=$s3_endpoint
PCRM_BACKUP_S3_REGION=$s3_region
PCRM_BACKUP_S3_ACCESS_KEY_ID=$s3_key
PCRM_BACKUP_S3_SECRET_ACCESS_KEY=$s3_secret
# GCS: a service account key file in this folder; blank uses the VM's account
PCRM_BACKUP_GCS_KEY_FILE=$gcs_key_file
EOF
  if [[ -n "${PCRM_PG_MEMORY_MB:-}" ]]; then
    {
      echo
      echo "# Postgres plans on this much memory (MB) instead of its share of the server's (README, \"Server size\")"
      echo "PCRM_PG_MEMORY_MB=$PCRM_PG_MEMORY_MB"
    } >> .env
  fi
  [[ -f db.env ]] || echo "POSTGRES_PASSWORD=$(rand_hex)" > db.env
  chmod 600 .env db.env
  umask 022
  echo "wrote .env and db.env"
  if [[ -n "$proxy_port" && ! -f docker-compose.override.yml ]]; then
    write_override "$proxy_port"
    echo "wrote docker-compose.override.yml (web on 127.0.0.1:$proxy_port)"
  fi
elif [[ -n "${PCRM_VERSION:-}" ]]; then
  # pin (or unpin) the release given on the command line
  if grep -qE '^PCRM_VERSION=' .env; then
    sed -i.bak -E "s/^PCRM_VERSION=.*/PCRM_VERSION=$PCRM_VERSION/" .env && rm -f .env.bak
  else
    echo "PCRM_VERSION=$PCRM_VERSION" >> .env
  fi
fi
[[ -f db.env ]] || die "db.env is missing; it holds the database superuser password"
drop_installer_pg_settings

# Installs from before PCRM_CADDY_TLS that get their own certificate: turn on
# the hardened TLS settings (web/Caddyfile)
if [[ -z "$(grep -E '^PCRM_CADDY_TLS=' .env || true)" ]]; then
  site="$(env_value PCRM_SITE_ADDRESS)"
  if [[ -n "$site" && "$site" != :* ]]; then
    printf '\n# Caddy does HTTPS itself: TLS 1.2+ only, strong ciphers (web/Caddyfile)\nPCRM_CADDY_TLS=on\n' >> .env
    echo "turned on the hardened TLS settings (PCRM_CADDY_TLS=on in .env)"
  fi
fi

# Behind a proxy: the port in the override must still be free (something else
# may have taken it since, or the first start failed on it).
proxy_port=""
if [[ -f docker-compose.override.yml ]]; then
  proxy_port="$(grep -oE '127\.0\.0\.1:[0-9]+:80' docker-compose.override.yml | head -n 1 | cut -d: -f2 || true)"
  if [[ -n "$proxy_port" ]] && port_taken "$proxy_port"; then
    old="$proxy_port"
    proxy_port="$(free_port_from "$((old + 1))")"
    sed -i.bak -E "s/127\.0\.0\.1:$old:80/127.0.0.1:$proxy_port:80/; s/127\.0\.0\.1:$old([,. ])/127.0.0.1:$proxy_port\1/" docker-compose.override.yml && rm -f docker-compose.override.yml.bak
    echo
    echo "port $old is in use on this server; the CRM now listens on 127.0.0.1:$proxy_port."
    echo "Point your reverse proxy at http://127.0.0.1:$proxy_port."
    echo
  fi
fi

echo "pulling images"
# a few tries: the registry, like GitHub's downloads, sometimes times out
for try in 1 2 3; do
  docker compose pull </dev/null && break
  [[ $try == 3 ]] && die "could not pull the images (see above); run this again in a few minutes"
  echo "pull failed; trying again in 15 seconds"
  sleep 15
done
echo "starting (database migrations run first)"
docker compose up -d --remove-orphans </dev/null || die "starting failed (see above). Fix the cause and run this script again; nothing is lost."

# The nightly backup timer (docker-compose.yml, the backup and backup-bucket
# services): installed while PCRM_BACKUP_TARGET is set, removed when it is not.
backup_unit="profitpad-crm${instance:+-$instance}-backup"
setup_backups() {
  local target units=/etc/systemd/system have_systemd=""
  target="$(env_value PCRM_BACKUP_TARGET)"
  command -v systemctl >/dev/null && [[ -d /run/systemd/system ]] && have_systemd=1
  if [[ -z "$target" ]]; then
    if [[ -n "$have_systemd" && -f "$units/$backup_unit.timer" ]]; then
      systemctl disable --now "$backup_unit.timer" >/dev/null 2>&1 || true
      rm -f "$units/$backup_unit.timer" "$units/$backup_unit.service"
      systemctl daemon-reload
      echo "backups are off (no PCRM_BACKUP_TARGET in .env); removed $backup_unit.timer"
    fi
    return 0
  fi
  if [[ -z "$(env_value PCRM_BACKUP_PASSPHRASE)" ]]; then
    printf '\n# Encrypts every backup. Keep a copy away from this server: without it no\n# backup can be restored.\nPCRM_BACKUP_PASSPHRASE=%s\n' "$(openssl rand -hex 32)" >> .env
    echo
    echo "Wrote a new PCRM_BACKUP_PASSPHRASE to .env. Copy it somewhere safe, away"
    echo "from this server (a password manager): without it no backup can be restored."
    echo
  fi
  local when; when="$(env_value PCRM_BACKUP_TIME)"; when="${when:-02:30}"
  [[ "$when" =~ ^([01][0-9]|2[0-3]):[0-5][0-9]$ ]] || die "PCRM_BACKUP_TIME must be a UTC time such as 02:30"
  local nightly="cd $PWD && docker compose run --rm -T backup && docker compose run --rm -T backup-bucket"
  if [[ -z "$have_systemd" ]]; then
    echo "no systemd here, so no backup timer. Run this nightly from cron instead:"
    echo "  $nightly"
    return 0
  fi
  if [[ $EUID -ne 0 ]]; then
    echo "run this as root (sudo) to install the nightly backup timer"
    return 0
  fi
  local docker_bin; docker_bin="$(command -v docker)"
  cat > "$units/$backup_unit.service" <<EOF
# Written by install.sh in $PWD; rewritten on every run.
[Unit]
Description=ProfitPad CRM backup ($PWD)
Requires=docker.service
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$PWD
Environment=HOME=/root
ExecStart=$docker_bin compose run --rm -T backup
ExecStart=$docker_bin compose run --rm -T backup-bucket
EOF
  cat > "$units/$backup_unit.timer" <<EOF
# Written by install.sh in $PWD; rewritten on every run.
[Unit]
Description=Nightly ProfitPad CRM backup ($PWD)

[Timer]
OnCalendar=*-*-* $when:00 UTC
RandomizedDelaySec=10m
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now "$backup_unit.timer" >/dev/null 2>&1 || die "could not turn on $backup_unit.timer"
  echo "nightly backups to $target at $when UTC ($backup_unit.timer); run one now with: sudo systemctl start $backup_unit"
}
setup_backups

# The first admin: asked for until there is one (also after a failed first
# start, when the run that wrote .env stopped before getting here).
admins="$(docker compose run --rm -T migrate psql -Atc \
  "select count(*) from auth.role_assignments a join auth.roles r on r.id = a.role_id where r.is_admin" </dev/null 2>/dev/null || echo "?")"
if [[ "$admins" == 0 ]]; then
  echo
  echo "The first admin signs in with Google or Microsoft using this email."
  email="$(ask 'Admin email: ')"
  first="$(ask 'First name: ')"
  last="$(ask 'Last name: ')"
  if [[ -n "$email" && -n "$first" && -n "$last" ]]; then
    docker compose run --rm -T migrate add-admin "$email" "$first" "$last" </dev/null
  else
    echo "skipped; later: docker compose run --rm migrate add-admin <email> <first> <last>"
  fi
  echo
  if [[ -n "$proxy_port" ]]; then
    echo "Done. Point your reverse proxy at http://127.0.0.1:$proxy_port, then open $(env_value PCRM_URL)."
    echo "For nginx: https://raw.githubusercontent.com/$repo/main/deploy/install/nginx-proxy.conf"
  else
    echo "Done. Open $(env_value PCRM_URL) once the certificate is issued (a minute or so)."
  fi
  if [[ "$(env_value PCRM_STRICT_MODE)" == 1 ]]; then
    echo "Strict mode is on. Work through docs/hipaa.md before any health data goes in."
  fi
  if [[ -z "$(env_value PCRM_BACKUP_TARGET)" ]]; then
    echo "Backups are not set up yet: docs/self-hosting.md, Backups."
  fi
  if [[ -z "$(env_value GOOGLE_CLIENT_ID)" && -z "$(env_value MICROSOFT_CLIENT_ID)" ]]; then
    echo "Nobody can sign in yet: fill in the Google or Microsoft keys in .env, then: docker compose up -d"
  fi
else
  echo "Updated."
fi
