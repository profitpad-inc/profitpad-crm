#!/usr/bin/env bash
# Looks at the migrations that no release has yet, and says what would keep
# people waiting on a CRM with a lot of records: tables written anew, indexes
# built while nobody can save, whole tables read or changed under a lock. For
# one marked "-- pcrm:online" (migrate.sh) also what the version that is still
# running could miss. Prints one line for each problem and ends with 1.
#
#   ./db/check-migrations.sh             the ones not in the newest release's tag
#   ./db/check-migrations.sh 0248        this one and later
#
# Known and fine as it is? Say why, in the comment at the top of the migration:
#   -- pcrm:accepted rewrites crm.pc_0010: at most a few hundred rows
# with the words this script prints after the file's name.
#
# Uses the same throwaway cluster as test-local.sh, which must have run once.
# It tries each migration on a few records of every object: a change that only
# happens for some data can go unseen, so it does not replace reading the file.
set -euo pipefail
root="$(cd "$(dirname "$0")/.." && pwd)"
data="${PCRM_TEST_PGDATA:-/tmp/pcrm-test-db}"
port="${PCRM_TEST_PORT:-5499}"
dir="${PCRM_CHECK_MIGRATIONS:-$root/db/migrations}"
db=pcrm_check
[[ -S "$data/.s.PGSQL.$port" ]] || { echo "run ./db/test-local.sh first (no test database at $data)" >&2; exit 1; }
su() { psql -X -q -v ON_ERROR_STOP=1 -h "$data" -p "$port" -U postgres "$@"; }

if [[ $# -gt 0 ]]; then
  released="$(ls "$dir" | LC_ALL=C sort | awk -v from="$1" '$0 < from')"
else
  tag="$(git -C "$root" tag --list 'v*.*.*' --sort=-v:refname | head -n 1)"
  [[ -n "$tag" ]] || { echo "no release tag here; name the first migration to check" >&2; exit 1; }
  released="$(git -C "$root" ls-tree --name-only "$tag" db/migrations/ | sed 's#.*/##')"
fi
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"; su -d postgres -c "drop database if exists $db" >/dev/null 2>&1 || true' EXIT
mkdir -p "$tmp/db/migrations"
cp "$root/db/migrate.sh" "$tmp/db/"
new=()
for f in $(ls "$dir" | LC_ALL=C sort); do
  if grep -qxF "$f" <<<"$released"; then cp "$dir/$f" "$tmp/db/migrations/"; else new+=("$f"); fi
done
[[ ${#new[@]} -gt 0 ]] || { echo "no unreleased migrations"; exit 0; }

su -d postgres -c "drop database if exists $db" -c "create database $db" 2>/dev/null
su -d "$db" -f "$root/db/bootstrap/000_superuser.sql" >/dev/null 2>&1
export PGHOST=127.0.0.1 PGPORT="$port" PGUSER=pc_migrator PGDATABASE="$db" PGOPTIONS="-c client_min_messages=warning -c pcrm.skip_example_records=on"
"$tmp/db/migrate.sh" > "$tmp/log" 2>&1 || { cat "$tmp/log" >&2; exit 1; }

# a few records of every object, and what notices a table written anew
su -d "$db" <<'SQL' >/dev/null
do $$ declare c text; begin
  for c in select object_type_id from meta.pc_0001 where schema_name = 'crm' and object_type_id ~ '^pc_[0-9]{4}$' loop
    begin
      execute format('insert into crm.%I (name) select ''sample '' || i from generate_series(1, 5) i', c);
      set constraints all immediate;
      set constraints all deferred;
    exception when others then
      begin execute format('insert into crm.%I default values', c); set constraints all immediate; set constraints all deferred; exception when others then null; end;
    end;
  end loop;
  -- with a choice in every dropdown, one at a time: rules between them can refuse some
  for c in
    select format('update crm.%I set %I = array[%L]', p.object_type_id, p.api_name, (select o.api_value from meta.pc_0003 o where o.property_id = p.pc_0002_id and o.record_status = 'active' order by o.display_order limit 1))
    from meta.pc_0002 p join meta.pc_0001 o on o.object_type_id = p.object_type_id and o.schema_name = 'crm'
    where p.type = 'dropdown' and p.record_status = 'active' and exists (select 1 from meta.pc_0003 x where x.property_id = p.pc_0002_id and x.record_status = 'active')
  loop
    begin execute c; exception when others then null; end;
  end loop;
end $$;
create schema chk;
create table chk.rewritten (t oid);
create function chk.note() returns event_trigger language plpgsql security definer as $$ begin insert into chk.rewritten values (pg_event_trigger_table_rewrite_oid()); end $$;
create event trigger chk_note on table_rewrite execute function chk.note();
-- what is there before a migration
create view chk.things as
  select 'table ' || c.oid::regclass as what from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind in ('r', 'v', 'm') and n.nspname !~ '^(pg_|information_schema|chk)'
  union all select 'column ' || a.attrelid::regclass || '.' || a.attname || ' ' || format_type(a.atttypid, a.atttypmod) from pg_attribute a join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
    where c.relkind in ('r', 'v', 'm') and a.attnum > 0 and not a.attisdropped and n.nspname !~ '^(pg_|information_schema|chk)'
  union all select 'function ' || p.oid::regprocedure from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname !~ '^(pg_|information_schema|chk|public)';
create table chk.before as select * from chk.things;
create table chk.tables as select oid, null::bigint as rows from pg_class where false;
create table chk.indexes as select indexrelid from pg_index where false;
create table chk.checks as select oid from pg_constraint where false;
create table chk.required as select attrelid, attnum from pg_attribute where false;
create function chk.start() returns void language sql security definer as $$
  truncate chk.rewritten, chk.before, chk.tables, chk.indexes, chk.checks, chk.required;
  insert into chk.before select * from chk.things;
  insert into chk.tables select c.oid, (xpath('/row/n/text()', query_to_xml(format('select count(*) as n from %s', c.oid::regclass), false, true, '')))[1]::text::bigint
    from pg_class c join pg_namespace n on n.oid = c.relnamespace where c.relkind = 'r' and n.nspname in ('crm', 'meta', 'auth', 'ui');
  insert into chk.indexes select indexrelid from pg_index;
  insert into chk.checks select oid from pg_constraint where convalidated;
  insert into chk.required select attrelid, attnum from pg_attribute where attnotnull;
$$;
-- tables that hold as much as people put into them; settings stay small
create function chk.grows(t oid) returns boolean language sql stable as $$
  select t::regclass::text ~ '^(crm\.pc_00(1|2|3|5[03]|6[789])|crm\.pc_[1-9]|crm\.pc_0005|meta\.(record_history|calc_queue|bulk_job_items)|auth\.(page_views|web_visitors|email_events|email_outbox|automation_runs|security_events|webhook_deliveries|mailbox_messages))'
$$;
create function chk.found(online boolean, concurrent boolean) returns setof text language sql security definer as $$
  select 'rewrites ' || t.oid::regclass from chk.tables t where t.oid in (select r.t from chk.rewritten r) and chk.grows(t.oid)
  union all
  select 'builds index ' || i.indexrelid::regclass || ' while nobody can save' from pg_index i join chk.tables t on t.oid = i.indrelid
    where i.indexrelid not in (select indexrelid from chk.indexes) and chk.grows(t.oid) and not concurrent
      and t.oid not in (select r.t from chk.rewritten r)
  union all
  select 'reads all of ' || t.oid::regclass || ' for ' || c.conname || ' (add it not valid, validate it later)' from pg_constraint c join chk.tables t on t.oid = c.conrelid
    where c.convalidated and c.contype in ('c', 'f') and c.oid not in (select oid from chk.checks) and chk.grows(t.oid)
      -- a check on a column added in the same step reads nothing worth counting
      and not exists (select 1 from unnest(c.conkey) k join pg_attribute a on a.attrelid = c.conrelid and a.attnum = k
        where not exists (select 1 from chk.before b where b.what like 'column ' || c.conrelid::regclass || '.' || a.attname || ' %'))
  union all
  select 'reads all of ' || t.oid::regclass || ' to make ' || a.attname || ' required' from pg_attribute a join chk.tables t on t.oid = a.attrelid
    where a.attnotnull and a.attnum > 0 and chk.grows(t.oid) and not exists (select 1 from chk.required r where r.attrelid = a.attrelid and r.attnum = a.attnum)
      and exists (select 1 from chk.before b where b.what like 'column ' || a.attrelid::regclass || '.' || a.attname || ' %')
  union all
  select 'changes every row of ' || t.oid::regclass from chk.tables t
    where chk.grows(t.oid) and t.rows > 0 and pg_stat_get_xact_tuples_updated(t.oid) + pg_stat_get_xact_tuples_deleted(t.oid) >= t.rows
  union all
  select 'takes away ' || b.what || ', which the running version may use' from chk.before b
    where online and b.what not in (select what from chk.things)
$$;
grant usage on schema chk to public;
SQL

bad=0
header() { awk '!/^--/ && NF { exit } { print }' "$dir/$1"; }
for f in "${new[@]}"; do
  mark="$(header "$f" | sed -n 's/^-- pcrm://p' | grep -v '^accepted ' | head -n 1 || true)"
  online=false; concurrent=false
  [[ "$mark" == online* ]] && online=true
  [[ "$mark" == "online concurrently" ]] && concurrent=true
  case "$mark" in ""|online|"online concurrently") ;; *) echo "$f: the mark \"$mark\" is not one migrate.sh knows"; bad=1 ;; esac
  grep -q '^-- pcrm:' <(header "$f") || ! grep -q '^-- pcrm:' "$dir/$f" || { echo "$f: a mark must be in the comment at the top of the file"; bad=1; }
  sed -E '/^--/!s/ concurrently( |$)/\1/g' "$dir/$f" > "$tmp/one.sql"
  {
    echo "begin;"
    echo "select chk.start() \\g /dev/null"
    echo "set local role pc_migrator; set local crm.actor = 'system:migration'; set local crm.source = 'migration';"
    echo "\\o /dev/null"; echo "\\i $tmp/one.sql"; echo "\\o"
    echo "set constraints all immediate; reset role;"
    echo "select * from chk.found($online, $concurrent);"
    echo "commit;"
  } > "$tmp/run.sql"
  su -d "$db" -At -f "$tmp/run.sql" > "$tmp/found" || { echo "$f failed"; exit 1; }
  if [[ $concurrent == true ]]; then
    # only what can be run again after it stopped halfway
    grep -viE '^ *--|concurrently' "$dir/$f" | grep -iE '\b(create|drop|alter|update|insert|delete|truncate|grant|revoke) ' | sed 's/^/holds something else: /' >> "$tmp/found" || true
    grep -iE 'index concurrently' "$dir/$f" | grep -viE '^ *--|index concurrently if (not )?exists' | sed 's/^/cannot be run again (if exists, if not exists): /' >> "$tmp/found" || true
  fi
  while IFS= read -r line; do
    [[ -n "$line" ]] || continue
    ok=""
    while IFS= read -r a; do [[ -n "$a" && "$line" == "${a%%:*}"* ]] && ok=1; done < <(header "$f" | sed -n 's/^-- pcrm:accepted //p')
    if [[ -n "$ok" ]]; then echo "$f: $line (accepted)"; else echo "$f: $line"; bad=1; fi
  done < "$tmp/found"
done
[[ "$bad" == 0 ]] && echo "checked ${#new[@]} unreleased migrations: nothing keeps people waiting"
exit "$bad"
