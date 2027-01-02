#!/usr/bin/env bash
# Runs the SQL test suite against a throwaway local Postgres (Homebrew
# postgresql@18, as the CRM runs; 15 and newer work), never against a real tenant: tests consume record ids.
#   ./db/test-local.sh            # creates/reuses a cluster in /tmp/pcrm-test-db on port 5499
# The cluster's superuser is postgres, as on a server. Clusters made by older
# versions of this script (superuser n8n, /tmp/pcrm-test-pg) are not reused.
set -euo pipefail

root="$(cd "$(dirname "$0")/.." && pwd)"
data="${PCRM_TEST_PGDATA:-/tmp/pcrm-test-db}"
port="${PCRM_TEST_PORT:-5499}"

have="$(initdb --version | grep -oE '[0-9]+' | head -n 1)"
if [[ -f "$data/PG_VERSION" && "$(cat "$data/PG_VERSION")" != "$have" ]]; then
  echo "the test database in $data is from Postgres $(cat "$data/PG_VERSION"), and the one on your PATH is $have." >&2
  echo "Stop it with the old one's pg_ctl, then move the folder away or delete it; it is made again." >&2
  exit 1
fi
if [[ ! -d "$data" ]]; then
  initdb -D "$data" -U postgres --auth=trust -E UTF8 --locale=en_US.UTF-8 >/dev/null
fi
# The superuser can run programs as you, so it signs in only over a socket in
# the cluster's own folder, which only you can open; the port is for the other
# roles. A cluster that is already running keeps the way it was started.
if ! pg_ctl -D "$data" status >/dev/null 2>&1; then
  hba="$data/pg_hba.conf"
  if ! grep -q '^host all postgres all reject' "$hba"; then
    { echo 'host all postgres all reject'; cat "$hba"; } > "$hba.new" && mv "$hba.new" "$hba"
  fi
  pg_ctl -D "$data" -w -o "-p $port -k '$data' -c listen_addresses=127.0.0.1" -l "$data/log" start >/dev/null
fi

su_host=127.0.0.1
[[ -S "$data/.s.PGSQL.$port" ]] && su_host="$data"
su() { psql -X -q -h "$su_host" -p "$port" -U postgres "$@"; }
su -d postgres -c "drop database if exists profitpad_crm_db" -c "create database profitpad_crm_db" >/dev/null
# roles and settings, as on a server (db/entrypoint.sh); no API login needed here
su -d profitpad_crm_db -v ON_ERROR_STOP=1 -f "$root/db/bootstrap/000_superuser.sql" >/dev/null

# the tests need an empty database: skip the example records (migration 0169)
PGOPTIONS="-c pcrm.skip_example_records=on" PGHOST=127.0.0.1 PGPORT="$port" PGUSER=pc_migrator PGDATABASE=profitpad_crm_db "$root/db/migrate.sh" | grep -v '^applying'
# Tests run a migration once more inside their own transaction, where an index
# cannot be built concurrently: from a copy without that word, as migrate.sh does.
copy="$(mktemp -d)"
trap 'rm -rf "$copy"' EXIT
cp -R "$root/db/tests" "$copy/tests"
mkdir "$copy/migrations"
for m in "$root"/db/migrations/*.sql; do sed -E '/^--/!s/ concurrently( |$)/\1/g' "$m" > "$copy/migrations/${m##*/}"; done
for t in "$copy"/tests/*.sql; do
  PGHOST=127.0.0.1 PGPORT="$port" PGUSER=pc_migrator PGDATABASE=profitpad_crm_db psql -X -v ON_ERROR_STOP=1 -f "$t" 2>&1 | grep -v '^NOTICE:  ok'
done
