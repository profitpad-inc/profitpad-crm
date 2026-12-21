#!/usr/bin/env bash
# Wipes the public sandbox CRM (sandbox.profitpad.com, PCRM_SANDBOX_MODE) and
# sets it up again from nothing. Lives in the sandbox install's folder on
# ProfitPad's server (see HANDOFF.md, "Sandbox"; server values in LOCAL.md).
#
#   every Sunday 00:00 UTC   profitpad-sandbox-reset.timer
#   by hand, any time        sudo systemctl start profitpad-sandbox-reset
#                            (or: sudo bash /opt/profitpad-sandbox-crm/reset.sh)
#   its log                  journalctl -u profitpad-sandbox-reset
#
# 1. stops the install and deletes all of its Docker volumes: the database
#    (every record, user, session, setting and API key), the stored files,
#    Caddy's data and the (unused) backup volumes. Nothing is kept: the
#    sandbox has no backups.
# 2. starts it again: migrations build an empty database, and the API writes
#    the keys in .env (PCRM_SANDBOX_*) into it when it starts (sandbox-mode.ts)
# 3. fills it with the standard sample data (scripts/generate_sample_data.py)
#    through a one-off admin API key, which is revoked at the end
# 4. knowledge base articles: seed_knowledge below (not decided yet)
#
# Refuses to run anywhere but an install with PCRM_INSTANCE=sandbox and
# PCRM_SANDBOX_MODE=1 in its .env, so it can never wipe the live, defense or
# health CRM.
set -euo pipefail

die() { echo "sandbox reset: $*" >&2; exit 1; }
say() { printf '%s  %s\n' "$(date -u +%H:%M:%S)" "$*"; }

cd "$(dirname "$(readlink -f "$0")")"
[[ $EUID -eq 0 ]] || die "run as root (sudo)"
[[ -f .env && -f docker-compose.yml ]] || die "no install in $PWD"
env_value() { grep -E "^$1=" .env | tail -n 1 | cut -d= -f2- || true; }
[[ "$(env_value PCRM_INSTANCE)" == sandbox ]] || die "refusing: PCRM_INSTANCE in $PWD/.env is not sandbox"
[[ "$(env_value PCRM_SANDBOX_MODE)" == 1 ]] || die "refusing: PCRM_SANDBOX_MODE in $PWD/.env is not 1"

exec 9>/run/profitpad-sandbox-reset.lock
flock -n 9 || die "a reset is already running"

port="$(grep -oE '127\.0\.0\.1:[0-9]+:80' docker-compose.override.yml | head -n 1 | cut -d: -f2 || true)"
[[ -n "$port" ]] || die "no web port in docker-compose.override.yml"
base="http://127.0.0.1:$port"

# ---- 1. wipe --------------------------------------------------------------------
say "stopping the sandbox and deleting its volumes"
docker compose --profile backup --profile export down --volumes --remove-orphans </dev/null
# a volume still held by a stopped container survives "down": only this
# install's (pcrm_sandbox_*) are looked for
mapfile -t left < <(docker volume ls -q | grep -E '^pcrm_sandbox_' || true)
for v in "${left[@]}"; do docker volume rm "$v" >/dev/null || die "could not delete volume $v"; done
mapfile -t left < <(docker volume ls -q | grep -E '^pcrm_sandbox_' || true)
[[ ${#left[@]} -eq 0 ]] || die "volumes still there: ${left[*]}"

# ---- 2. start from nothing --------------------------------------------------------
say "starting a fresh sandbox (migrations run first)"
docker compose up -d --remove-orphans </dev/null
for _ in $(seq 1 90); do
  curl -fsS -o /dev/null "$base/health" && break
  sleep 4
done
curl -fsS -o /dev/null "$base/health" || die "the API did not come up within 6 minutes (docker compose logs api)"

# ---- 3. sample data ---------------------------------------------------------------
say "adding the sample data"
key="$(docker compose exec -T api node --import tsx src/cli/create-key.ts --name 'Sandbox sample data' --scopes admin --bootstrap </dev/null | grep -E '^pcrm_' | head -n 1)"
[[ -n "$key" ]] || die "could not make the API key for the sample data"
revoke() {
  docker compose exec -T db psql -X -q -U postgres -d profitpad_crm_db \
    -c "update auth.api_keys set revoked_at = now() where name = 'Sandbox sample data' and revoked_at is null" </dev/null || true
}
trap revoke EXIT
PCRM_API_URL="$base" PCRM_API_KEY="$key" python3 generate_sample_data.py </dev/null

# ---- 4. knowledge base ------------------------------------------------------------
# Not decided yet which articles the sandbox starts with. When it is, put them
# here (POST /v1/knowledge with $key, or a script next to this one), e.g.:
#   PCRM_API_URL="$base" PCRM_API_KEY="$key" python3 seed_knowledge.py </dev/null
seed_knowledge() {
  if [[ -f seed_knowledge.py ]]; then
    say "adding the knowledge base"
    PCRM_API_URL="$base" PCRM_API_KEY="$key" python3 seed_knowledge.py </dev/null
  fi
}
seed_knowledge

revoke
trap - EXIT
say "done: the sandbox is fresh; next wipe Sunday 00:00 UTC"
