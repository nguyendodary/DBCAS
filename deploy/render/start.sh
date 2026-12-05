#!/bin/sh
# Render free web service entrypoint: local stateless SQL sandbox, schema
# migrations against the external application database, then one API worker.
# Forwarded-for headers are deliberately not trusted: a client could spoof
# them to dodge per-IP login and password-reset throttling.
set -eu

PGBIN=/usr/lib/postgresql/17/bin
SANDBOX_DIR="${SANDBOX_DATA_DIR:-/tmp/dbcas-sandbox}"
SANDBOX_PORT="${SANDBOX_LOCAL_PORT:-5433}"

random_secret() {
    python -c 'import secrets; print(secrets.token_urlsafe(32))'
}

# Fresh cluster on every boot: nothing in it outlives a single execution.
rm -rf "$SANDBOX_DIR"
mkdir -p "$SANDBOX_DIR/run"
chmod 0700 "$SANDBOX_DIR"
SANDBOX_ADMIN_PASSWORD="$(random_secret)"
SANDBOX_LEARNER_PASSWORD="$(random_secret)"
password_file="$(mktemp)"
printf '%s' "$SANDBOX_ADMIN_PASSWORD" > "$password_file"
"$PGBIN/initdb" -D "$SANDBOX_DIR/data" -U postgres --pwfile="$password_file" \
    --auth=scram-sha-256 --encoding=UTF8 --locale=C.UTF-8 >/dev/null
rm -f "$password_file"

# Small footprint for a 512 MB instance; durability is irrelevant here.
"$PGBIN/pg_ctl" -D "$SANDBOX_DIR/data" -l "$SANDBOX_DIR/postgres.log" -w -t 60 start -o "\
 -c listen_addresses=127.0.0.1 -c port=$SANDBOX_PORT \
 -c unix_socket_directories=$SANDBOX_DIR/run \
 -c shared_buffers=16MB -c max_connections=25 -c work_mem=2MB \
 -c maintenance_work_mem=16MB -c fsync=off -c synchronous_commit=off \
 -c full_page_writes=off -c max_wal_size=64MB" >/dev/null

# Same read-only learner role as the release sandbox container.
PGHOST="$SANDBOX_DIR/run" PGPORT="$SANDBOX_PORT" PGPASSWORD="$SANDBOX_ADMIN_PASSWORD" \
    POSTGRES_USER=postgres POSTGRES_DB=postgres \
    SANDBOX_LEARNER_PASSWORD="$SANDBOX_LEARNER_PASSWORD" \
    SANDBOX_STATEMENT_TIMEOUT_MS="${SANDBOX_STATEMENT_TIMEOUT_MS:-3000}" \
    /srv/DBCAS/sandbox/00-learner-role.sh >/dev/null

export SANDBOX_ADMIN_URL="postgresql://postgres:${SANDBOX_ADMIN_PASSWORD}@127.0.0.1:${SANDBOX_PORT}/postgres"
export SANDBOX_URL="postgresql://learner_ro:${SANDBOX_LEARNER_PASSWORD}@127.0.0.1:${SANDBOX_PORT}/postgres"
export SANDBOX_MODE=shared
unset SANDBOX_ADMIN_PASSWORD SANDBOX_LEARNER_PASSWORD

# Operator one-offs (for example the demo snapshot build) reuse this sandbox.
if [ "$#" -gt 0 ]; then
    exec "$@"
fi

python -m app.migrate

exec python -m uvicorn app.main:app --host 0.0.0.0 --port "${PORT:-10000}" \
    --workers "${WEB_CONCURRENCY:-1}" --no-access-log --no-proxy-headers
