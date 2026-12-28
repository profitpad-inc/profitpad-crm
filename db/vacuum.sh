#!/usr/bin/env bash
# A migration that rewrites a table leaves its visibility map empty, and
# autovacuum does not come by for that: every query that could be answered
# from an index alone then also reads the table. VACUUM fills it in, for
# tables over 8 MB with an empty map, smallest first.
#
# Never part of migrate.sh: the CRM is down until that is done. install.sh
# starts this in the background once the CRM is up. People keep reading and
# saving meanwhile, and it pauses as autovacuum does, to leave them the disk.
# Safe to run any time and to stop halfway: the next run goes on.
#
# Connection: as migrate.sh, as the role that owns the tables (pc_migrator).
set -uo pipefail

export PGOPTIONS="${PGOPTIONS:-} -c vacuum_cost_delay=2ms -c statement_timeout=30min"

tables="$(psql -X -At -v ON_ERROR_STOP=1 -c "
  select format('%I.%I', n.nspname, c.relname)
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where c.relkind = 'r' and c.relpersistence = 'p' and c.relallvisible = 0 and c.reltuples > 0
    and n.nspname !~ '^pg_' and n.nspname <> 'information_schema'
    and pg_relation_size(c.oid) > 8 * 1024 * 1024 and pg_has_role(c.relowner, 'usage')
  order by pg_relation_size(c.oid)")" || exit 1

failed=0
while IFS= read -r table; do
  [[ -n "$table" ]] || continue
  echo "vacuum $table"
  # skip_locked: a table someone holds is left for the next run
  psql -X -q -v ON_ERROR_STOP=1 -c "vacuum (analyze, skip_locked) $table" </dev/null || failed=1
done <<< "$tables"
exit "$failed"
