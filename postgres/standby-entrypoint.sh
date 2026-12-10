#!/bin/sh
set -eu

PGDATA="${PGDATA:-/var/lib/postgresql/data/pgdata}"

if [ "$(id -u)" -eq 0 ]; then
    mkdir -p "$PGDATA"
    chown postgres:postgres "$PGDATA"
    exec gosu postgres /bin/sh "$0" "$@"
fi

if [ ! -s "$PGDATA/PG_VERSION" ]; then
    if [ -n "$(find "$PGDATA" -mindepth 1 -maxdepth 1 -print -quit)" ]; then
        echo "Standby data directory is non-empty but has no PG_VERSION: $PGDATA" >&2
        exit 1
    fi

    : "${PRIMARY_HOST:?PRIMARY_HOST must be set}"
    : "${REPLICATION_PASSWORD:?REPLICATION_PASSWORD must be set}"
    : "${REPLICATION_SLOT:?REPLICATION_SLOT must be set}"
    PRIMARY_PORT="${PRIMARY_PORT:-5432}"

    until pg_isready -h "$PRIMARY_HOST" -p "$PRIMARY_PORT" -U streamfix_replicator -d postgres; do
        echo "Waiting for primary PostgreSQL at $PRIMARY_HOST:$PRIMARY_PORT..."
        sleep 3
    done

    PGPASSFILE=/tmp/streamfix-replication.pgpass
    printf '%s:%s:replication:streamfix_replicator:%s\n' \
        "$PRIMARY_HOST" "$PRIMARY_PORT" "$REPLICATION_PASSWORD" > "$PGPASSFILE"
    chmod 0600 "$PGPASSFILE"
    export PGPASSFILE

    pg_basebackup \
        --host="$PRIMARY_HOST" \
        --port="$PRIMARY_PORT" \
        --username=streamfix_replicator \
        --pgdata="$PGDATA" \
        --format=plain \
        --wal-method=stream \
        --write-recovery-conf \
        --slot="$REPLICATION_SLOT" \
        --progress \
        --no-password

    cp "$PGPASSFILE" "$PGDATA/.pgpass"
    chmod 0600 "$PGDATA/.pgpass"
    rm -f "$PGPASSFILE"

    cat >> "$PGDATA/postgresql.auto.conf" <<EOF
primary_conninfo = 'host=$PRIMARY_HOST port=$PRIMARY_PORT user=streamfix_replicator passfile=$PGDATA/.pgpass application_name=$REPLICATION_SLOT'
EOF
    unset REPLICATION_PASSWORD PGPASSFILE
fi

exec /usr/local/bin/docker-entrypoint.sh "$@"
