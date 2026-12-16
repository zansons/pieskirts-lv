#!/usr/bin/env bash
# End to end test without Docker: Postgres 17 + PostgREST + the real Edge Function code (Deno) + box scripts.
# Needs: postgresql-17 server binaries, psql, deno, python3, and a PostgREST binary (POSTGREST_BIN or on PATH).
set -euo pipefail
cd "$(dirname "$0")/.."
PGBIN=$(ls -d /usr/lib/postgresql/*/bin 2>/dev/null | sort -V | tail -1)
POSTGREST_BIN="${POSTGREST_BIN:-$(command -v postgrest || echo /workspace/portal/tools/postgrest)}"
DENO="${DENO:-$(command -v deno || echo "$HOME/.deno/bin/deno")}"
TMP=$(mktemp -d)
cleanup() { kill "$PGR_PID" 2>/dev/null || true; "$PGBIN/pg_ctl" -D "$TMP/data" stop -m fast >/dev/null 2>&1 || true; rm -rf "$TMP"; }
PGR_PID=
trap cleanup EXIT
"$PGBIN/initdb" -D "$TMP/data" -U postgres -A trust >/dev/null
"$PGBIN/pg_ctl" -D "$TMP/data" -o "-k $TMP -c listen_addresses='' -c timezone=UTC" -l "$TMP/pg.log" start -w >/dev/null
psql_run() { psql -h "$TMP" -U postgres -d postgres -v ON_ERROR_STOP=1 -q -X "$@"; }
psql_run -f tests/sql/00_local_supabase_stubs.sql
for f in supabase/migrations/*.sql; do psql_run -f "$f"; done
psql_run -c "create role authenticator login noinherit; grant anon, authenticated, service_role to authenticator;"
JWT_SECRET=$(head -c 48 /dev/urandom | base64 | tr -d '/+=\n' | head -c 48)
PGRST_PORT=$((20000 + RANDOM % 10000)); FAKE_PORT=$((PGRST_PORT + 1))
PGRST_DB_URI="postgres://authenticator@/postgres?host=$TMP" PGRST_DB_SCHEMAS=public PGRST_DB_ANON_ROLE=anon PGRST_JWT_SECRET="$JWT_SECRET" PGRST_SERVER_PORT=$PGRST_PORT PGRST_SERVER_HOST=127.0.0.1 PGRST_DB_POOL=4 "$POSTGREST_BIN" >"$TMP/pgrst.log" 2>&1 &
PGR_PID=$!
for i in $(seq 1 50); do curl -fs "http://127.0.0.1:$PGRST_PORT/" >/dev/null 2>&1 && break; sleep 0.2; done
export PGHOST=$TMP PGRST_URL=http://127.0.0.1:$PGRST_PORT FAKE_PORT TEST_JWT_SECRET=$JWT_SECRET E2E_TMP=$TMP/e2e
export TEST_SECRET_KEY=sb_secret_test_$RANDOM$RANDOM TEST_PUBLISHABLE_KEY=sb_publishable_test_$RANDOM
export SUPABASE_URL=http://127.0.0.1:$FAKE_PORT SUPABASE_SERVICE_ROLE_KEY=$TEST_SECRET_KEY SUPABASE_ANON_KEY=$TEST_PUBLISHABLE_KEY
export ALLOWED_ORIGINS=https://pieskirts.lv,https://deploy-preview-*--strong-pastelito-6cfe66.netlify.app CRON_SECRET=test-cron-$RANDOM$RANDOM IP_HASH_SALT=test-salt
export SMTP_HOST=127.0.0.1 SMTP_PORT=1 SMTP_USER=test SMTP_PASS=test INTERNAL_NOTIFY_EMAIL=info@pieskirts.lv
mkdir -p $TMP/e2e
"$DENO" test --allow-all --lock=tests/deno.lock tests/integration/e2e_test.ts || { echo '--- postgrest log'; tail -20 "$TMP/pgrst.log"; exit 1; }
# Real browser test (skipped when no Chrome is installed; set CHROME_BIN to point at one).
CHROME_BIN="${CHROME_BIN:-$(command -v google-chrome || command -v chromium || true)}"
if [ -n "$CHROME_BIN" ]; then
  export CHROME_BIN SITE_PORT=$((FAKE_PORT + 1))
  export ALLOWED_ORIGINS="$ALLOWED_ORIGINS,http://127.0.0.1:$SITE_PORT,http://127.0.0.1:$((SITE_PORT + 7))"
  "$DENO" test --allow-all --lock=tests/deno.lock tests/integration/browser_test.ts || exit 1
  export SHOT_DIR="${SHOT_DIR:-/workspace/portal/test-screens}"
  "$DENO" test --allow-all --lock=tests/deno.lock tests/integration/persona_test.ts || exit 1
else
  echo "SKIP browser test: no Chrome found"
fi
