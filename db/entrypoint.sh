#!/usr/bin/env bash
# Entrypoint of the migrate image (db/Dockerfile). Connects to the db service
# as the superuser (POSTGRES_PASSWORD, from deploy/db.env) and runs one of:
#
#   migrate                              (default) roles and settings, the
#                                        API's login, then every new
#                                        migration. Safe to re-run; compose
#                                        runs it on every "up".
#   add-admin <email> <first> <last>     a user with the admin role, who can
#                                        then sign in with Google or Microsoft
#   psql                                 superuser shell
#   restore [--yes] [latest|<stamp>|<dump> [<files tar>]]
#                                        replaces the database (and the
#                                        stored files) with a backup; see
#                                        docs/self-hosting.md, "Backups"
#
# From the folder with docker-compose.yml:
#   docker compose run --rm migrate add-admin you@example.com Your Name
#   docker compose run --rm restore latest   (the restore service: this image
#                                        as root, with the backup and files
#                                        volumes mounted)
#
# Environment: POSTGRES_PASSWORD (superuser), PCRM_API_PASSWORD (the API's
# database password, PGPASSWORD in .env), PGHOST (default db),
# PCRM_BACKUP_PASSPHRASE (restore of .gpg backups).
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
    pg_isready -q && return 0
    sleep 1
  done
  die "the database at $PGHOST:$PGPORT did not answer within a minute"
}

cmd="${1:-migrate}"
[[ $# -gt 0 ]] && shift
case "$cmd" in
  migrate)
    wait_for_db
    [[ -n "${PCRM_API_PASSWORD:-}" ]] || die "PCRM_API_PASSWORD is not set (PGPASSWORD in .env)"
    echo "roles and settings"
    as_super -f "$dir/bootstrap/000_superuser.sql"
    echo "API login"
    as_super -f "$dir/bootstrap/001_api_login.sql"
    # Migrations run as pc_migrator, which owns everything they create. The
    # superuser connects (pc_migrator has no password) and switches role at
    # the start of the session, so nothing runs with superuser rights.
    echo "migrations"
    PGOPTIONS="-c role=pc_migrator" "$dir/migrate.sh"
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
  psql)
    wait_for_db
    exec psql "$@"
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
    echo "restore: loading the database (one transaction; nothing changes if it fails)"
    if ! unpack "$db_file" | pg_restore -d "$new" --exit-on-error --single-transaction; then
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
  *)
    sed -n '2,25p' "$0" | sed 's/^# \{0,1\}//'
    exit 1
    ;;
esac
