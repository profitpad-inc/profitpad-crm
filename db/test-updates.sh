#!/usr/bin/env bash
# Tests migrate.sh: updates from older releases, and updates that go wrong.
# On the throwaway cluster of test-local.sh, which must have run once; its own
# databases, so both can run at the same time. Needs the release tags.
#   ./db/test-updates.sh
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
data="${PCRM_TEST_PGDATA:-/tmp/pcrm-test-db}"
port="${PCRM_TEST_PORT:-5499}"
[[ -S "$data/.s.PGSQL.$port" ]] || { echo "run ./db/test-local.sh first (no test database at $data)" >&2; exit 1; }
su() { psql -X -q -At -v ON_ERROR_STOP=1 -h "$data" -p "$port" -U postgres "$@"; }
tmp="$(mktemp -d)"
dbs=(pcrm_up_new pcrm_up_old pcrm_up_fail)
trap 'for d in "${dbs[@]}"; do su -d postgres -c "drop database if exists $d with (force)" >/dev/null 2>&1 || true; done; rm -rf "$tmp"' EXIT
export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=pc_migrator PGOPTIONS="-c client_min_messages=warning -c pcrm.skip_example_records=on"

ok=0
pass() { ok=$((ok + 1)); echo "ok $*"; }
fail() { echo "FAILED: $*" >&2; exit 1; }
fresh() { su -d postgres -c "drop database if exists $1 with (force)" -c "create database $1" 2>/dev/null; su -d "$1" -f "$root/db/bootstrap/000_superuser.sql" >/dev/null 2>&1; }
# a db folder with the migrations of a release (or all there are now)
folder() { # name, tag or ""
  mkdir -p "$tmp/$1/migrations"; cp "$root/db/migrate.sh" "$tmp/$1/"
  if [[ -z "$2" ]]; then cp "$root"/db/migrations/*.sql "$tmp/$1/migrations/"
  else git -C "$root" archive "$2" db/migrations | tar -x -C "$tmp/$1" --strip-components=1; fi
}
migrate() { PGDATABASE="$2" "$tmp/$1/migrate.sh" ${3:+"$3"} > "$tmp/out" 2>&1; }
# everything in the schema, without the order columns were added in
shape() { pg_dump -s -U postgres -h "$data" -d "$1" | grep -vE '^(--|\\|$|SET |SELECT pg_catalog)' | sed 's/,$//' | LC_ALL=C sort; }
count() { su -d "$1" -c "select count(*) from meta.migrations"; }

folder now ""
fresh pcrm_up_new
migrate now pcrm_up_new || { cat "$tmp/out"; fail "a new database"; }
shape pcrm_up_new > "$tmp/new.shape"
all="$(count pcrm_up_new)"
pass "a new database: $all migrations"
migrate now pcrm_up_new && [[ "$(cat "$tmp/out")" == "migrations up to date" ]] || fail "nothing to do"
pass "nothing to do"

# from older releases, in one transaction
for tag in ${PCRM_TEST_RELEASES:-v0.3.40 v0.4.0 v0.4.3}; do
  folder "$tag" "$tag"
  fresh pcrm_up_old
  migrate "$tag" pcrm_up_old || { cat "$tmp/out"; fail "setting up $tag"; }
  from="$(count pcrm_up_old)"
  # some are for use while the CRM runs, but never ahead of one that is not
  code=0; migrate now pcrm_up_old online || code=$?
  [[ "$code" == 10 && "$(count pcrm_up_old)" == "$from" ]] || { cat "$tmp/out"; fail "$tag: something ran ahead"; }
  migrate now pcrm_up_old || { cat "$tmp/out"; fail "from $tag"; }
  diff <(grep -c . "$tmp/out") <(echo $((all - from + 1))) >/dev/null || { cat "$tmp/out"; fail "$tag: not every migration was named"; }
  [[ "$(su -d pcrm_up_old -c "select count(distinct xmin::text) from meta.migrations where filename > '$(ls "$tmp/$tag/migrations" | LC_ALL=C sort | tail -n 1)'")" == 1 ]] || fail "$tag: not one transaction"
  [[ "$(su -d pcrm_up_old -c "select string_agg(filename, ' ' order by applied_at) = string_agg(filename, ' ' order by filename collate \"C\") from meta.migrations")" == t ]] || fail "$tag: out of order"
  shape pcrm_up_old | diff "$tmp/new.shape" - > "$tmp/diff" || { head -n 40 "$tmp/diff"; fail "$tag ends up different from a new database"; }
  pass "from $tag: $((all - from)) migrations in order, all or nothing, the same as a new database"
done

# while the CRM is in use, with people saving and reading
folder last "$(git -C "$root" tag --list 'v*.*.*' --sort=-v:refname | head -n 1)"
fresh pcrm_up_old
migrate last pcrm_up_old
su -d postgres -c "create database pcrm_up_fail template pcrm_up_old"
su -d pcrm_up_fail -f "$root/db/bootstrap/000_superuser.sql" >/dev/null 2>&1
code=0; migrate now pcrm_up_old online || code=$?
if [[ "$code" == 0 ]]; then
  shape pcrm_up_old | diff "$tmp/new.shape" - > "$tmp/diff" || { head -n 40 "$tmp/diff"; fail "online ends up different"; }
  pass "all of this release while the CRM is in use: the same as a new database"
else
  pass "this release needs the CRM to be stopped: $(tail -n 1 "$tmp/out")"
fi

# ---- what goes wrong ---------------------------------------------------------
db=pcrm_up_fail
mkdir -p "$tmp/bad/migrations"; cp "$root/db/migrate.sh" "$tmp/bad/"
put() { cat > "$tmp/bad/migrations/$1"; }
q() { su -d "$db" -c "$1"; }
had="$(count $db)"

put 9001_a.sql <<< $'-- pcrm:online\ncreate table meta.t_a (id int);'
put 9002_b.sql <<< $'-- pcrm:online\ncreate table meta.t_b (id int);\nselect 1/0;'
put 9003_c.sql <<< $'-- pcrm:online\ncreate table meta.t_c (id int);'
code=0; migrate bad $db online || code=$?
[[ "$code" == 1 && "$(q "select to_regclass('meta.t_a') is not null, to_regclass('meta.t_b') is null, to_regclass('meta.t_c') is null")" == "t|t|t" ]] || fail "one that fails online"
pass "one that fails while the CRM is in use: the ones before it stay, it left nothing, the ones after did not run"

put 9002_b.sql <<< $'-- pcrm:online\ncreate table meta.t_b (id int);'
put 9004_d.sql <<< $'-- as before, no mark\ncreate table meta.t_d (id int);'
put 9005_e.sql <<< $'-- pcrm:online\ncreate table meta.t_e (id int);'
code=0; migrate bad $db online || code=$?
[[ "$code" == 10 && "$(q "select to_regclass('meta.t_c') is not null, to_regclass('meta.t_d') is null, to_regclass('meta.t_e') is null")" == "t|t|t" ]] || fail "stops at the first without a mark"
pass "mended and run again: goes on, and stops at the first without a mark"

put 9005_e.sql <<< $'-- pcrm:online\ncreate table meta.t_e (id int);\nselect 1/0;'
code=0; migrate bad $db || code=$?
[[ "$code" == 1 && "$(q "select to_regclass('meta.t_d') is null, to_regclass('meta.t_e') is null")" == "t|t" ]] || fail "all or nothing"
pass "one that fails with the CRM stopped: none of that part is left"
put 9005_e.sql <<< $'-- pcrm:online\nset local work_mem = \'99MB\';\nselect set_config(\'crm.channel\', \'left over\', true);\ncreate table meta.t_e (id int);'
put 9006_f.sql <<< $'-- no mark\ncreate table meta.t_f as select current_setting(\'work_mem\') as m, coalesce(current_setting(\'crm.channel\', true), \'\') as c, current_setting(\'crm.actor\') as a, current_user::text as u;'
migrate bad $db || { cat "$tmp/out"; fail "mended"; }
[[ "$(q "select m <> '99MB', c, a, u from meta.t_f")" == "t||system:migration|pc_migrator" ]] || fail "settings go on into the next file: $(q 'table meta.t_f')"
pass "mended and run again: finished, and nothing goes on from one file into the next"

# an index build that is stopped halfway
q "create table meta.big as select i, 1 as same from generate_series(1, 200000) i; alter table meta.big owner to pc_migrator"
put 9007_g.sql <<< $'-- pcrm:online concurrently\ncreate index concurrently if not exists big_i on meta.big (i);\ncreate index concurrently if not exists big_same on meta.big (i, same);'
# someone's open transaction holds the build up, and then it is killed
psql -X -q -h "$data" -p "$port" -U postgres -d $db -c "begin; update meta.big set same = 2 where i = 1; select pg_sleep(6); rollback" >/dev/null &
sleep 1
migrate bad $db online & run=$!
for _ in $(seq 1 50); do [[ "$(q "select count(*) from pg_index where not indisvalid")" == 0 ]] || break; sleep 0.1; done
q "select pg_terminate_backend(pid) from pg_stat_activity where datname = '$db' and query ilike 'create index concurrently%'" >/dev/null
code=0; wait $run || code=$?
[[ "$code" == 1 && "$(q "select count(*) from pg_index where not indisvalid")" == 1 ]] || fail "expected an unfinished index ($code)"
migrate bad $db online || { cat "$tmp/out"; fail "index build again"; }
[[ "$(q "select count(*) filter (where indisvalid), count(*) from pg_index where indrelid = 'meta.big'::regclass")" == "2|2" ]] || fail "indexes after the second run"
pass "an index build that was killed: built again, none unfinished"
put 9008_h.sql <<< $'-- pcrm:online concurrently\nselect format(\'create index concurrently if not exists big_%s on meta.big (i)\', n) from generate_series(1, 2) n \\gexec\ndrop index concurrently if exists meta.big_same;'
put 9009_i.sql <<< $'-- no mark\nselect 1;'
migrate bad $db || { cat "$tmp/out"; fail "concurrently in a transaction"; }
[[ "$(q "select count(*) from pg_index where indisvalid and indrelid = 'meta.big'::regclass")" == 3 ]] || fail "indexes with the CRM stopped"
pass "the same kind with the CRM stopped, in the one transaction"

# somebody holds the table: give way, try again, and let others through meanwhile
put 9010_j.sql <<< $'-- pcrm:online\nalter table meta.big add column late int;'
psql -X -q -h "$data" -p "$port" -U postgres -d $db -c "begin; select count(*) from meta.big; select pg_sleep(5); commit" >/dev/null &
sleep 0.5
migrate bad $db online & run=$!
worst=0
while kill -0 $run 2>/dev/null; do
  t="$(su -d "$db" -c '\timing on' -c "select 1 from meta.big limit 1" | sed -n 's/^Time: \([0-9]*\).*/\1/p')"
  [[ "$t" -le "$worst" ]] || worst="$t"
  sleep 0.05
done
wait $run || { cat "$tmp/out"; fail "a busy table"; }
[[ "$worst" -lt 1500 && "$(q "select count(late) from meta.big")" == 0 ]] || fail "others waited $worst ms"
pass "a table in use for 5 seconds: done after it, others waited $worst ms at most"

# two at once
put 9011_k.sql <<< $'-- pcrm:online\nselect pg_sleep(1);\ncreate table meta.t_k (id int);'
PGDATABASE=$db "$tmp/bad/migrate.sh" online > "$tmp/out1" 2>&1 & a=$!
PGDATABASE=$db "$tmp/bad/migrate.sh" online > "$tmp/out2" 2>&1 & b=$!
wait $a && wait $b || { cat "$tmp/out1" "$tmp/out2"; fail "two at once"; }
[[ "$(q "select count(*) from meta.migrations where filename = '9011_k.sql'")" == 1 ]] || fail "two at once ran it twice"
pass "two updates at once: each migration once"
[[ "$(count $db)" == $((had + 11)) ]] || fail "$(count $db) of $((had + 11))"
echo "$ok checks passed"
