#!/usr/bin/env bash
# Runs the real migrations plus RLS/RPC tests on a throwaway local Postgres 17 (no Docker needed).
# Usage: tests/run_db_tests.sh        Needs: initdb/pg_ctl (apt install postgresql-17) and psql.
set -euo pipefail
cd "$(dirname "$0")/.."
PGBIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)
TMP=$(mktemp -d)
trap '"$PGBIN/pg_ctl" -D "$TMP/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$TMP"' EXIT
"$PGBIN/initdb" -D "$TMP/data" -U postgres -A trust >/dev/null
"$PGBIN/pg_ctl" -D "$TMP/data" -o "-k $TMP -c listen_addresses='' -c timezone=UTC" -l "$TMP/log" start -w >/dev/null
psql_run() { psql -h "$TMP" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql_run -f tests/sql/00_local_supabase_stubs.sql
for f in supabase/migrations/*.sql; do echo "migration: $f"; psql_run -f "$f"; done
psql_run -f tests/sql/10_rls_tests.sql 2>&1 | sed -e 's/^psql:[^ ]* NOTICE:  /  /' -e '/^$/d'
exit ${PIPESTATUS[0]}
