#!/usr/bin/env bash
# Applies db/migrations/*.sql in order and records them in meta.migrations.
# Safe to re-run: applied files are skipped.
#
#   ./db/migrate.sh           everything new. On a database that has migrations
#                             already, all of it in one transaction: if one
#                             fails, nothing changed, and the version of the
#                             CRM from before still fits. A new database gets
#                             them one by one.
#   ./db/migrate.sh online    only the new ones marked as safe while the CRM is
#                             in use, up to the first that is not: nothing ever
#                             runs ahead of it. Exits with 10 when some are left.
#   ./db/migrate.sh each      everything new, one transaction each
#
# The mark is a line of its own in the comment at the top of the file:
#   -- pcrm:online                 adds things, and every version of the CRM that
#                                  can still be running works with it. In one
#                                  transaction, which gives up when it waits half
#                                  a second for somebody's save, and tries again.
#   -- pcrm:online concurrently    only "create index concurrently if not exists"
#                                  and "drop index concurrently if exists" (made
#                                  with \gexec where names vary) and analyze.
#                                  Without a transaction. Stopped halfway, it is
#                                  run again: an index that was not finished goes
#                                  first. In a transaction (the CRM is stopped,
#                                  or new) the word concurrently is left out.
# Anything else has no mark, and the CRM is stopped for it (docs/RULES.md).
#
# Connection comes from the usual libpq env vars, defaulting to a local database:
#   PGHOST=localhost PGPORT=5432 PGUSER=pc_migrator PGDATABASE=profitpad_crm_db ./db/migrate.sh
set -euo pipefail

export PGHOST="${PGHOST:-localhost}"
export PGPORT="${PGPORT:-5432}"
export PGUSER="${PGUSER:-pc_migrator}"
export PGDATABASE="${PGDATABASE:-profitpad_crm_db}"

mode="${1:-all}"
case "$mode" in all|online|each) ;; *) echo "usage: migrate.sh [online|each]" >&2; exit 1 ;; esac
dir="$(cd "$(dirname "$0")" && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
psql_q() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }
# one update at a time: a second one waits here, then finds nothing left to do
lock="select pg_advisory_lock(hashtext('pcrm.migrate'));"

psql_q -c "create schema if not exists meta; create table if not exists meta.migrations (filename text primary key, applied_at timestamptz not null default now());"

# 0000_baseline.sql replaced migrations 0001 to 0088. A database that already
# ran those has everything the baseline would create, so record it as applied
# instead of running it.
psql_q -c "insert into meta.migrations (filename) select '0000_baseline.sql' where exists (select 1 from meta.migrations where filename = '0088_rename_roles.sql') on conflict do nothing;"

applied="$(psql -X -At -v ON_ERROR_STOP=1 -c "select filename from meta.migrations")"
new=()
# byte-order sort so 0004_x runs before 0004a_x regardless of locale
while IFS= read -r file; do
  name="${file##*/}"
  [[ $'\n'"$applied"$'\n' == *$'\n'"$name"$'\n'* ]] || new+=("$name")
done < <(ls "$dir"/migrations/*.sql | LC_ALL=C sort)

# the mark: "online", "online concurrently" or nothing
mark() { awk '!/^--/ && NF { exit } sub(/^-- pcrm:/, "") { print; exit }' "$dir/migrations/$1"; }

# what one file does inside a transaction
part() {
  echo "\\echo applying $1"
  echo "set local crm.actor = 'system:migration';"
  echo "set local crm.source = 'migration';"
  echo "\\o /dev/null"
  if [[ "$(mark "$1")" == "online concurrently" ]]; then
    sed -E '/^--/!s/ concurrently( |$)/\1/g' "$dir/migrations/$1" > "$tmp/$1"
    echo "\\i $tmp/$1"
  else
    echo "\\i $dir/migrations/$1"
  fi
  echo "\\o"
  # checks put off to the end of the transaction and settings: nothing goes on
  # into the next file
  echo "set constraints all immediate;"
  echo "set constraints all deferred;"
  echo "reset all;"
  echo "insert into meta.migrations (filename, applied_at) values ('$1', clock_timestamp());"
}

# 0: applied (or it already was), 1: failed, 2: it kept waiting for a lock
run_online() {
  local name="$1" kind="$2" try
  if [[ "$kind" == "online concurrently" ]]; then
    {
      echo "\\o /dev/null"
      echo "$lock"
      echo "\\o"
      echo "select exists (select 1 from meta.migrations where filename = '$name') as done \\gset"
      echo "\\if :done"
      echo "\\q"
      echo "\\endif"
      echo "\\echo applying $name while the CRM is in use"
      echo "select format('drop index concurrently if exists %I.%I', n.nspname, c.relname) from pg_index i join pg_class c on c.oid = i.indexrelid join pg_namespace n on n.oid = c.relnamespace where not i.indisvalid and c.relowner = current_user::regrole \\gexec"
      echo "\\i $dir/migrations/$name"
      echo "insert into meta.migrations (filename) values ('$name');"
    } > "$tmp/run.sql"
    psql_q -f "$tmp/run.sql" || return 1
    return 0
  fi
  {
    echo "\\set VERBOSITY verbose"
    echo "begin;"
    echo "\\o /dev/null"
    echo "${lock/advisory_lock/advisory_xact_lock}"
    echo "\\o"
    echo "select exists (select 1 from meta.migrations where filename = '$name') as done \\gset"
    echo "\\if :done"
    echo "\\q"
    echo "\\endif"
    echo "set local lock_timeout = '500ms';"
    part "$name" | sed '1s/$/ while the CRM is in use/'
    echo "commit;"
  } > "$tmp/run.sql"
  for try in $(seq 1 60); do
    if psql_q -f "$tmp/run.sql" 2> "$tmp/err"; then
      cat "$tmp/err" >&2
      return 0
    fi
    # waited for a lock, or two waited for each other: nothing changed
    grep -qE 'ERROR: +(55P03|40P01)' "$tmp/err" || { cat "$tmp/err" >&2; return 1; }
    sleep 1
  done
  return 2
}

if [[ "$mode" == online ]]; then
  for name in ${new[@]+"${new[@]}"}; do
    kind="$(mark "$name")"
    if [[ "$kind" != online && "$kind" != "online concurrently" ]]; then
      echo "$name needs the CRM to be stopped"
      exit 10
    fi
    code=0
    run_online "$name" "$kind" || code=$?
    [[ "$code" != 2 ]] || { echo "$name did not get its turn while the CRM is in use"; exit 10; }
    [[ "$code" == 0 ]] || { echo "FAILED: $name" >&2; exit 1; }
  done
elif [[ ${#new[@]} -gt 0 ]]; then
  if [[ "$mode" == each || -z "$applied" ]]; then
    for name in "${new[@]}"; do
      { echo "begin;"; part "$name"; echo "commit;"; } > "$tmp/run.sql"
      psql_q -f "$tmp/run.sql" || { echo "FAILED: $name (rolled back)" >&2; exit 1; }
    done
  else
    {
      echo "begin;"
      echo "\\o /dev/null"
      echo "${lock/advisory_lock/advisory_xact_lock}"
      echo "\\o"
      for name in "${new[@]}"; do part "$name"; done
      echo "commit;"
    } > "$tmp/run.sql"
    psql_q -f "$tmp/run.sql" || { echo "FAILED (see above); nothing was changed" >&2; exit 1; }
  fi
fi
echo "migrations up to date"
