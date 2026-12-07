#!/bin/sh
set -eu

psql \
    --username "$POSTGRES_USER" \
    --dbname "$POSTGRES_DB" \
    --set=ON_ERROR_STOP=1 \
    --set=replication_password="$REPLICATION_PASSWORD" <<'SQL'
SELECT format(
    'CREATE ROLE streamfix_replicator WITH REPLICATION LOGIN PASSWORD %L',
    :'replication_password'
) \gexec
SELECT pg_create_physical_replication_slot('streamfix_standby')
WHERE NOT EXISTS (
    SELECT 1
    FROM pg_replication_slots
    WHERE slot_name = 'streamfix_standby'
);
SQL
