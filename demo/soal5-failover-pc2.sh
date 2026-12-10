#!/bin/bash
# ============================================================
# FAILOVER SCRIPT â€” Jalankan di PC2 saat PC1 mati
# ./demo/soal5-failover-pc2.sh
# ============================================================

echo ""
echo "========================================"
echo " FAILOVER: Promosikan Standby ke Primary"
echo "========================================"
echo ""

# Promosikan semua standby
for service in db_auth_standby db_shard1_standby db_shard2_standby db_shard3_standby; do
    CID=$(docker ps -q --filter "name=streamfix_stack_${service}" | head -n1)
    # Coba compose juga
    if [ -z "$CID" ]; then
        CID=$(docker ps -q --filter "name=${service}" | head -n1)
    fi

    if [ -z "$CID" ]; then
        echo "  âš ï¸  Container $service tidak ditemukan, skip"
        continue
    fi

    echo "  Mempromosikan $service..."
    docker exec --user postgres "$CID" pg_ctl -D /var/lib/postgresql/data/pgdata promote
    sleep 2

    # Verifikasi
    DB=$(echo $service | grep -q "auth" && echo "streamfix_auth" || echo "streamfix_db")
    RESULT=$(docker exec "$CID" psql -U streamfix_user -d $DB -Atc "SELECT pg_is_in_recovery();" 2>/dev/null)
    if [ "$RESULT" = "f" ]; then
        echo "  âœ… $service â†’ PRIMARY (pg_is_in_recovery = false)"
    else
        echo "  âš ï¸  $service masih standby atau belum siap"
    fi
done

echo ""
echo "========================================"
echo " Verifikasi data setelah failover:"
echo "========================================"

# Cek data
for service in db_auth_standby db_shard1_standby db_shard2_standby db_shard3_standby; do
    CID=$(docker ps -q --filter "name=${service}" | head -n1)
    if [ -z "$CID" ]; then continue; fi

    if echo "$service" | grep -q "auth"; then
        echo ""
        echo "  AUTH DB:"
        docker exec "$CID" psql -U streamfix_user -d streamfix_auth -c \
            "SELECT count(*) as users FROM users; SELECT count(*) as playlists FROM playlists; SELECT count(*) as favorites FROM favorites;"
    else
        SHARD=$(echo $service | grep -o 'shard[0-9]')
        COUNT=$(docker exec "$CID" psql -U streamfix_user -d streamfix_db -Atc "SELECT count(*) FROM songs;" 2>/dev/null)
        echo "  Shard $SHARD: $COUNT lagu"
    fi
done

echo ""
echo "âœ… Failover selesai! Aplikasi PC2 sudah berjalan dengan data dari PC1."
echo "   Akses di: http://localhost:8080"
echo ""
