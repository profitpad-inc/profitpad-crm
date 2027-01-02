#!/usr/bin/env bash
# Installs or updates ProfitPad CRM in the current folder, from published
# images (nothing to clone or build). Needs Docker with the compose plugin.
#
#   mkdir -p /opt/profitpad-crm && cd /opt/profitpad-crm
#   curl -fsSLO --retry 6 --retry-delay 5 https://github.com/profitpad-inc/profitpad-crm/releases/latest/download/install.sh
#   sudo bash install.sh
#
# First run: asks for the address, the sign-in provider, Strict mode (for
# health records, docs/hipaa.md), where nightly backups go (a bucket, Google
# Drive or OneDrive) and the first admin, writes .env and db.env with new
# random passwords and keys, and starts everything. Later runs fetch the release's docker-compose.yml, pull the new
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
# Updates keep the version that is running in use for as long as they can: the
# new one is downloaded and tried first, and the changes to the database that
# are safe meanwhile are made (db/migrate.sh). Only then does it take over,
# which takes some seconds, or longer when a release has changes that need the
# CRM to be stopped. When something fails before that, the version from before
# goes on (or starts again) with everything as it was.
#
# Backups: with PCRM_BACKUP_TARGET in .env, every run installs (or updates) a
# systemd timer, profitpad-crm-backup.timer (profitpad-crm-<instance>-backup
# for a named install), that backs up and uploads every night at 00:15 in the
# CRM's time zone, or at PCRM_BACKUP_TIME (UTC). Without it, the timer is removed.
# A drive:// or onedrive:// target also needs its account signed in once; on a
# terminal the installer offers to do that (backup-bucket connect).
#
# Updates from inside the CRM: every run also sets up a small service that lets a
# super admin install the newest release from Settings > ProfitPad or an AI
# assistant (docs/self-hosting.md, Updating). PCRM_REMOTE_UPDATE=off in .env
# turns that off. The same service does the weekly maintenance the CRM asks for
# on a quiet night: the server's own updates (only on a server that runs nothing
# else; PCRM_SERVER_UPDATES=off in .env leaves them out) and the release
# ProfitPad marked stable (deploy/install/stable.txt).
#
# PCRM_INSTALL_RELEASE=1.4.0 bash install.sh
#                                      installs exactly this release without
#                                      pinning it: the next run without it
#                                      goes to the newest again
#
# PCRM_POSTGRES=18 bash install.sh     moves this install's database to this
#                                      Postgres version after the update. New
#                                      installs start on 18 without it; one
#                                      that is there already never moves unless
#                                      asked to. The CRM is
#                                      offline while the data is copied; the
#                                      old data stays on the server, and when
#                                      anything fails the CRM goes on with it
#                                      (docs/self-hosting.md, Postgres version)
#
# sudo bash install.sh --destroy       deletes this install from the server for
#                                      good (containers, volumes, .env, the
#                                      backup timer) after you type its
#                                      address; docs/offboarding.md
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

# The Postgres version asked for. The one in use is PCRM_PG_VERSION in .env: a name
# of its own, so that an installer from before this, given PCRM_POSTGRES, never
# starts the new version on the data of the old one. Compose would put it before
# .env, so it may not come from the environment.
want_postgres="${PCRM_POSTGRES:-}"
# what new installs start on
new_postgres=18
unset PCRM_PG_VERSION
[[ -z "$want_postgres" || "$want_postgres" =~ ^(15|18)$ ]] || die "PCRM_POSTGRES must be 15 or 18"

# value of KEY in .env, if any
env_value() { [[ -f .env ]] && grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- || true; }

# ---- install.sh --destroy (docs/offboarding.md) -----------------------------
# Deletes this install from this server for good: its containers (with their
# Docker logs), volumes (database, stored files, backup staging and status,
# the Drive or OneDrive sign-in, Caddy's certificates) and networks, a PCRM_FILES_DIR folder, the backup
# timer, .env, db.env, the GCS key file and export archives in this folder.
# It always asks for the install's address to be typed on a terminal first;
# nothing skips that. It does not touch the backup bucket, the server's disk
# and snapshots, logs shipped elsewhere or SSH keys: docs/offboarding.md.
destroy_install() {
  [[ $EUID -eq 0 ]] || die "run it as root: sudo bash install.sh --destroy"
  [[ -f .env ]] || die "no .env in $PWD; run this in the folder of the install to destroy (usually /opt/profitpad-crm)"
  [[ -f docker-compose.yml ]] || die "no docker-compose.yml in $PWD; run this in the install's folder"
  local inst url site files_dir="" db_volume gcs_key target unit project prefix
  inst="$(env_value PCRM_INSTANCE)"
  url="$(env_value PCRM_URL)"
  site="${url#*://}"; site="${site%%/*}"
  [[ -n "$site" ]] || die "PCRM_URL is not set in .env, so there is no install name to confirm; nothing was removed"
  prefix="pc${inst:+-$inst}"
  db_volume="$(env_value PCRM_DB_VOLUME)"; db_volume="${db_volume:-pcrm${inst:+_$inst}_db_data}"
  gcs_key="$(env_value PCRM_BACKUP_GCS_KEY_FILE)"
  target="$(env_value PCRM_BACKUP_TARGET)"
  unit="profitpad-crm${inst:+-$inst}-backup"
  project="$(docker compose config 2>/dev/null | sed -n 's/^name: //p' | head -n 1 || true)"
  [[ -n "$project" ]] || project="$(env_value COMPOSE_PROJECT_NAME)"
  [[ -n "$project" ]] || project="$(basename "$PWD" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9_-')"

  # A host folder for the stored files (PCRM_FILES_DIR), never a system folder
  local fd; fd="$(env_value PCRM_FILES_DIR)"
  if [[ "$fd" == */* ]]; then
    files_dir="$(cd "$fd" 2>/dev/null && pwd -P || true)"
    case "$files_dir" in
      ""|/|/bin|/boot|/dev|/etc|/home|/lib*|/opt|/proc|/root|/run|/sbin|/srv|/sys|/tmp|/usr|/var|/var/lib|"$(pwd -P)")
        [[ -z "$files_dir" ]] || die "PCRM_FILES_DIR is $files_dir; remove the stored files there by hand. Nothing was removed"
        ;;
    esac
  elif [[ -n "$fd" ]]; then
    die "PCRM_FILES_DIR in .env ($fd) is not a folder path; remove it from .env or by hand first. Nothing was removed"
  fi

  # What exists now: containers by name and those compose made from this folder
  local update_unit="profitpad-crm${inst:+-$inst}-update"
  local containers=() volumes=() networks=() files=() units=() c v
  while IFS= read -r c; do [[ -n "$c" ]] && containers+=("$c"); done < <(
    {
      for s in db api web migrate renderer signal; do
        docker container inspect --format '{{.Name}}' "$prefix-$s" 2>/dev/null | sed 's#^/##' || true
      done
      docker ps -a --filter "label=com.docker.compose.project.working_dir=$PWD" --format '{{.Names}}' || true
    } | sort -u)
  # the database's volume, and those of the Postgres versions before
  local db_volumes=("$db_volume")
  for v in "pcrm${inst:+_$inst}_db_data" "pcrm${inst:+_$inst}_db_data_pg18" "$(env_value PCRM_DB_VOLUME_BEFORE)"; do
    [[ -z "$v" || " ${db_volumes[*]} " == *" $v "* ]] || db_volumes+=("$v")
  done
  for v in "${db_volumes[@]}" "pcrm${inst:+_$inst}_files" "pcrm${inst:+_$inst}_models" "pcrm${inst:+_$inst}_caddy_data" "pcrm${inst:+_$inst}_caddy_config" \
           "pcrm${inst:+_$inst}_backup" "pcrm${inst:+_$inst}_backup_status" "pcrm${inst:+_$inst}_backup_remote" \
           "pcrm${inst:+_$inst}_update" "pcrm${inst:+_$inst}_update_status" "pcrm${inst:+_$inst}_signal"; do
    docker volume inspect "$v" >/dev/null 2>&1 && volumes+=("$v")
  done
  for v in db_net web_net renderer_net signal_net; do
    docker network inspect "${project}_$v" >/dev/null 2>&1 && networks+=("${project}_$v")
  done
  for v in "/etc/systemd/system/$unit.timer" "/etc/systemd/system/$unit.service" \
           "/etc/systemd/system/$update_unit.path" "/etc/systemd/system/$update_unit.service" \
           "/usr/local/lib/profitpad-crm/$update_unit.sh" \
           "/var/lib/profitpad-crm/pg-installs/$prefix-db"; do
    [[ -e "$v" ]] && units+=("$v")
  done
  for v in .env db.env .env.bak "$gcs_key"; do
    [[ -n "$v" && -f "$v" ]] && files+=("$v")
  done
  while IFS= read -r v; do [[ -n "$v" ]] && files+=("$v"); done < <(
    find . -maxdepth 2 -type f \( -name 'profitpad_crm_export_*' -o -path './update-backups/*' \) 2>/dev/null | sort || true)

  echo
  echo "DESTROY the ProfitPad CRM install $site"
  echo "  server: $(hostname), folder: $PWD, install name: ${inst:-(default)}"
  echo
  echo "This deletes, with no way back:"
  local x
  for x in "${containers[@]+"${containers[@]}"}"; do echo "  container  $x (and its Docker log)"; done
  for x in "${volumes[@]+"${volumes[@]}"}"; do echo "  volume     $x"; done
  [[ -z "$files_dir" ]] || echo "  folder     $files_dir (stored files, PCRM_FILES_DIR)"
  for x in "${networks[@]+"${networks[@]}"}"; do echo "  network    $x"; done
  for x in "${units[@]+"${units[@]}"}"; do echo "  file       $x"; done
  for x in "${files[@]+"${files[@]}"}"; do echo "  file       $PWD/${x#./}"; done
  echo
  echo "It does not touch (docs/offboarding.md lists each step):"
  echo "  the backup bucket${target:+ ($target)}, the server's disks and snapshots, logs"
  echo "  shipped to a log service, SSH keys, the published images (they hold no data)"
  echo "  and docker-compose.yml, install.sh and any override file in this folder."
  echo
  echo "First: the client has the export and has confirmed it opens (docs/offboarding.md)."
  echo
  { : </dev/tty; } 2>/dev/null || die "no terminal: --destroy runs only when someone types the install's address. Nothing was removed"
  local answer
  read -r -p "Type the install's address ($site) to destroy it: " answer </dev/tty
  [[ "$answer" == "$site" ]] || die "that is not $site; stopped, nothing was removed"

  echo
  echo "destroying $site on $(hostname), started $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  local left=0
  gone() { echo "  removed  $*"; }
  kept() { echo "  FAILED   $*" >&2; left=1; }
  if [[ -f "/etc/systemd/system/$unit.timer" ]] && command -v systemctl >/dev/null; then
    systemctl disable --now "$unit.timer" >/dev/null 2>&1 || true
    systemctl stop "$unit.service" >/dev/null 2>&1 || true
  fi
  if [[ -f "/etc/systemd/system/$update_unit.path" ]] && command -v systemctl >/dev/null; then
    systemctl disable --now "$update_unit.path" >/dev/null 2>&1 || true
    systemctl stop "$update_unit.service" >/dev/null 2>&1 || true
  fi
  for x in "${containers[@]+"${containers[@]}"}"; do
    docker rm -f -v "$x" >/dev/null 2>&1 && gone "container $x" || kept "container $x"
  done
  for x in "${volumes[@]+"${volumes[@]}"}"; do
    docker volume rm "$x" >/dev/null 2>&1 && gone "volume $x" || kept "volume $x (docker volume rm $x)"
  done
  if [[ -n "$files_dir" ]]; then
    rm -rf -- "$files_dir" && gone "folder $files_dir" || kept "folder $files_dir"
  fi
  for x in "${networks[@]+"${networks[@]}"}"; do
    docker network rm "$x" >/dev/null 2>&1 && gone "network $x" || kept "network $x (docker network rm $x)"
  done
  for x in "${units[@]+"${units[@]}"}"; do
    rm -f -- "$x" && gone "$x" || kept "$x"
  done
  [[ ${#units[@]} -eq 0 ]] || ! command -v systemctl >/dev/null || systemctl daemon-reload >/dev/null 2>&1 || true
  for x in "${files[@]+"${files[@]}"}"; do
    # shred first where it exists; on SSDs and cloud disks overwriting is not
    # reliable, which is why the disk itself is deleted afterwards
    if command -v shred >/dev/null; then
      shred -u -- "$x" && gone "$PWD/${x#./} (overwritten with shred, then deleted)" || kept "$PWD/${x#./}"
    else
      rm -f -- "$x" && gone "$PWD/${x#./}" || kept "$PWD/${x#./}"
    fi
  done

  echo
  echo "checking"
  for x in "${containers[@]+"${containers[@]}"}"; do
    ! docker container inspect "$x" >/dev/null 2>&1 || kept "container $x still exists"
  done
  for x in "${volumes[@]+"${volumes[@]}"}"; do
    ! docker volume inspect "$x" >/dev/null 2>&1 || kept "volume $x still exists"
  done
  [[ -z "$files_dir" || ! -e "$files_dir" ]] || kept "folder $files_dir still exists"
  [[ ! -f .env && ! -f db.env ]] || kept ".env or db.env still exists"
  echo "finished $(date -u +%Y-%m-%dT%H:%M:%SZ)"
  if [[ $left -ne 0 ]]; then
    echo "Some items were not removed (FAILED above). Remove them by hand and note it on the certificate." >&2
    exit 1
  fi
  echo
  echo "Done: the containers, volumes and secret files of $site are gone from this server."
  echo "Next, from docs/offboarding.md: the backup bucket, logs shipped elsewhere, SSH keys,"
  echo "then delete this server's disks and snapshots. Keep this output for the certificate."
}

case "${1:-}" in
  "") ;;
  --destroy) [[ $# -eq 1 ]] || die "--destroy takes nothing else"; destroy_install; exit 0 ;;
  *) die "unknown option $1 (install.sh takes no options, or --destroy)" ;;
esac

# The release ProfitPad marked stable; empty when there is none
stable_release() {
  local v
  v="$(curl -fsSL --retry 3 --retry-delay 5 -m 60 "https://raw.githubusercontent.com/$repo/main/deploy/install/stable.txt" 2>/dev/null | head -n 1 | tr -d '[:space:]' || true)"
  [[ "$v" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] && printf '%s' "$v" || true
}
install_release="${PCRM_INSTALL_RELEASE:-}"
[[ -z "$install_release" || "$install_release" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || die "PCRM_INSTALL_RELEASE must be a release such as 1.4.0"
# A new install starts on the stable release, with that release's own installer
if [[ ! -f .env && -z "$install_release" && -z "${PCRM_VERSION:-}" && -z "${PCRM_COMPOSE_URL:-}" ]]; then
  stable="$(stable_release)"
  if [[ -n "$stable" ]]; then
    echo "installing version $stable, the stable release"
    curl -fsSL --retry 6 --retry-delay 5 "https://github.com/$repo/releases/download/v$stable/install.sh" -o .install.sh.stable \
      || die "could not download version $stable (GitHub may be having trouble; run this again in a few minutes)"
    mv -f .install.sh.stable install.sh
    exec env PCRM_INSTALL_RELEASE="$stable" PCRM_POSTGRES="${want_postgres:-$new_postgres}" bash install.sh
  fi
fi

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

# ---- a way back until the new version has taken over -------------------------
prefix="pc${instance:+-$instance}"
box_running() { [[ "$(docker container inspect --format '{{.State.Running}}' "$1" 2>/dev/null || true)" == true ]]; }
# the CRM as it is now, if it is running
was_running="" switched="" api_stopped="" db_changed="" moving=""
if [[ -f .env && -f docker-compose.yml ]] && box_running "$prefix-api" && box_running "$prefix-db"; then was_running=1; fi
# Its docker-compose.yml and release. One that is still there is from a run
# that was cut off, and older than what is in the folder now.
if [[ -n "$was_running" && ! -f .before-update/docker-compose.yml ]]; then
  mkdir -p .before-update
  env_value PCRM_IMAGE_TAG > .before-update/tag
  env_value PCRM_VERSION > .before-update/version
  cp -p docker-compose.yml .before-update/docker-compose.yml
fi
set_env_line() { # key, value; no value takes the line out
  if [[ -z "$2" ]]; then
    sed -i.bak -E "/^$1=/d" .env && rm -f .env.bak
  elif grep -qE "^$1=" .env; then
    sed -i.bak -E "s/^$1=.*/$1=$2/" .env && rm -f .env.bak
  else
    echo "$1=$2" >> .env
  fi
  chmod 600 .env
}
files_back() {
  [[ -f .before-update/docker-compose.yml ]] || return 0
  cp -p .before-update/docker-compose.yml docker-compose.yml
  set_env_line PCRM_IMAGE_TAG "$(cat .before-update/tag)"
  set_env_line PCRM_VERSION "$(cat .before-update/version)"
  rm -rf .before-update
}
undo() {
  local code=$? box
  trap - EXIT
  [[ -z "$moving" ]] || move_back
  if [[ "$code" != 0 && -n "$was_running" && -z "$switched" ]]; then
    # a migration that is still running would finish without anyone noticing;
    # stopped, it leaves nothing behind
    for box in $(docker ps -q --filter "label=com.docker.compose.project.working_dir=$PWD" --filter label=com.docker.compose.service=migrate); do
      docker stop "$box" >/dev/null 2>&1 || true
    done
    files_back
    [[ -z "$db_changed" ]] || docker compose up -d --no-deps db </dev/null || true
    if [[ -n "$api_stopped" ]]; then
      docker start "$prefix-api" >/dev/null 2>&1 || true
      docker update --restart unless-stopped "$prefix-api" >/dev/null 2>&1 || true
    fi
    if box_running "$prefix-api"; then echo "the version from before is running, with everything as it was" >&2; fi
  fi
  exit "$code"
}
trap undo EXIT
trap 'exit 1' INT TERM HUP

version="${PCRM_VERSION:-$(env_value PCRM_VERSION)}"
if [[ -n "$install_release" ]]; then
  [[ ! "$version" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ || "$version" == "$install_release" ]] || die "this install is pinned to $version (PCRM_VERSION in .env)"
  compose_url="https://github.com/$repo/releases/download/v${install_release}/docker-compose.yml"
elif [[ "$version" == main ]]; then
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
# This release may bring a newer signal-cli than the one the CRM moved to
signal_now="$(env_value PCRM_SIGNAL_CURRENT)"
signal_here="$(grep -oE 'PCRM_SIGNAL_CURRENT:-[0-9.]+' docker-compose.yml | cut -d- -f2 || true)"
if [[ -n "$signal_now" && -n "$signal_here" && "$(printf '%s\n%s\n' "$signal_now" "$signal_here" | sort -V | tail -n 1)" == "$signal_here" ]]; then
  sed -i.bak '/^PCRM_SIGNAL_CURRENT=/d' .env && rm -f .env.bak
fi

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
    echo "Google: an OAuth client of type Web application, with both redirect URIs"
    echo "  https://$domain/v1/auth/google/callback"
    echo "  https://$domain/v1/calendar/google/callback"
    echo "Leave blank to fill in .env later."
    google_id="$(ask 'Google client ID: ')"
    [[ -n "$google_id" ]] && google_secret="$(ask 'Google client secret: ')"
  fi
  if $use_ms; then
    echo
    echo "Microsoft: an Entra app registration with both Web redirect URIs"
    echo "  https://$domain/v1/auth/microsoft/callback"
    echo "  https://$domain/v1/calendar/microsoft/callback"
    echo "Leave blank to fill in .env later."
    ms_id="$(ask 'Microsoft application (client) ID: ')"
    [[ -n "$ms_id" ]] && ms_secret="$(ask 'Microsoft client secret: ')"
  fi

  echo
  echo "Strict mode is for a CRM that holds health records (PHI) or other sensitive"
  echo "data (docs/hipaa.md). While it is on, nothing is sent to an outside service"
  echo "until an admin confirms an agreement (such as a BAA) with it, webhooks and"
  echo "view integrations reach only allowed domains, the MCP server and campaign"
  echo "tracking start off, and record views are logged. Only this"
  echo "server's .env can turn it off, not an admin in the CRM."
  strict=""
  yes_no "$(ask 'Turn on Strict mode? [y/N]: ')" && strict=1

  echo
  echo "Nightly backups: the database and the stored files, encrypted, uploaded to"
  echo "storage you own: s3://bucket/folder (AWS S3 or S3-compatible storage),"
  echo "gs://bucket/folder (Google Cloud Storage), drive://folder (Google Drive) or"
  echo "onedrive://folder (OneDrive or SharePoint). Leave blank to set up later"
  echo "(docs/self-hosting.md, Backups)."
  backup_target="$(ask 'Backups go to: ')"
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
    drive://*|onedrive://*) ;;
    *) die "backups must go to s3://bucket/folder, gs://bucket/folder, drive://folder or onedrive://folder" ;;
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
# weekly maintenance on a quiet night (on or off), until a Super Admin changes
# it in Settings > ProfitPad
PCRM_WEEKLY_MAINTENANCE=$([[ "$strict" == 1 ]] && echo off || echo on)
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

# Nightly backups (docs/self-hosting.md, Backups): s3://bucket/folder,
# gs://bucket/folder, drive://folder or onedrive://folder; empty is off.
# After changing these: sudo bash install.sh
PCRM_BACKUP_TARGET=$backup_target
# Encrypts every backup. Keep a copy away from this server (a password
# manager): without it no backup can be restored.
PCRM_BACKUP_PASSPHRASE=$(openssl rand -hex 32)
# days to keep backups there (0 keeps everything)
PCRM_BACKUP_RETENTION_DAYS=30
# when the backup runs: empty is 00:15 in the CRM's time zone, or a time in UTC
# such as 02:30
PCRM_BACKUP_TIME=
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
  # (a release from before 0.4.9 only runs on 15, whatever .env says)
  if grep -q 'postgres:${PCRM_PG_VERSION' docker-compose.yml; then
    printf '\n# The Postgres version. Only install.sh changes it, after moving the data.\nPCRM_PG_VERSION=%s\n' "${want_postgres:-$new_postgres}" >> .env
  elif [[ "${want_postgres:-15}" != 15 ]]; then
    rm -f .env
    die "this release cannot run on Postgres $want_postgres; use a newer one"
  fi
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
# PCRM_INSTALL_RELEASE: the images of exactly that release, also when someone
# runs docker compose up -d later. Without it, whatever PCRM_VERSION follows.
if grep -q '^PCRM_IMAGE_TAG=' .env; then
  sed -i.bak -e '/^PCRM_IMAGE_TAG=/d' -e '/^# Set by install.sh: the release installed/d' .env && rm -f .env.bak
fi
if [[ -n "$install_release" ]]; then
  printf '# Set by install.sh: the release installed (PCRM_INSTALL_RELEASE)\nPCRM_IMAGE_TAG=%s\n' "$install_release" >> .env
fi
chmod 600 .env
drop_installer_pg_settings

# The Postgres version is that of the data, whatever .env says: an .env from
# another server (docs/self-hosting.md, Restoring) can name another one or none,
# and Postgres does not start on the data of another version.
if grep -q 'postgres:${PCRM_PG_VERSION' docker-compose.yml; then
  data_volume="$(env_value PCRM_DB_VOLUME)"; data_volume="${data_volume:-pcrm${instance:+_$instance}_db_data}"
  data_dir="$(docker volume inspect --format '{{.Mountpoint}}' "$data_volume" 2>/dev/null || true)"
  data_postgres="$(head -n 1 "${data_dir:-/nonexistent}/PG_VERSION" 2>/dev/null || true)"
  said_postgres="$(env_value PCRM_PG_VERSION)"
  if [[ "$data_postgres" =~ ^[0-9]+$ && "$data_postgres" != "${said_postgres:-15}" ]]; then
    set_env_line PCRM_PG_VERSION "$data_postgres"
    echo "the database in $data_volume is from Postgres $data_postgres; set PCRM_PG_VERSION in .env to match"
  fi
fi

# The GCS key file, from the question above or typed into .env: Compose reads a
# path with no ./ or / in front as a volume name and refuses to start
gcs_key_path="$(env_value PCRM_BACKUP_GCS_KEY_FILE)"
case "$gcs_key_path" in
  ""|/*|./*|../*|"~"*|\"*|\'*) ;;
  *)
    sed -i.bak -E 's#^(PCRM_BACKUP_GCS_KEY_FILE=)#\1./#' .env && rm -f .env.bak
    chmod 600 .env
    ;;
esac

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

# ---- from the running version to the new one ---------------------------------
image_of() { docker container inspect --format '{{.Image}}' "$1" 2>/dev/null || true; }
registry="$(env_value PCRM_REGISTRY)"; registry="${registry:-ghcr.io/profitpad-inc}"
image_tag="$(env_value PCRM_IMAGE_TAG)"; image_tag="${image_tag:-$(env_value PCRM_VERSION)}"; image_tag="${image_tag:-latest}"

# The images this install stops using are remembered in .old-images, and the
# ones it uses now get a name of their own, so the version from before can be
# started again (tidy_images).
remember_images() {
  local s id now
  for s in api web renderer migrate; do
    id="$(image_of "$prefix-$s")"
    now="$(docker image inspect --format '{{.Id}}' "$registry/profitpad-crm-$s:$image_tag" 2>/dev/null || true)"
    [[ -n "$id" && -n "$now" && "$id" != "$now" ]] || continue
    docker tag "$id" "$registry/profitpad-crm-$s:before-$prefix" 2>/dev/null || continue
    echo "$id" >> .old-images
  done
  id="$(image_of "$prefix-db")"
  now="$(docker image inspect --format '{{.Id}}' "$(docker compose config --images db 2>/dev/null | head -n 1)" 2>/dev/null || true)"
  [[ -z "$id" || -z "$now" || "$id" == "$now" ]] || echo "$id" >> .old-images
}
db_will_change() {
  local want have
  want="$(docker compose config --hash db 2>/dev/null | awk '{ print $2 }')"
  have="$(docker container inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$prefix-db" 2>/dev/null || true)"
  [[ "$want" != "$have" ]] && return 0
  want="$(docker image inspect --format '{{.Id}}' "$(docker compose config --images db 2>/dev/null | head -n 1)" 2>/dev/null || true)"
  [[ "$want" != "$(image_of "$prefix-db")" ]]
}
wait_for_db() {
  local i
  for i in $(seq 1 300); do
    docker exec "$prefix-db" pg_isready -q -h 127.0.0.1 -U postgres -d profitpad_crm_db >/dev/null 2>&1 && return 0
    sleep 0.2
  done
  return 1
}
# a backup that is running needs the database, and holds up migrations
wait_for_backup() {
  local i said=""
  for i in $(seq 1 360); do
    [[ -n "$(docker ps -q --filter "label=com.docker.compose.project.working_dir=$PWD" --filter label=com.docker.compose.service=backup)" ]] || return 0
    [[ -n "$said" ]] || { said=1; echo "a backup is running; waiting for it to finish (the CRM stays up)"; }
    sleep 10
  done
  die "a backup has been running for an hour; the CRM was not updated"
}
# whether the API in its container answers; not after it ended a few times
wait_for_api() {
  local end=$((SECONDS + 180))
  while ((SECONDS < end)); do
    docker exec "$prefix-api" wget -q -T 5 -O /dev/null http://127.0.0.1:3100/health >/dev/null 2>&1 && return 0
    [[ "$(docker container inspect --format '{{.RestartCount}}' "$prefix-api" 2>/dev/null || echo 0)" -lt 4 ]] || return 1
    sleep 0.3
  done
  return 1
}
switch_over() {
  local left="" code=0
  echo "trying whether the new version can start here"
  docker compose run --rm -T --no-deps api node src/server.js --check </dev/null || die "the new version cannot start on this server (see above); the CRM was not updated"
  echo "changing the database where that is possible while the CRM is in use"
  docker compose run --rm -T --no-deps migrate online </dev/null || code=$?
  case "$code" in
    0) ;;
    10) left=1 ;;
    *) die "changing the database failed (see above); the CRM was not updated" ;;
  esac
  ! db_will_change || db_changed=1
  remember_images
  if [[ -n "$left$db_changed" ]]; then
    wait_for_backup
    # so that stopping the database has little left to write
    [[ -z "$db_changed" ]] || docker exec "$prefix-db" psql -X -q -U postgres -c checkpoint >/dev/null 2>&1 || true
    echo "stopping the CRM for the rest of the update"
    # always: Docker starts it again should the server restart right now
    docker update --restart always "$prefix-api" >/dev/null 2>&1 || true
    api_stopped=1
    docker stop -t 20 "$prefix-api" >/dev/null || die "the CRM could not be stopped; it was not updated"
    if [[ -n "$db_changed" ]]; then
      docker compose up -d --no-deps db </dev/null && wait_for_db || die "the database did not start with the new settings; the CRM was not updated"
    fi
    if [[ -n "$left" ]]; then
      docker compose run --rm -T --no-deps migrate </dev/null || die "changing the database failed (see above), and all of it was undone; the CRM was not updated"
      # from here on the version from before may not fit the database
      switched=1
    fi
  fi
  echo "starting the new version"
  if ! docker compose up -d --no-deps -t 20 api </dev/null || ! wait_for_api; then
    docker logs --tail 30 "$prefix-api" >&2 2>&1 || true
    [[ -z "$left" ]] || die "The new version is installed, but it does not start (see above)."
    # the database still fits the version from before
    files_back
    if docker image inspect "$registry/profitpad-crm-api:before-$prefix" >/dev/null 2>&1; then
      PCRM_IMAGE_TAG="before-$prefix" docker compose up -d --no-deps api </dev/null && wait_for_api \
        || die "The new version did not start (see above), and the one from before did not come back either."
      docker update --restart unless-stopped "$prefix-api" >/dev/null 2>&1 || true
    fi
    switched=1
    die "the new version did not start (see above); the version from before is running again"
  fi
  switched=1
  docker update --restart unless-stopped "$prefix-api" >/dev/null 2>&1 || true
}
# PCRM_VERSION can name a release from before all this
can_switch() {
  docker compose run --rm -T --no-deps --entrypoint grep migrate -q '^  migrate|online)' /pcrm-db/entrypoint.sh </dev/null >/dev/null 2>&1
}
if [[ -n "$was_running" ]] && can_switch; then
  switch_over
  # The web server by itself: started along with the rest it would be stopped
  # first and then wait for all of it. Three seconds to finish what it is
  # sending; otherwise the live updates of open pages hold it up for ten.
  if [[ "$(docker compose config --hash web 2>/dev/null | awk '{ print $2 }')" != "$(docker container inspect --format '{{index .Config.Labels "com.docker.compose.config-hash"}}' "$prefix-web" 2>/dev/null || true)" \
    || "$(docker image inspect --format '{{.Id}}' "$registry/profitpad-crm-web:$image_tag" 2>/dev/null || true)" != "$(image_of "$prefix-web")" ]]; then
    docker compose up -d --no-deps -t 3 web </dev/null || true
  fi
  docker compose up -d --remove-orphans </dev/null || die "The new version is running, but not all of it could be started (see above). Run this script again."
else
  echo "starting (database migrations run first)"
  switched=1
  docker compose up -d --remove-orphans </dev/null || die "starting failed (see above). Fix the cause and run this script again; nothing is lost."
fi
rm -rf .before-update

# ---- to a newer Postgres (PCRM_POSTGRES=18 bash install.sh) -------------------
# After the update, so that only one thing changes at a time. The data is copied
# into a new volume while the CRM is stopped, compared, and only then used. The
# old volume is never written to and never deleted here.
db_volume_base="pcrm${instance:+_$instance}_db_data"
move_box="$prefix-db-move"
# Back on the old Postgres with everything as it was (undo)
move_back() {
  moving=""
  echo "going back to the database from before" >&2
  docker rm -f -v "$move_box" >/dev/null 2>&1 || true
  docker stop -t 20 "$prefix-api" >/dev/null 2>&1 || true
  set_env_line PCRM_PG_VERSION "$old_postgres"
  set_env_line PCRM_DB_VOLUME "$old_volume_set"
  set_env_line PCRM_DB_VOLUME_BEFORE "$old_volume_before"
  docker compose up -d --no-deps db </dev/null >&2 && wait_for_db || echo "the database did not start; see: sudo docker compose logs db" >&2
  docker compose up -d --no-deps api </dev/null >&2 || true
  docker update --restart unless-stopped "$prefix-api" >/dev/null 2>&1 || true
  # the copy is of no use, and the old data is in use again
  if docker volume rm "$new_volume" >/dev/null 2>&1; then rm -f .postgres-move; fi
  if wait_for_api; then
    echo "the CRM is running on Postgres $old_postgres_now, with everything as it was" >&2
  else
    echo "the CRM does not answer on the database from before; see: sudo docker compose logs api db" >&2
  fi
}
move_postgres() {
  local others size free root started=$SECONDS
  old_postgres="$(env_value PCRM_PG_VERSION)"
  old_volume_set="$(env_value PCRM_DB_VOLUME)"
  old_volume_before="$(env_value PCRM_DB_VOLUME_BEFORE)"
  old_volume="${old_volume_set:-$db_volume_base}"
  new_volume="${db_volume_base}_pg$want_postgres"
  box_running "$prefix-db" && wait_for_db && wait_for_api || die "the CRM must be running before its database can move to Postgres $want_postgres"
  old_postgres_now="$(docker exec "$prefix-db" psql -X -At -U postgres -c "select current_setting('server_version_num')::int / 10000")"
  [[ "$old_postgres_now" =~ ^[0-9]+$ ]] || die "the database did not say which version it is; nothing was changed"
  if [[ "$old_postgres_now" == "$want_postgres" ]]; then echo "the database is on Postgres $want_postgres already"; return 0; fi
  ((old_postgres_now < want_postgres)) || die "the database is on Postgres $old_postgres_now; it cannot go back to $want_postgres"
  grep -q 'postgres:${PCRM_PG_VERSION' docker-compose.yml || die "this release cannot run on Postgres $want_postgres; use a newer one"
  docker compose run --rm -T --no-deps --entrypoint grep migrate -q '^  move)' /pcrm-db/entrypoint.sh </dev/null >/dev/null 2>&1 || die "this release cannot move the database; use a newer one"
  # the real one, whatever .env says
  [[ "$(docker container inspect --format '{{range .Mounts}}{{if eq .Destination "/var/lib/postgresql/data"}}{{.Name}}{{end}}{{end}}' "$prefix-db")" == "$old_volume" ]] \
    || die "the database does not use the volume $old_volume; nothing was changed"

  echo
  echo "moving the database from Postgres $old_postgres_now to $want_postgres"
  # a copy that was cut off (a power cut): made by this script, never in use
  if docker volume inspect "$new_volume" >/dev/null 2>&1; then
    [[ "$(cat .postgres-move 2>/dev/null || true)" == "$new_volume" ]] || die "the volume $new_volume exists already and this script did not leave it unfinished. Look at what is in it before removing it"
    docker rm -f -v "$move_box" >/dev/null 2>&1 || true
    docker volume rm "$new_volume" >/dev/null || die "the unfinished copy $new_volume could not be removed"
  fi
  others="$(docker exec "$prefix-db" psql -X -At -U postgres -c "select string_agg(datname, ', ' order by datname) from pg_database where not datistemplate and datname not in ('postgres', 'profitpad_crm_db') and datname !~ '^profitpad_crm_db_before_restore_'")"
  [[ -z "$others" ]] || die "this server also holds other databases, which would not move along: $others. Nothing was changed"
  # the copy, the dump it is made from and some room to work in
  size="$(docker exec "$prefix-db" psql -X -At -U postgres -c "select pg_database_size('profitpad_crm_db')")"
  root="$(docker info --format '{{.DockerRootDir}}' 2>/dev/null || true)"
  free="$(df -Pk "${root:-/var/lib/docker}" | awk 'NR == 2 { print $4 }')"
  [[ "$size" =~ ^[0-9]+$ && "$free" =~ ^[0-9]+$ ]] || die "could not tell how much disk space is free; nothing was changed"
  echo "the database is $((size / 1048576)) MB; $((free / 1024)) MB of disk is free"
  ((free > size * 2 / 1024 + 2 * 1024 * 1024)) || die "not enough free disk space to copy the database ($((size * 2 / 1073741824 + 3)) GB needed); nothing was changed"
  docker pull -q "postgres:$want_postgres" >/dev/null || die "could not pull Postgres $want_postgres; nothing was changed"

  # the new, empty server, beside the one in use
  moving=1
  echo "$new_volume" > .postgres-move
  # (with little memory of its own: the one in use keeps its share)
  PCRM_PG_VERSION="$want_postgres" PCRM_DB_VOLUME="$new_volume" PCRM_PG_SHARED_BUFFERS=256MB docker compose run -d --no-deps --name "$move_box" db </dev/null >/dev/null || die "Postgres $want_postgres did not start"
  # over the network: while it is being set up it answers on its socket only
  local i up=""
  for i in $(seq 1 120); do
    docker exec "$move_box" pg_isready -q -h 127.0.0.1 -U postgres -d profitpad_crm_db >/dev/null 2>&1 && { up=1; break; }
    sleep 0.5
  done
  [[ -n "$up" ]] || { docker logs --tail 20 "$move_box" >&2 || true; die "Postgres $want_postgres did not start (see above)"; }

  wait_for_backup
  echo "stopping the CRM while the data is copied"
  started=$SECONDS
  # always: Docker starts it again should the server restart right now
  docker update --restart always "$prefix-api" >/dev/null 2>&1 || true
  docker stop -t 20 "$prefix-api" >/dev/null || die "the CRM could not be stopped"
  docker compose run --rm -T --no-deps -e PGHOST="$move_box" migrate move "$prefix-db" </dev/null || die "the database was not moved (see above)"
  docker stop -t 120 "$move_box" >/dev/null && docker rm -v "$move_box" >/dev/null || die "the new database could not be stopped"

  set_env_line PCRM_PG_VERSION "$want_postgres"
  set_env_line PCRM_DB_VOLUME "$new_volume"
  set_env_line PCRM_DB_VOLUME_BEFORE "$old_volume"
  docker compose up -d --no-deps db </dev/null && wait_for_db || die "the database did not start on Postgres $want_postgres"
  docker compose run --rm -T --no-deps migrate </dev/null || die "the database does not work on Postgres $want_postgres (see above)"
  docker compose up -d --no-deps -t 20 api </dev/null && wait_for_api || die "the CRM did not start on Postgres $want_postgres"
  # people can save from here on: never back to the old data by itself
  moving=""
  rm -f .postgres-move
  docker update --restart unless-stopped "$prefix-api" >/dev/null 2>&1 || true
  docker compose up -d </dev/null || die "the database moved, but not everything could be started (see above). Run this script again."
  echo "the database is on Postgres $want_postgres; the CRM was offline for $((SECONDS - started)) seconds"
  echo "The data from before is still in the volume $old_volume. Once all is well for some"
  echo "days, and a backup was made since, remove it: sudo docker volume rm $old_volume"
}
[[ -z "$want_postgres" ]] || move_postgres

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
    echo "Wrote a new PCRM_BACKUP_PASSPHRASE to .env. Save a new copy of .env and db.env"
    echo "in a password manager, away from this server: without the passphrase no"
    echo "backup can be restored."
    echo
  fi
  # 02:30 UTC under this comment is what the installer used to write, not what
  # someone chose; it is a working evening in America
  if [[ "$(grep -A 1 -xF '# when the backup runs, UTC' .env | tail -n 1)" == "PCRM_BACKUP_TIME=02:30" ]]; then
    sed -i.bak -e "s/^# when the backup runs, UTC\$/# when the backup runs: empty is 00:15 in the CRM's time zone, or a time in UTC (02:30)/" -e 's/^PCRM_BACKUP_TIME=02:30$/PCRM_BACKUP_TIME=/' .env && rm -f .env.bak
    chmod 600 .env
  fi
  local when zone=UTC; when="$(env_value PCRM_BACKUP_TIME)"
  if [[ -z "$when" ]]; then
    # the zone weekly maintenance goes by (api/src/maintenance.ts), which starts
    # at 01:00 and waits for a backup that is still running
    zone="$(docker exec "$prefix-db" psql -X -U postgres -d profitpad_crm_db -Atc "
      select coalesce(
        (select timezone from crm.pc_0000 where record_status = 'active' and timezone <> '' group by timezone order by count(*) desc, timezone limit 1),
        (select value ->> 'time_zone' from ui.settings where key = 'maintenance_zone'))" 2>/dev/null || true)"
    if [[ "$zone" =~ ^[A-Za-z0-9_+-]+(/[A-Za-z0-9_+-]+)*$ && -f "/usr/share/zoneinfo/$zone" ]] && systemd-analyze calendar "*-*-* 00:15:00 $zone" >/dev/null 2>&1; then
      when=00:15
    else
      # not known before the first people sign in; the next update looks again
      when=02:30; zone=UTC
    fi
  fi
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
OnCalendar=*-*-* $when:00 $zone
RandomizedDelaySec=10m
Persistent=true

[Install]
WantedBy=timers.target
EOF
  systemctl daemon-reload
  systemctl enable --now "$backup_unit.timer" >/dev/null 2>&1 || die "could not turn on $backup_unit.timer"
  echo "nightly backups to $target at $when $zone ($backup_unit.timer); run one now with: sudo systemctl start $backup_unit"
}
setup_backups

# Updates asked for from inside the CRM: by a super admin (Settings > ProfitPad
# or an AI assistant), or by the CRM itself once a week on a quiet night. The CRM
# runs in Docker and cannot touch this server; it can only leave a note on its
# pcrm_update volume. A systemd path unit sees the note and runs the script
# below, as root, which:
#   - never reads what is in a note, only which of them is there, so nothing
#     the CRM writes decides what runs;
#   - for "request": installs ProfitPad's newest release from GitHub;
#   - for "maintenance": installs the server's own updates when this server runs
#     nothing else, then the release marked stable when it is newer than the one
#     here, then restarts the server if its updates need that;
#   - for "signal": moves signal-cli to the version in deploy/install/signal.txt,
#     when it runs here and is older; the CRM itself is not touched;
#   - backs the database up before a release, into update-backups/ (the last 3
#     are kept);
#   - writes how it went to the pcrm_update_status volume, which the CRM can
#     read but not write.
# PCRM_REMOTE_UPDATE=off in .env takes it out again.
update_unit="profitpad-crm${instance:+-$instance}-update"
update_script="/usr/local/lib/profitpad-crm/$update_unit.sh"
setup_updates() {
  local units=/etc/systemd/system request_dir status_dir
  command -v systemctl >/dev/null && [[ -d /run/systemd/system && $EUID -eq 0 ]] || return 0
  status_dir="$(docker volume inspect --format '{{.Mountpoint}}' "pcrm${instance:+_$instance}_update_status" 2>/dev/null || true)"
  if [[ "$(env_value PCRM_REMOTE_UPDATE)" == off ]]; then
    if [[ -f "$units/$update_unit.path" ]]; then
      systemctl disable --now "$update_unit.path" >/dev/null 2>&1 || true
      rm -f "/etc/systemd/system/${update_unit:?}.path" "/etc/systemd/system/${update_unit:?}.service" "/usr/local/lib/profitpad-crm/${update_unit:?}.sh"
      systemctl daemon-reload
      echo "updates from inside the CRM are off (PCRM_REMOTE_UPDATE=off in .env)"
    fi
    [[ -z "$status_dir" ]] || rm -f "${status_dir:?}/status.json" "${status_dir:?}/features.json"
    return 0
  fi
  request_dir="$(docker volume inspect --format '{{.Mountpoint}}' "pcrm${instance:+_$instance}_update" 2>/dev/null || true)"
  # an older release's compose file has no such volumes
  [[ -n "$request_dir" && -d "$request_dir" && -n "$status_dir" && -d "$status_dir" ]] || return 0

  mkdir -p "$(dirname "$update_script")"
  # written beside it and moved into place: this may be running from the old one
  {
    echo '#!/usr/bin/env bash'
    echo "# Written by install.sh in $PWD; rewritten on every run."
    printf 'dir=%q\nnotes=%q\nstatus_dir=%q\nunit=%q\napi=%q\nrepo=%q\n' \
      "$PWD" "$request_dir" "$status_dir" "$update_unit" "pc${instance:+-$instance}-api" "$repo"
    cat <<'EOF'
set -uo pipefail
umask 077
started="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
# server: what happened to the server itself (none, updated, restarted, or
# skipped when it is not this install's to update)
kind=update from="" to="" step="" final="" server=""

q() { if [[ -n "$1" ]]; then printf '"%s"' "$(printf '%s' "$1" | tr '\n\r\t' '   ' | tr -d '"\\\000-\037' | cut -c1-500)"; else printf null; fi; }
status() { # state, error
  local fin=""
  # not an update of the CRM: what runs says how it went (signal-version.ts)
  [[ "$kind" != signal ]] || return 0
  [[ "$1" == running ]] || fin="$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf '{"kind": %s, "state": %s, "step": %s, "started_at": %s, "finished_at": %s, "from": %s, "to": %s, "server": %s, "error": %s}\n' \
    "$(q "$kind")" "$(q "$1")" "$(q "$step")" "$(q "$started")" "$(q "$fin")" "$(q "$from")" "$(q "$to")" "$(q "$server")" "$(q "${2:-}")" > "$status_dir/.status.tmp"
  chmod 644 "$status_dir/.status.tmp" && mv -f "$status_dir/.status.tmp" "$status_dir/status.json"
}
finish() { final=1; status "$@"; echo "$kind: $1 ${2:-}"; }
fail() { finish error "$1"; exit 1; }
# stopped halfway (a timeout, a reboot): say so instead of "running" for ever
trap '[[ -n "$final" ]] || finish error "It was stopped before it finished. On the server: journalctl -u $unit"' EXIT
trap 'exit 1' TERM INT
version_now() { docker inspect --format '{{index .Config.Labels "org.opencontainers.image.version"}}' "$api" 2>/dev/null || true; }
setting() { grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- || true; }
is_release() { [[ "$1" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]]; }
pinned() { [[ "$(setting PCRM_VERSION)" =~ ^v?[0-9]+\.[0-9]+(\.[0-9]+)?$ ]]; }
is_newer() { [[ "$1" != "$2" && "$(printf '%s\n%s\n' "$1" "$2" | sort -V | tail -n 1)" == "$1" ]]; }

# Installs one release: a copy of the database first, then its own installer.
# exact: keep to that release's images (the stable one), not the newest
install_version() { # version, exact or newest
  local version="$1" size free need dump log code why new=.install.sh.new
  step="Backing up the database"
  status running
  dump="update-backups/before-update-$(date -u +%Y%m%dT%H%M%SZ).dump"
  size="$(docker compose exec -T db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" psql -h 127.0.0.1 -U postgres -d profitpad_crm_db -Atc "select pg_database_size(current_database())"' </dev/null 2>/dev/null || true)"
  [[ "$size" =~ ^[0-9]+$ ]] || fail "The database did not answer, so the CRM was not updated."
  free="$(df -Pk . | awk 'NR == 2 { print $4 }')"
  # room for the copy and for the new images, so the disk never fills up
  need=$((size / 1024 + 3 * 1024 * 1024))
  [[ "$free" =~ ^[0-9]+$ ]] && ((free > need)) || fail "Not enough free disk space for a backup and the new release ($((need / 1048576 + 1)) GB needed), so the CRM was not updated."
  mkdir -p update-backups && chmod 700 update-backups
  if ! docker compose exec -T db sh -c 'PGPASSWORD="$POSTGRES_PASSWORD" pg_dump -h 127.0.0.1 -U postgres -Fc profitpad_crm_db' </dev/null > "$dump" || [[ ! -s "$dump" ]]; then
    rm -f -- "${dump:?}"
    fail "The backup before the update failed, so the CRM was not updated."
  fi
  ls -1t update-backups/before-update-*.dump | tail -n +4 | while IFS= read -r old; do rm -f -- "${old:?}"; done

  step="Installing version $version"
  status running
  curl -fsSL --retry 6 --retry-delay 5 "https://github.com/$repo/releases/download/v$version/install.sh" -o "$new" && bash -n "$new" \
    || fail "Could not download version $version, so the CRM was not updated."
  log="$(mktemp)" || fail "The server's disk is full, so the CRM was not updated."
  if [[ "$2" == exact ]]; then
    PCRM_REQUIRE_UP=1 PCRM_INSTALL_RELEASE="$version" bash "$new" </dev/null 2>&1 | tee "$log"
  else
    PCRM_REQUIRE_UP=1 bash "$new" </dev/null 2>&1 | tee "$log"
  fi
  code="${PIPESTATUS[0]}"
  to="$(version_now)"
  why="$(grep '^install: ' "$log" | tail -n 1 | cut -c10-)"
  rm -f -- "${log:?}"
  why="${why:-The installer stopped}"
  [[ "$code" == 0 ]] || fail "${why%.}. A copy of the database from before is in $dir/$dump. On the server: journalctl -u $unit"
  chmod 644 "$new" && mv -f "$new" install.sh
}

update() {
  local latest
  step="Checking for a new release"
  status running
  ! pinned || fail "This server is set to stay on version $(setting PCRM_VERSION) (PCRM_VERSION in .env)."
  latest="$(curl -fsS --retry 4 --retry-delay 5 -m 60 -o /dev/null -w '%{redirect_url}' "https://github.com/$repo/releases/latest" || true)"
  latest="${latest##*/v}"
  is_release "$latest" || fail "Could not ask GitHub for the newest release. Try again in a few minutes."
  if [[ "$(setting PCRM_VERSION)" != main && "$from" == "$latest" ]]; then
    to="$from"
  else
    install_version "$latest" newest
  fi
  step=""
  finish ok
}

# Whether the server's own updates are this install's to do: only on Debian or
# Ubuntu, and only when nothing but this install runs on it (no proxy of its own
# in front, no other containers). PCRM_SERVER_UPDATES=on or off in .env decides.
server_is_ours() {
  command -v apt-get >/dev/null || return 1
  case "$(setting PCRM_SERVER_UPDATES)" in on) return 0 ;; off) return 1 ;; esac
  [[ "$(setting PCRM_SITE_ADDRESS)" != :* ]] || return 1
  local folders
  folders="$(docker ps --format '{{.Label "com.docker.compose.project.working_dir"}}' | sort -u)"
  [[ "$folders" == "$dir" ]]
}
# The server's updates ask for a restart: the usual marker file, or a kernel
# installed since it started (its initrd is written then)
restart_needed() {
  [[ -e /run/reboot-required || -e /var/run/reboot-required ]] && return 0
  [[ -n "$(find /boot -maxdepth 1 -name 'initrd.img-*' -newermt "$(uptime -s)" 2>/dev/null | head -n 1)" ]]
}
server_updates() {
  export DEBIAN_FRONTEND=noninteractive NEEDRESTART_SUSPEND=1
  local wait=(-o DPkg::Lock::Timeout=600) count
  apt-get "${wait[@]}" update </dev/null || return 1
  count="$(apt-get -s upgrade </dev/null | grep -c '^Inst' || true)"
  [[ "$count" != 0 ]] || return 0
  # settings files changed on this server are kept
  apt-get "${wait[@]}" -y -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold upgrade </dev/null || return 1
  server=updated
}

maintenance() {
  local problem="" stable
  if server_is_ours; then
    server=none
    step="Installing the server's own updates"
    status running
    server_updates || problem="The server's own updates failed. On the server: journalctl -u $unit"
    # an update of Docker itself restarts it, and the CRM with it
    for _ in $(seq 1 60); do docker compose exec -T db true </dev/null >/dev/null 2>&1 && break; sleep 2; done
  else
    server=skipped
  fi

  step="Checking for a stable release"
  status running
  stable="$(curl -fsSL --retry 4 --retry-delay 5 -m 60 "https://raw.githubusercontent.com/$repo/main/deploy/install/stable.txt" 2>/dev/null | head -n 1 | tr -d '[:space:]' || true)"
  to="$from"
  # never backwards: a newer release may have changed the database
  if ! pinned && [[ "$(setting PCRM_VERSION)" != main ]] && is_release "$stable" && is_release "$from" && is_newer "$stable" "$from"; then
    install_version "$stable" exact
  fi

  step=""
  if [[ -n "$problem" ]]; then fail "$problem"; fi
  if [[ "$server" != skipped ]] && restart_needed; then
    server=restarted
    finish ok
    systemctl reboot || { final=""; server=updated; fail "The server needs a restart for its updates, and could not restart itself."; }
    return 0
  fi
  finish ok
}

# signal-cli on its own: Signal's servers stop taking old versions, and that
# must not wait for a release of the CRM. Never to an older one, whose files a
# newer one may have changed.
signal() {
  local name="${api%-api}-signal" image have want
  image="$(docker inspect --format '{{.Config.Image}}' "$name" 2>/dev/null || true)"
  [[ -n "$image" && -z "$(setting PCRM_SIGNAL_VERSION)" ]] || { finish ok; return 0; }
  have="${image##*:}"
  want="$(curl -fsSL --retry 4 --retry-delay 5 -m 60 "https://raw.githubusercontent.com/$repo/main/deploy/install/signal.txt" 2>/dev/null | head -n 1 | tr -d '[:space:]' || true)"
  is_release "$want" && is_release "$have" || fail "Could not ask GitHub which signal-cli to use."
  is_newer "$want" "$have" || { finish ok; return 0; }
  grep -q PCRM_SIGNAL_CURRENT docker-compose.yml || fail "This release's docker-compose.yml cannot change signal-cli on its own."
  # there before anything stops
  docker pull "${image%:*}:$want" </dev/null || fail "Could not download signal-cli $want."
  { grep -vE '^PCRM_SIGNAL_CURRENT=' .env || true; echo "PCRM_SIGNAL_CURRENT=$want"; } > .env.signal && chmod 600 .env.signal && mv -f .env.signal .env || fail "Could not write .env."
  docker compose up -d --no-deps signal </dev/null || fail "signal-cli $want did not start."
  finish ok
}

main() {
  # first, so a failed run is not started again by the same note; rm does not
  # follow a link left in its place
  if [[ -e "$notes/request" || -L "$notes/request" ]]; then
    rm -rf -- "${notes:?}/request"
  elif [[ -e "$notes/maintenance" || -L "$notes/maintenance" ]]; then
    kind=maintenance
    rm -rf -- "${notes:?}/maintenance"
  else
    kind=signal
    rm -rf -- "${notes:?}/signal"
  fi
  cd "$dir" || fail "the install folder $dir is gone"
  from="$(version_now)"
  "$kind"
}
main
exit
EOF
  } > "$update_script.new"
  chmod 700 "$update_script.new" && mv -f "$update_script.new" "$update_script"

  cat > "$units/$update_unit.service" <<EOF
# Written by install.sh in $PWD; rewritten on every run.
[Unit]
Description=ProfitPad CRM update or weekly maintenance ($PWD)
# Wants, not Requires: an update of Docker restarts it, which must not stop this
Wants=docker.service
After=docker.service

[Service]
Type=oneshot
WorkingDirectory=$PWD
Environment=HOME=/root
TimeoutStartSec=2h
ExecStart=/bin/bash $update_script
# killed while the CRM was stopped for it: the version there is starts again
ExecStopPost=-$(command -v docker) start $prefix-api
EOF
  cat > "$units/$update_unit.path" <<EOF
# Written by install.sh in $PWD; rewritten on every run.
[Unit]
Description=Watch for an update asked for from ProfitPad CRM ($PWD)

[Path]
PathExists=$request_dir/request
PathExists=$request_dir/maintenance
PathExists=$request_dir/signal

[Install]
WantedBy=multi-user.target
EOF
  # tells the CRM that updates work here; a result already there is kept
  if [[ ! -f "$status_dir/status.json" ]]; then
    echo '{"state": "ready"}' > "$status_dir/status.json"
    chmod 644 "$status_dir/status.json"
  fi
  # what this version of the service can do besides updates
  echo '{"maintenance": 1, "signal": 1}' > "$status_dir/features.json"
  chmod 644 "$status_dir/features.json"
  systemctl daemon-reload
  # restart: a changed list of notes to watch for is only read then
  if systemctl enable "$update_unit.path" >/dev/null 2>&1 && systemctl restart "$update_unit.path" >/dev/null 2>&1; then
    echo "a super admin can install updates from inside the CRM (PCRM_REMOTE_UPDATE=off in .env turns that off)"
  else
    rm -f "${status_dir:?}/status.json" "${status_dir:?}/features.json"
    echo "could not turn on $update_unit.path; update by running this script instead"
  fi
}
setup_updates

# Google Drive and OneDrive: the account is signed in once, on the
# pcrm_backup_remote volume (docker-compose.yml, backup-bucket "connect").
# Offered on a terminal while no account is connected; asked on every run
# until one is, and skipped with Enter.
backup_connected() {
  docker compose run --rm -T --entrypoint sh backup-bucket \
    -c "grep -q '^token = ' /config/rclone/rclone.conf 2>/dev/null" </dev/null >/dev/null 2>&1
}
backup_needs_connect=""
case "$(env_value PCRM_BACKUP_TARGET)" in
  drive://*|onedrive://*)
    if ! backup_connected; then
      backup_needs_connect=1
      if { : </dev/tty; } 2>/dev/null; then
        echo
        echo "Backups go to $(env_value PCRM_BACKUP_TARGET), which needs the account signed in"
        echo "once. You will need rclone on your own computer (https://rclone.org/install/)."
        if yes_no "$(ask 'Sign in now? [y/N]: ')"; then
          docker compose run --rm backup-bucket connect </dev/tty && backup_needs_connect="" || true
        fi
      fi
    fi
    ;;
esac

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
fi

# Keep asking the CRM for /health until it answers, so "Done" means it can be
# opened. Asked on this server (127.0.0.1), with the certificate checked: it is
# only issued once the address and ports 80 and 443 work from outside. Gives up
# after 5 minutes with what to look at; the install itself is fine by then.
crm_is_up=""
wait_until_up() {
  local site host url deadline=$((SECONDS + 300)) args=()
  site="$(env_value PCRM_SITE_ADDRESS)"
  host="$(env_value PCRM_URL)"; host="${host#*://}"; host="${host%%/*}"; host="${host%%:*}"
  if [[ -n "$proxy_port" ]]; then
    url="http://127.0.0.1:$proxy_port/health"
  elif [[ "$site" == :* ]]; then
    url="http://127.0.0.1$site/health"
  else
    url="https://$host/health"
    args=(--resolve "$host:443:127.0.0.1")
  fi
  echo
  echo "waiting for the CRM to answer (up to 5 minutes; a new certificate takes a minute or so)"
  while true; do
    if curl -fsS -m 10 ${args[@]+"${args[@]}"} "$url" >/dev/null 2>&1; then
      crm_is_up=1
      echo "the CRM is up"
      return 0
    fi
    ((SECONDS < deadline)) || break
    printf '.'
    sleep 3
  done
  echo
  echo "The CRM is installed but does not answer yet. Check that the address points at this"
  echo "server and that ports 80 and 443 are open, then look at: sudo docker compose logs --tail 30 web api"
  echo "Running this script again is safe, and checks again."
}
wait_until_up
# an update asked for from inside the CRM reports a CRM that did not come back
if [[ -n "${PCRM_REQUIRE_UP:-}" && -z "$crm_is_up" ]]; then
  die "The new version is installed, but the CRM does not answer yet."
fi
# Tidies the tables this release's migrations rewrote (db/vacuum.sh), while the
# CRM is in use: in the background, nobody waits for it, and a release without
# it, or a failure, changes nothing. Its container goes away by itself.
if [[ -n "$crm_is_up" ]]; then
  docker compose run -d --rm --no-deps -T migrate vacuum </dev/null >/dev/null 2>&1 || true
fi

# The images of the versions before the last one, a few hundred MB each and the
# renderer more. The last one stays (before-<name>), to go back to by hand.
# Never forced: Docker keeps what a container uses, this install's or another's.
# Beside the ones this install remembers: ones of ours that have no name left,
# and, where this is the only install, older releases by their number.
tidy_images() {
  local s id ref keep=" " gone=0
  for s in api web renderer migrate; do
    keep+="$(image_of "$prefix-$s") $(docker image inspect --format '{{.Id}}' "$registry/profitpad-crm-$s:before-$prefix" 2>/dev/null || true) "
  done
  keep+="$(image_of "$prefix-db") "
  {
    cat .old-images 2>/dev/null || true
    for s in api web renderer migrate; do
      docker images -q --no-trunc --filter dangling=true --filter "reference=$registry/profitpad-crm-$s" 2>/dev/null || true
    done
  } | sort -u > .old-images.new
  : > .old-images
  while IFS= read -r id; do
    [[ -n "$id" ]] && docker image inspect "$id" >/dev/null 2>&1 || continue
    if [[ "$keep" != *" $id "* ]] && docker rmi "$id" >/dev/null 2>&1; then gone=$((gone + 1)); else echo "$id" >> .old-images; fi
  done < .old-images.new
  rm -f .old-images.new
  if [[ "$(find /var/lib/profitpad-crm/pg-installs -maxdepth 1 -type f 2>/dev/null | wc -l)" -eq 1 ]]; then
    for s in api web renderer migrate; do
      while IFS= read -r ref; do
        [[ "${ref##*:}" =~ ^[0-9]+\.[0-9]+\.[0-9]+$ ]] || continue
        id="$(docker image inspect --format '{{.Id}}' "$ref" 2>/dev/null || true)"
        [[ "$keep" == *" $id "* ]] || { docker rmi "$ref" >/dev/null 2>&1 && gone=$((gone + 1)); } || true
      done < <(docker images --format '{{.Repository}}:{{.Tag}}' "$registry/profitpad-crm-$s" 2>/dev/null || true)
    done
  fi
  [[ "$gone" == 0 ]] || echo "removed $gone images of older versions"
}
[[ -z "$crm_is_up" ]] || tidy_images

if [[ "$admins" == 0 ]]; then
  echo
  if [[ -n "$proxy_port" ]]; then
    echo "Done. Point your reverse proxy at http://127.0.0.1:$proxy_port, then open $(env_value PCRM_URL)."
    echo "For nginx: https://raw.githubusercontent.com/$repo/main/deploy/install/nginx-proxy.conf"
  else
    if [[ -n "$crm_is_up" ]]; then
      echo "Done. Open $(env_value PCRM_URL) and sign in."
    else
      echo "Once it answers, open $(env_value PCRM_URL) and sign in."
    fi
  fi
  if [[ "$(env_value PCRM_STRICT_MODE)" == 1 ]]; then
    echo "Strict mode is on. Work through docs/hipaa.md before any health data goes in."
  fi
  echo "Save a copy of .env and db.env (in $PWD) in a password manager, away from this"
  echo "server. Backups hold only the data: restoring one needs the passphrase and keys in"
  echo "these files, and without the keys saved secrets and shared file links stop working."
  if [[ -z "$(env_value PCRM_BACKUP_TARGET)" ]]; then
    echo "Backups are not set up yet: docs/self-hosting.md, Backups."
  fi
  if [[ -n "$backup_needs_connect" ]]; then
    echo "Backups need the account signed in: sudo docker compose run --rm backup-bucket connect"
  fi
  if [[ -z "$(env_value GOOGLE_CLIENT_ID)" && -z "$(env_value MICROSOFT_CLIENT_ID)" ]]; then
    echo "Nobody can sign in yet: fill in the Google or Microsoft keys in .env, then: docker compose up -d"
  fi
else
  echo "Updated."
  if [[ -n "$backup_needs_connect" ]]; then
    echo "Backups need the account signed in: sudo docker compose run --rm backup-bucket connect"
  fi
fi
