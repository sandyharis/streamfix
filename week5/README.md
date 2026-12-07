# Week 5 — Caching Redis + Shard Router

Demo menunjukkan dua hal sekaligus:
1. **Redis Cache** — `source: cache` vs `source: database` pada `/api/stream/data`
2. **Shard Router** — prefix 32-bit SHA-256 dari `video_id` modulo 3 memilih shard katalog.

## Arsitektur data tier

```
Backend
  ├── Auth DB (db_auth) · users, favorites, playlists
  └── Shard Router (SHA-256(video_id) mod 3)
        ├── shard1 · ids 1, 3
        ├── shard2 · id 5
        └── shard3 · ids 2, 4, 6

Redis (Node1 :6379)
  key: video:{id}  · TTL: 60 detik
  HIT  → langsung balik ke Backend (tidak menyentuh PostgreSQL)
  MISS → query ke shard yang sesuai → cache fill (SET)
```

API `/api/catalog` mengambil data dari ketiga shard lalu menggabungkan dan mengurutkan hasilnya. Compose Week 5 memakai volume baru `*_v3`, terpisah dari demo dua-shard lama.

## Langkah demo

### Prasyarat — pastikan Redis aktif

```sh
docker compose -f week5/docker-compose.yml up -d
docker compose -f week5/docker-compose.yml ps
```

### Tahap 1 — Bypass cache (flush Redis dulu)

```sh
# Flush Redis agar semua request jadi MISS
docker compose -f week5/docker-compose.yml exec redis redis-cli FLUSHALL

# Pantau CPU database di terminal lain
watch -n 2 'docker stats --no-stream | grep -E "db_shard|redis"'

# Jalankan load test tanpa cache
k6 run -e STAGE=nocache week5/k6.js
```

Amati CPU `db_shard1`, `db_shard2`, dan `db_shard3` naik.

### Tahap 2 — Dengan cache (Redis warm-up)

```sh
# Warm-up Redis: akses tiap video_id sekali
for i in 1 2 3 4 5 6; do
  curl -s http://192.168.56.102:8080/api/stream/data?id=$i | python3 -m json.tool | grep source
done
# Harus tampil "source": "database" (MISS pertama, lalu terisi)

# Jalankan load test dengan cache
k6 run -e STAGE=cache week5/k6.js
```

Amati CPU ketiga shard mendekati 0% — Redis menanggung semua request.

### Verifikasi Redis HIT/MISS

```sh
docker compose -f week5/docker-compose.yml exec redis \
  redis-cli INFO stats | grep -E "keyspace_hits|keyspace_misses"
```

### Verifikasi Shard Router

```sh
# Pantau layanan backend dan database
docker compose -f week5/docker-compose.yml stats --no-stream
```

## Indikator keberhasilan

| Metrik | Tahap 1 (no cache) | Tahap 2 (cache) |
|---|---|---|
| `source` di respons | `database` | `cache` |
| CPU shard1–3 | Naik saat cache MISS | ~0% setelah cache warm |
| CPU redis | Rendah | Meningkat (menanggung load) |
| `http_req_duration p(95)` | Lebih lambat | Jauh lebih cepat |
| Redis keyspace_hits | 0 | Sangat tinggi |
