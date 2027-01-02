#!/usr/bin/env bash
# Entrypoint of the migrate image (db/Dockerfile). Connects to the db service
# as the superuser (POSTGRES_PASSWORD, from deploy/db.env) and runs one of:
#
#   migrate                              (default) roles and settings, the
#                                        API's login, then every new
#                                        migration. Safe to re-run; compose
#                                        runs it on every "up".
#   online                               the same, but only the migrations that
#                                        are safe while the CRM is in use, up
#                                        to the first that is not (migrate.sh);
#                                        exits with 10 when some are left. The
#                                        installer runs it before it stops the
#                                        old version.
#   add-admin <email> <first> <last>     a user with the admin role, who can
#                                        then sign in with Google or Microsoft
#   vacuum                               tidies tables a migration rewrote
#                                        (vacuum.sh); install.sh starts it
#                                        once the CRM is up
#   psql                                 superuser shell
#   restore [--yes] [latest|<stamp>|<dump> [<files tar>]]
#                                        replaces the database (and the
#                                        stored files) with a backup; see
#                                        docs/self-hosting.md, "Backups"
#   move <host>                          copies everything from the database
#                                        server at <host> into the empty, newer
#                                        one at PGHOST, and compares the two;
#                                        install.sh runs it to move an install
#                                        to a newer Postgres
#   export [--encrypt|--no-encrypt]      one archive of everything (CSV per
#                                        object, associations, a pg_dump,
#                                        the stored files and a README) for
#                                        a client who leaves; see
#                                        docs/offboarding.md
#
# From the folder with docker-compose.yml:
#   docker compose run --rm migrate add-admin you@example.com Your Name
#   docker compose run --rm restore latest   (the restore service: this image
#                                        as root, with the backup and files
#                                        volumes mounted)
#   sudo PCRM_EXPORT_DIR=/srv/handover docker compose run --rm export --encrypt
#                                        (the export service: this image as
#                                        root, the files volume read-only and
#                                        PCRM_EXPORT_DIR at /export)
#
# Environment: POSTGRES_PASSWORD (superuser), PCRM_API_PASSWORD (the API's
# database password, PGPASSWORD in .env), PGHOST (default db),
# PCRM_BACKUP_PASSPHRASE (restore of .gpg backups), PCRM_EXPORT_PASSPHRASE
# (export --encrypt; asked for when empty).
set -euo pipefail

export PGHOST="${PGHOST:-db}"
export PGPORT="${PGPORT:-5432}"
export PGDATABASE="${PGDATABASE:-profitpad_crm_db}"
export PGUSER=postgres
export PGPASSWORD="${POSTGRES_PASSWORD:-}"
dir=/pcrm-db

die() { echo "migrate: $*" >&2; exit 1; }
[[ -n "$PGPASSWORD" ]] || die "POSTGRES_PASSWORD is not set (db.env)"

as_super() { psql -X -q -v ON_ERROR_STOP=1 "$@"; }

wait_for_db() {
  for _ in $(seq 1 60); do
    pg_isready -q && { use_tools_of "$PGHOST"; return 0; }
    sleep 1
  done
  die "the database at $PGHOST:$PGPORT did not answer within a minute"
}
server_major() { psql -X -At -h "$1" -d postgres -c "select current_setting('server_version_num')::int / 10000"; }
# psql, pg_dump and pg_restore of the server's own version come first (Dockerfile)
use_tools_of() {
  local major
  major="$(server_major "$1")" || die "cannot sign in to the database at $1"
  [[ -x "/usr/lib/postgresql/$major/bin/pg_dump" ]] || die "this image has no tools for Postgres $major"
  export PATH="/usr/lib/postgresql/$major/bin:$PATH"
}

cmd="${1:-migrate}"
[[ $# -gt 0 ]] && shift
case "$cmd" in
  migrate|online)
    wait_for_db
    [[ -n "${PCRM_API_PASSWORD:-}" ]] || die "PCRM_API_PASSWORD is not set (PGPASSWORD in .env)"
    echo "roles and settings"
    as_super -f "$dir/bootstrap/000_superuser.sql"
    echo "API login"
    as_super -f "$dir/bootstrap/001_api_login.sql"
    # Which queries take the most time (docker-compose.yml loads the library).
    # In the postgres database, so it is in no backup or export, and only the
    # superuser may read it: docker compose run --rm migrate psql -d postgres
    PGOPTIONS="-c client_min_messages=warning" as_super -d postgres \
      -c "create extension if not exists pg_stat_statements" \
      -c "revoke all on pg_stat_statements, pg_stat_statements_info from public" \
      -c "revoke all on function pg_stat_statements(boolean), pg_stat_statements_info() from public" \
      || echo "query statistics are not available; the update goes on" >&2
    # Migrations run as pc_migrator, which owns everything they create. The
    # superuser connects (pc_migrator has no password) and switches role at
    # the start of the session, so nothing runs with superuser rights.
    echo "migrations"
    how=(); [[ "$cmd" == migrate ]] || how=(online)
    PGOPTIONS="-c role=pc_migrator" "$dir/migrate.sh" ${how[@]+"${how[@]}"}
    ;;
  add-admin)
    wait_for_db
    [[ $# -ge 3 ]] || die "usage: add-admin <email> <first name> <last name>"
    email="$1"; first="$2"; shift 2; last="$*"
    PGOPTIONS="-c role=pc_migrator" psql -X -q -v ON_ERROR_STOP=1 \
      -v email="$email" -v first="$first" -v last="$last" <<'SQL'
begin;
set local crm.actor = 'system:setup';
set local crm.source = 'setup';
-- the user, unless one with this email already exists (email is a list, migration 0129)
insert into crm.pc_0000 (name, first_name, last_name, email)
select :'first' || ' ' || :'last', :'first', :'last', jsonb_build_array(jsonb_build_object('value', lower(btrim(:'email'))))
where not exists (select 1 from crm.pc_0000 where email @> jsonb_build_array(jsonb_build_object('value', lower(btrim(:'email')))) and record_status = 'active');
-- the admin role (a fresh install has one, "Super Admin")
insert into auth.role_assignments (role_id, user_id)
select r.id, u.pc_0000_id
from (select id from auth.roles where is_admin order by id limit 1) r
cross join (select pc_0000_id from crm.pc_0000 where email @> jsonb_build_array(jsonb_build_object('value', lower(btrim(:'email')))) and record_status = 'active') u
where not exists (select 1 from auth.role_assignments a where a.role_id = r.id and a.user_id = u.pc_0000_id);
-- the admin role is all they need: drop the default role ("View Only") that every new user is given
with gone as (
  delete from auth.role_assignments a
  using auth.roles d, crm.pc_0000 u
  where a.role_id = d.id and d.is_default and not d.is_admin and a.team_id is null
    and a.user_id = u.pc_0000_id and u.email @> jsonb_build_array(jsonb_build_object('value', lower(btrim(:'email')))) and u.record_status = 'active'
    and exists (select 1 from auth.role_assignments x join auth.roles r on r.id = x.role_id
                where x.user_id = u.pc_0000_id and r.is_admin)
  returning a.user_id, a.role_id
)
insert into auth.security_events (event, actor, user_id, target_type, target_id, details)
select 'role.unassigned', meta.actor(), user_id, 'role', role_id::text, '{}' from gone;
select format('%s is an admin (user %s); sign in with Google or Microsoft using that email', meta.primary_value(email), pc_0000_id)
from crm.pc_0000 where email @> jsonb_build_array(jsonb_build_object('value', lower(btrim(:'email')))) and record_status = 'active' \gset msg_
\echo :msg_format
commit;
SQL
    ;;
  vacuum)
    wait_for_db
    PGOPTIONS="-c role=pc_migrator" exec "$dir/vacuum.sh"
    ;;
  psql)
    wait_for_db
    exec psql "$@"
    ;;
  move)
    # Run while nothing else uses the old database (install.sh stops the API).
    # Only reads from the old server; the new one must be empty. Anything that
    # fails or differs ends it with an error, and the old one is as it was.
    from="${1:-}"
    [[ -n "$from" ]] || die "usage: move <host of the old database server>"
    wait_for_db
    old_major="$(server_major "$from")" || die "cannot sign in to the database at $from"
    new_major="$(server_major "$PGHOST")"
    [[ "$new_major" -gt "$old_major" ]] || die "$PGHOST runs Postgres $new_major, which is not newer than $old_major"
    used="$(psql -X -At -c "select count(*) from pg_class c join pg_namespace n on n.oid = c.relnamespace where n.nspname !~ '^pg_' and n.nspname <> 'information_schema'")"
    [[ "$used" == 0 ]] || die "the database at $PGHOST is not empty"
    work="$(mktemp -d /tmp/pcrm-move.XXXXXX)"
    trap 'rm -rf -- "${work:?}"' EXIT
    trap 'exit 1' INT TERM HUP
    jobs="$(nproc)"; [[ "$jobs" -le 4 ]] || jobs=4
    export PGOPTIONS="-c client_min_messages=warning"
    echo "move: roles"
    # the superuser is there already, with the password from db.env
    pg_dumpall -h "$from" --roles-only | grep -vE '^(CREATE|ALTER) ROLE postgres[ ;]' > "$work/roles.sql"
    as_super -d postgres -f "$work/roles.sql"
    echo "move: reading the database from Postgres $old_major"
    pg_dump -h "$from" -d "$PGDATABASE" -Fd -j "$jobs" -f "$work/dump"
    echo "move: loading it into Postgres $new_major"
    # --create: with its owner, settings (time zone), rights and sorting rules
    as_super -d postgres -c "drop database \"$PGDATABASE\""
    pg_restore -d postgres --create --exit-on-error -j "$jobs" "$work/dump"
    echo "move: statistics"
    vacuumdb -q -d "$PGDATABASE" --analyze-only -j "$jobs"
    echo "move: comparing the two"
    contents() { # host: every table with its rows, every sequence, and how many there are of the rest
      psql -X -At -v ON_ERROR_STOP=1 -h "$1" -d "$PGDATABASE" <<'SQL'
set search_path = pg_catalog;
set default_transaction_read_only = on;
select format('select %L, count(*) from %I.%I;', 'rows ' || n.nspname || '.' || c.relname, n.nspname, c.relname)
from pg_class c join pg_namespace n on n.oid = c.relnamespace
where c.relkind in ('r', 'm') and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
order by n.nspname collate "C", c.relname collate "C" \gexec
select 'sequence ' || schemaname || '.' || sequencename, last_value from pg_sequences order by schemaname collate "C", sequencename collate "C";
with own as (select oid, nspname from pg_namespace where nspname !~ '^pg_' and nspname <> 'information_schema')
select 'relations ' || relkind::text, count(*) from pg_class where relnamespace in (select oid from own) group by relkind
union all select 'functions', count(*) from pg_proc where pronamespace in (select oid from own)
union all select 'triggers', count(*) from pg_trigger where not tgisinternal
union all select 'policies', count(*) from pg_policy
-- Postgres 18 also lists every "not null" as a constraint
union all select 'constraints ' || contype::text, count(*) from pg_constraint where connamespace in (select oid from own) and contype <> 'n' group by contype
union all select 'indexes that work', count(*) from pg_index i join pg_class c on c.oid = i.indexrelid where c.relnamespace in (select oid from own) and i.indisvalid
union all select 'setting ' || x, 1 from pg_db_role_setting s, unnest(setconfig) x where setdatabase = (select oid from pg_database where datname = current_database())
order by 1;
SQL
    }
    contents "$from" > "$work/old.txt" & reading=$!
    contents "$PGHOST" > "$work/new.txt"
    wait "$reading" || die "reading the old database again failed"
    [[ -s "$work/old.txt" ]] || die "the old database looks empty"
    if ! diff "$work/old.txt" "$work/new.txt" >&2; then
      die "the copy differs from the original (see above)"
    fi
    echo "move: the copy is complete ($(grep -c '^rows ' "$work/new.txt") tables, $(awk -F'|' '/^rows / { n += $2 } END { printf "%d", n }' "$work/new.txt") rows)"
    ;;
  restore)
    # A backup from the backup services (deploy/install/docker-compose.yml):
    # profitpad_crm_db_<stamp>.dump.gpg and profitpad_crm_files_<stamp>.tar.gpg,
    # fetched into $PCRM_RESTORE_DIR (default /backup/restore) with
    # "docker compose run --rm backup-bucket fetch". Unencrypted .dump and
    # .tar files work too. The database is restored into a new database that
    # then takes the old one's name; the old one is kept, renamed, until you
    # drop it. Files are unpacked over the files volume (/data/files).
    wait_for_db
    yes=""
    [[ "${1:-}" == --yes ]] && { yes=1; shift; }
    src="${PCRM_RESTORE_DIR:-/backup/restore}"
    want="${1:-latest}"
    if [[ "$want" == */* || "$want" == *.dump* ]]; then
      db_file="$want"; files_file="${2:-}"
    else
      if [[ "$want" == latest ]]; then
        db_file="$(ls "$src"/profitpad_crm_db_*.dump* 2>/dev/null | LC_ALL=C sort | tail -n 1 || true)"
      else
        db_file="$(ls "$src"/profitpad_crm_db_"$want".dump* 2>/dev/null | head -n 1 || true)"
      fi
      [[ -n "$db_file" ]] || die "no backup $want in $src. Fetch one first: docker compose run --rm backup-bucket fetch latest"
      stamp="${db_file##*/profitpad_crm_db_}"; stamp="${stamp%%.dump*}"
      files_file="$(ls "$src"/profitpad_crm_files_"$stamp".tar* 2>/dev/null | head -n 1 || true)"
    fi
    [[ -f "$db_file" ]] || die "$db_file not found"
    [[ -z "$files_file" || -f "$files_file" ]] || die "$files_file not found"
    if [[ "$db_file" == *.gpg || "$files_file" == *.gpg ]]; then
      [[ -n "${PCRM_BACKUP_PASSPHRASE:-}" ]] || die "PCRM_BACKUP_PASSPHRASE is not set (.env); the backup cannot be decrypted without it"
      export GNUPGHOME="$(mktemp -d)"
    fi
    # the file's contents on stdout, decrypted if it is a .gpg
    unpack() {
      if [[ "$1" == *.gpg ]]; then
        gpg --batch --quiet --pinentry-mode loopback --passphrase-fd 3 --decrypt "$1" 3<<<"$PCRM_BACKUP_PASSPHRASE"
      else
        cat "$1"
      fi
    }
    if [[ -n "$files_file" ]]; then
      [[ -d /data/files && -w /data/files ]] || die "the files volume is not mounted at /data/files (use the restore service: docker compose run --rm restore)"
    fi
    busy="$(psql -X -At -d postgres -c "select count(*) from pg_stat_activity where datname = '$PGDATABASE'")"
    [[ "$busy" == 0 ]] || die "$busy connection(s) to $PGDATABASE are open. Stop the API first: docker compose stop api web"
    new="${PGDATABASE}_restoring"
    old="${PGDATABASE}_before_restore_$(date -u +%Y%m%d%H%M%S)"
    echo "restore: database from $(basename "$db_file")"
    [[ -n "$files_file" ]] && echo "restore: stored files from $(basename "$files_file")"
    echo "restore: the current database is kept as $old"
    if [[ -z "$yes" ]]; then
      [[ -t 0 ]] || die "restore replaces the database; run it in a terminal, or add --yes"
      read -r -p "Type the database name ($PGDATABASE) to go on: " answer
      [[ "$answer" == "$PGDATABASE" ]] || die "stopped; nothing changed"
    fi
    PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -d postgres \
      -c "drop database if exists \"$new\"" -c "create database \"$new\" template template0"
    # roles and database settings first (owner, timezone, grants): pg_restore
    # without --create does not carry them
    PGDATABASE="$new" PGOPTIONS="-c client_min_messages=warning" as_super -f "$dir/bootstrap/000_superuser.sql"
    # Several jobs at once need the dump as a plain file. A decrypted one goes
    # into a folder only root can open, inside this container, and is deleted
    # as soon as it is loaded; Docker deletes the container's files with it
    # (run --rm) should this be killed first. Without the room for it, or on one
    # processor, it is read straight from the encrypted file as before.
    load() {
      local jobs plain="$db_file" size free
      jobs="$(nproc)"; [[ "$jobs" -le 4 ]] || jobs=4
      if [[ "$jobs" -gt 1 && "$db_file" == *.gpg ]]; then
        # mktemp -d: a folder only its owner can open
        private="$(mktemp -d /tmp/pcrm-restore.XXXXXX)"
        # the loaded database is about as large as the one there is now
        size="$(psql -X -At -d postgres -c "select pg_database_size('$PGDATABASE')")"
        size=$((size + $(stat -c %s "$db_file") + 1073741824))
        free="$(df -PB1 "$private" | awk 'NR == 2 { print $4 }')"
        if [[ "$free" -gt "$size" ]]; then
          plain="$private/db.dump"
          unpack "$db_file" > "$plain" || return 1
        else
          jobs=1
          echo "restore: not enough free disk space to load it with several jobs at once; this takes longer"
        fi
      fi
      if [[ "$jobs" -gt 1 ]]; then
        pg_restore -d "$new" --exit-on-error -j "$jobs" "$plain" || return 1
        [[ -z "$private" ]] || rm -rf -- "${private:?}"
      else
        unpack "$db_file" | pg_restore -d "$new" --exit-on-error --single-transaction
      fi
    }
    private=""
    trap '[[ -z "$private" ]] || rm -rf -- "${private:?}"' EXIT
    trap 'exit 1' INT TERM HUP
    echo "restore: loading the database (into a new one; nothing changes if it fails)"
    if ! load; then
      psql -X -q -d postgres -c "drop database if exists \"$new\"" || true
      die "loading the backup failed (see above); the database was not changed"
    fi
    psql -X -q -v ON_ERROR_STOP=1 -d postgres -1 \
      -c "alter database \"$PGDATABASE\" rename to \"$old\"" \
      -c "alter database \"$new\" rename to \"$PGDATABASE\""
    echo "restore: database restored"
    if [[ -n "$files_file" ]]; then
      echo "restore: unpacking the stored files"
      unpack "$files_file" | tar -xpf - -C /data/files --numeric-owner || die "unpacking the files failed (the database is already restored)"
      echo "restore: files restored"
    fi
    echo
    echo "Done. Start everything again (this also applies migrations newer than the backup):"
    echo "  docker compose up -d"
    echo "Once the CRM looks right, drop the old database:"
    echo "  docker compose run --rm migrate psql -d postgres -c 'drop database \"$old\"'"
    ;;
  export)
    # One archive for a client who leaves (docs/offboarding.md), written to
    # /export (PCRM_EXPORT_DIR on the host, mounted by the export service):
    #   README.txt        what is in it and how to use it
    #   objects.csv       every object, its CSV and how many records it has
    #   properties.csv    every property: label, type, description
    #   csv/<object>.csv  active and archived records, read through the
    #                     crm.<object> views (dropdowns as value and __label)
    #   csv/associations.csv
    #   files_index.csv   each stored file: id, name, path in the archive and
    #                     the records it belongs to
    #   files/            the files volume as it is
    #   database/profitpad_crm_db.dump   pg_dump -Fc of the whole database
    #   database/roles.sql               roles to create before restoring it
    #                                    anywhere else
    #   SHA256SUMS        a checksum of every file above
    # --encrypt: gpg AES-256 with PCRM_EXPORT_PASSPHRASE (asked for when
    # empty); --no-encrypt: a plain .tar.gz. One of them is required unless
    # PCRM_EXPORT_PASSPHRASE is set.
    wait_for_db
    mode=""
    for a in "$@"; do
      case "$a" in
        --encrypt) mode=encrypt ;;
        --no-encrypt) mode=plain ;;
        *) die "usage: export [--encrypt|--no-encrypt]" ;;
      esac
    done
    pass="${PCRM_EXPORT_PASSPHRASE:-}"
    if [[ -z "$mode" ]]; then
      [[ -n "$pass" ]] || die "say whether to encrypt the archive: export --encrypt (asks for a passphrase, or reads PCRM_EXPORT_PASSPHRASE) or export --no-encrypt"
      mode=encrypt
    fi
    [[ -d /export && -w /export ]] || die "/export is not a writable folder; run the export service with PCRM_EXPORT_DIR set to a host folder that exists"
    [[ -d /data/files ]] || die "the files volume is not mounted at /data/files (use the export service: docker compose run --rm export)"
    if [[ "$mode" == encrypt ]]; then
      if [[ -z "$pass" ]]; then
        [[ -t 0 ]] || die "no PCRM_EXPORT_PASSPHRASE and no terminal to ask for one"
        read -r -s -p "Passphrase for the archive: " pass; echo
        read -r -s -p "The same passphrase again: " again; echo
        [[ "$pass" == "$again" ]] || die "the two passphrases differ; nothing was written"
        unset again
      fi
      [[ ${#pass} -ge 12 ]] || die "use a passphrase of at least 12 characters"
    fi
    busy="$(psql -X -At -d postgres -c "select count(*) from pg_stat_activity where datname = '$PGDATABASE'")"
    if [[ "$busy" != 0 ]]; then
      echo "export: note: $busy connection(s) to $PGDATABASE are open. The CSVs come from one snapshot, but"
      echo "export: the dump and the files are read after them. For an export that matches throughout,"
      echo "export: stop the CRM first: docker compose stop api web"
    fi
    stamp="$(date -u +%Y%m%dT%H%M%SZ)"
    name="profitpad_crm_export${PCRM_INSTANCE:+_$PCRM_INSTANCE}_$stamp"
    umask 077
    work="$(mktemp -d /tmp/pcrm-export.XXXXXX)"
    out_dir=""
    trap 'rm -rf "$work" ${out_dir:+"$out_dir"}' EXIT
    stage="$work/stage"
    mkdir -p "$stage/csv" "$stage/database"
    echo "export: records to CSV (one snapshot)"
    # \copy writes relative to the current folder: the stage
    (cd "$stage" && PGOPTIONS="-c client_min_messages=warning" psql -X -q -v ON_ERROR_STOP=1 -v work="$work" <<'SQL'
set timezone = 'UTC';
begin isolation level repeatable read;
create temp table export_objects on commit drop as
select o.object_type_id as code, o.api_name, o.label_singular, o.label_plural, o.kind, o.record_status
from meta.objects o
where o.schema_name = 'crm' and o.kind <> 'system'
  and to_regclass(format('crm.%I', o.api_name)) is not null
  and to_regclass(format('crm.%I', o.object_type_id)) is not null;
create temp table export_names (object_type_id text, record_id text, name text, record_status text) on commit drop;
create temp table export_file_owners (file_id text, object_type_id text, record_id text, how text) on commit drop;
-- per object: its names (for associations.csv and files_index.csv), its CSV, and
-- the files its file properties hold
\pset tuples_only on
\pset format unaligned
\o :work/generated.sql
select line from (
  select 1 as step, o.api_name as k, format(
    'insert into pg_temp.export_names select %L, %I, name, record_status from crm.%I where record_status in (''active'', ''archived'');',
    o.code, o.code || '_id', o.code) as line
  from pg_temp.export_objects o
  union all
  select 2, o.api_name, format(
    '\copy (select %s from crm.%I where record_status in (''active'', ''archived'') order by created_at, %I) to %L with (format csv, header)',
    (select string_agg(case when c.data_type = 'ARRAY' then format('array_to_string(%1$I, ''; '') as %1$I', c.column_name)
                            else quote_ident(c.column_name) end, ', ' order by c.ordinal_position)
       from information_schema.columns c where c.table_schema = 'crm' and c.table_name = o.api_name),
    o.api_name, o.code || '_id', 'csv/' || o.api_name || '.csv')
  from pg_temp.export_objects o
  union all
  select 3, o.api_name || '.' || c.column_name, format(
    'insert into pg_temp.export_file_owners select %s, %L, %I, %L from crm.%I where record_status in (''active'', ''archived'') and %I is not null;',
    case when c.data_type = 'ARRAY' then format('unnest(%I)', c.column_name) else quote_ident(c.column_name) end,
    o.code, o.code || '_id', 'property: ' || coalesce(p.label, p.api_name), o.api_name, c.column_name)
  from pg_temp.export_objects o
  join meta.pc_0002 p on p.object_type_id = o.code and p.type = 'file' and p.record_status = 'active'
  join information_schema.columns c on c.table_schema = 'crm' and c.table_name = o.api_name and c.column_name = p.api_name
) g
order by step, k;
\o
\pset tuples_only off
\pset format aligned
\i :work/generated.sql
-- files associated with a record
insert into pg_temp.export_file_owners
select ab.record_id, ab.other_object_type_id, ab.other_record_id, 'association' || coalesce(' (' || nullif(ab.label, '') || ')', '')
from crm.associations_both ab
join pg_temp.export_names n on n.object_type_id = ab.other_object_type_id and n.record_id = ab.other_record_id
where ab.object_type_id = 'pc_0050';
create temp view export_objects_csv as
select o.api_name as object, o.label_singular, o.label_plural, o.code, o.kind, o.record_status as object_status,
  count(n.record_id) as records, 'csv/' || o.api_name || '.csv' as csv_file
from pg_temp.export_objects o
left join pg_temp.export_names n on n.object_type_id = o.code
group by o.api_name, o.label_singular, o.label_plural, o.code, o.kind, o.record_status;
create temp view export_properties_csv as
select o.api_name as object, p.api_name as property, p.label, p.type, p.description, p.record_status as status,
  p.read_only, p.is_native
from meta.pc_0002 p
join pg_temp.export_objects o on o.code = p.object_type_id
where p.record_status <> 'deleted';
create temp view export_associations_csv as
select a.pc_0005_id as association_id,
  fo.api_name as from_object, a.from_id, fnm.name as from_name,
  l.label, coalesce(l.inverse_label, l.label) as inverse_label,
  tob.api_name as to_object, a.to_id, tnm.name as to_name,
  a.created_at
from crm.pc_0005 a
join pg_temp.export_names fnm on fnm.object_type_id = a.from_object_type and fnm.record_id = a.from_id
join pg_temp.export_names tnm on tnm.object_type_id = a.to_object_type and tnm.record_id = a.to_id
join meta.objects fo on fo.object_type_id = a.from_object_type
join meta.objects tob on tob.object_type_id = a.to_object_type
left join meta.pc_0004 l on l.pc_0004_id = a.label_id;
create temp view export_files_csv as
select f.pc_0050_id as file_id, f.name as file_name, f.mime_type, f.size_bytes,
  f.record_status as file_status, array_to_string(f.status, '; ') as upload_status,
  case when f.storage_key is not null then 'files/' || f.storage_key end as path_in_archive,
  f.checksum as crm_checksum, f.created_at,
  ob.api_name as belongs_to_object, w.record_id as belongs_to_id, n.name as belongs_to_name, w.how
from crm.pc_0050 f
left join (select distinct file_id, object_type_id, record_id, how from pg_temp.export_file_owners) w on w.file_id = f.pc_0050_id
left join pg_temp.export_names n on n.object_type_id = w.object_type_id and n.record_id = w.record_id
left join meta.objects ob on ob.object_type_id = w.object_type_id
where f.record_status in ('active', 'archived');
\copy (select * from pg_temp.export_objects_csv order by code) to 'objects.csv' with (format csv, header)
\copy (select * from pg_temp.export_properties_csv order by object, property) to 'properties.csv' with (format csv, header)
\copy (select * from pg_temp.export_associations_csv order by created_at, association_id) to 'csv/associations.csv' with (format csv, header)
\copy (select * from pg_temp.export_files_csv order by created_at, file_id, belongs_to_object, belongs_to_id) to 'files_index.csv' with (format csv, header)
-- for README.txt
\pset tuples_only on
\pset format unaligned
\o :work/counts.txt
select format('  %-44s %10s', csv_file, records) from pg_temp.export_objects_csv order by code;
select format('  %-44s %10s', 'csv/associations.csv', count(*)) from pg_temp.export_associations_csv;
select format('  %-44s %10s', 'files_index.csv (stored files)', count(distinct file_id)) from pg_temp.export_files_csv;
\o :work/migration.txt
select coalesce(max(filename), '') from meta.migrations;
-- the roles the row-level security policies name, for restoring the dump
-- into another Postgres (README.txt)
\o database/roles.sql
select '-- Roles the row-level security policies of this database name. Run this before';
select '-- pg_restore into a Postgres other than a ProfitPad install (README.txt).';
select format('do $r$ begin if not exists (select from pg_roles where rolname = %L) then create role %I nologin; end if; end $r$;', r.rolname, r.rolname)
from (select distinct r.rolname from pg_policy p cross join unnest(p.polroles) as x(oid) join pg_roles r on r.oid = x.oid order by 1) r;
\o
commit;
SQL
    ) || die "writing the CSVs failed (see above); nothing was written to /export"
    echo "export: database (pg_dump -Fc)"
    pg_dump -Fc -d "$PGDATABASE" -f "$stage/database/profitpad_crm_db.dump" || die "pg_dump failed (see above); nothing was written to /export"
    nfiles="$(find /data/files -type f | wc -l | tr -d ' ')"
    fbytes="$(du -sb /data/files | cut -f1)"
    pgver="$(psql -X -At -c 'show server_version' | cut -d' ' -f1)"
    cat > "$stage/README.txt" <<EOF
ProfitPad CRM export
====================

CRM address:     ${PCRM_URL:-(not recorded)}
Install name:    ${PCRM_INSTANCE:-(default)}
Exported at:     $stamp (UTC)
Database:        $PGDATABASE, Postgres $pgver, last migration $(cat "$work/migration.txt")
Encrypted:       $([[ "$mode" == encrypt ]] && echo "yes, the archive this folder came from (gpg, AES-256)" || echo "no")

This folder holds everything the CRM stored: every record, every association
between records, every uploaded file, and a full copy of the database.

What is here
------------

README.txt
  This file.

objects.csv
  One row per object (contacts, companies, deals, your custom objects and the
  rest): its name, its CSV file and how many records went into it.

properties.csv
  One row per property of each object: its name in the CSVs, its label in
  the CRM, its type and description. Archived properties are listed too;
  their values are in the database dump, not in the CSVs.

csv/<object>.csv
  The records of one object, one row each, active and archived (the
  record_status column says which). Merged and deleted records are not in
  the CSVs; they are in the database dump.
  - <object>_id (for example pc_0010_id) is the record's id. The same ids
    appear in csv/associations.csv and files_index.csv.
  - Dropdowns: the column holds the stored value and <property>__label the
    text people saw in the CRM.
  - Several values in one cell (multi-select dropdowns, file properties,
    lists of ids) are separated by "; ".
  - <property>__all columns (emails, phones) hold every value as JSON.
  - Times are UTC, written as 2026-11-30 14:05:00+00.
  - Files are UTF-8 CSV with a header row. In Excel use Data > From Text/CSV
    and pick UTF-8, so accented letters come through.

csv/associations.csv
  One row per association between two records: from_object and from_id,
  to_object and to_id, both records' names, and the association's label as
  seen from each side (label from the "from" record, inverse_label from the
  "to" record). Associations with a merged or deleted record are left out.

files_index.csv
  One row per stored file and record it belongs to: file_id, the file's
  name, type and size, path_in_archive (where its bytes are in files/), and
  belongs_to_object, belongs_to_id and belongs_to_name. "how" says whether
  the file is associated with the record or held in one of its file
  properties. A file that belongs to no record has one row with those
  columns empty; a file that belongs to several records has one row each.
  Files in files/ are stored under their id, without their name or
  extension: use this list to find them. (csv/files.csv lists the same files
  as CRM records, one row each, without the records they belong to.)

files/
  The stored files exactly as the CRM kept them ($nfiles files, $fbytes bytes):
  files/blobs/<last two characters of the id>/<id>. files/uploads holds
  uploads that never finished.

database/profitpad_crm_db.dump
  The whole database, made with pg_dump -Fc (Postgres $pgver): records in every
  state, the history of every change, settings, users and roles, custom
  views and automations, the security log. Restore it into Postgres $pgver or
  newer:
    createdb crm
    psql -d crm -f database/roles.sql
    pg_restore --no-owner --no-privileges -d crm database/profitpad_crm_db.dump
  database/roles.sql creates the few roles (without logins) that the
  database's row-level security policies name. Without them pg_restore
  reports errors for those policies and skips them; every row still loads.
  Into a new ProfitPad CRM install, use its restore command instead
  (docs/self-hosting.md, "Restoring"), which keeps users and permissions.
  Secrets the CRM stored for connected apps are encrypted with the install's
  MASTER_ENCRYPTION_KEY (in its .env file), which is not in this export.

SHA256SUMS
  A SHA-256 checksum of every file above. To check that nothing changed:
    sha256sum -c SHA256SUMS

Counts
------

$(cat "$work/counts.txt")
EOF
    echo "export: checksums"
    {
      (cd "$stage" && find . -type f ! -name SHA256SUMS -print0 | LC_ALL=C sort -z | xargs -0 sha256sum | sed 's#  \./#  #')
      (cd /data && find files -type f -print0 | LC_ALL=C sort -z | xargs -0 -r sha256sum)
    } > "$work/SHA256SUMS" || die "writing checksums failed"
    mv "$work/SHA256SUMS" "$stage/SHA256SUMS"
    out="/export/$name.tar.gz"
    [[ "$mode" == encrypt ]] && out="$out.gpg"
    echo "export: writing $(basename "$out")"
    # tar exits 1 when a file changed while it was read: still a usable archive
    pack() {
      { tar -czf - --transform "s,^,$name/,S" -C "$stage" README.txt SHA256SUMS objects.csv properties.csv files_index.csv csv database \
          -C /data files || [[ $? -eq 1 ]]; }
    }
    # Written in a new folder of root's own next to where it goes, then moved:
    # if others may write to /export, a file they put there first never receives
    # the archive.
    out_dir="$(mktemp -d /export/.partial.XXXXXXXXXX)" || die "could not make a folder in /export"
    part="$out_dir/$(basename "$out")"
    if [[ "$mode" == encrypt ]]; then
      export GNUPGHOME="$work/gnupg"; mkdir -m 700 "$GNUPGHOME"
      pack | gpg --batch --yes --quiet --pinentry-mode loopback --passphrase-fd 3 \
        --symmetric --cipher-algo AES256 --compress-algo none --output "$part" 3<<<"$pass" \
        || die "writing the archive failed (see above)"
    else
      pack > "$part" || die "writing the archive failed (see above)"
    fi
    (cd "$out_dir" && sha256sum "$(basename "$out")" > "$(basename "$out").sha256")
    chmod 600 "$part" "$part.sha256"
    # -T: a folder or a link to one with that name is an error, not a place to put it
    mv -fT "$part" "$out" && mv -fT "$part.sha256" "$out.sha256" || die "could not move the archive into place"
    rmdir "$out_dir"; out_dir=""
    host_dir="${PCRM_EXPORT_DIR:-the export folder}"
    echo
    echo "Done: $host_dir/$(basename "$out") ($(stat -c %s "$out") bytes)"
    echo "      $host_dir/$(basename "$out").sha256"
    echo "SHA-256: $(cut -d' ' -f1 "$out.sha256")"
    echo
    if [[ "$mode" == encrypt ]]; then
      echo "To open it: gpg --decrypt $(basename "$out") | tar -xzf -   (asks for the passphrase)"
      echo "Send the passphrase separately from the archive."
    else
      echo "To open it: tar -xzf $(basename "$out")"
      echo "This archive is NOT encrypted. Move it only over an encrypted connection."
    fi
    echo "Both files are owned by root, readable by root only. Hand them over, then delete"
    echo "them from this server once the client confirms they arrived (docs/offboarding.md)."
    ;;
  *)
    sed -n '2,45p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
