# StreamFix — Arsitektur dua node dengan PostgreSQL standby

Stack ini menempatkan aplikasi dan empat database primary di Node1. Node2 menjalankan empat PostgreSQL physical standby yang menerima asynchronous streaming replication. Semua uji beban utama diarahkan ke alamat Node1.

> Failover database bersifat manual. Dengan hanya dua node, Swarm manager yang berada di Node1 kehilangan quorum saat Node1 mati; container yang sudah berjalan di Node2 tetap bisa dipromosikan lewat Docker lokal, tetapi Swarm tidak dapat mengatur ulang stack. Replikasi asynchronous juga dapat kehilangan transaksi yang belum sempat diterima standby.

## Node dan layanan

| Node | Peran | Layanan |
|---|---|---|
| Node1 (`node1`, contoh `192.168.56.102`) | Primary / manager | Swarm ingress, Nginx frontend, Express API, Redis, media Origin dan Edge, PostgreSQL Shard 1/2/3 primary, Auth DB primary |
| Node2 (`node2`, contoh `192.168.56.105`) | Worker / standby | PostgreSQL Shard 1/2/3 standby dan Auth DB standby; aplikasi failover serta Nginx LB opsional |

Sesuaikan IP dan constraint `node.hostname` di [docker-compose.yml](/home/haris/docker-compose.yml) bila hostname Swarm berbeda.

| Port | Penggunaan |
|---|---|
| `8080` | Frontend melalui Swarm ingress; arahkan klien dan load test ke IP Node1 |
| `3001` | Backend API, host Node1; trafik web normal diteruskan lewat frontend |
| `6379` | Redis, internal overlay |
| `8082` / `8083` | Media Origin / Edge CDN, host Node1 |
| `8084` | Nginx LB opsional di Node2 saat failover |
| `8085` | Frontend failover langsung di Node2 |
| `5432` | PostgreSQL primary/standby, hanya di overlay internal; tidak dipublikasikan ke host |

## Pemisahan dan routing data

- `streamfix_auth`: akun, hash kata sandi, favorit, dan playlist.
- `streamfix_db` pada tiga instance shard: katalog lagu.
- Router menghitung `SHA-256(video_id)`, membaca 32 bit pertama sebagai unsigned integer, lalu mengambil modulo 3. Hasil `0`, `1`, `2` memilih Shard 1, 2, 3.
- Katalog membaca ketiga shard lalu menggabungkan hasil. Referensi lagu di favorit/playlist diverifikasi backend karena PostgreSQL tidak dapat membuat foreign key lintas database.
- Contoh seed: ID `1,3` masuk Shard 1; ID `5` masuk Shard 2; ID `2,4,6` masuk Shard 3.

```text
Browser / k6 / JMeter → Node1:8080 → Nginx → Express :3001
                                              ├── Auth DB primary
                                              ├── SHA-256 router → Shard 1/2/3 primary
                                              └── Redis cache (opsional)

Node1 PostgreSQL primaries ══ streaming replication ══> Node2 standbys
```

## Deploy awal

1. Inisialisasi Swarm pada Node1, lalu gabungkan Node2 sebagai worker. Atur hostname OS menjadi `node1` dan `node2` sebelum join agar cocok dengan placement constraint.

   ```sh
   # Node1
   docker swarm init --advertise-addr NODE1_IP

   # Ambil token worker di Node1, lalu jalankan hasilnya di Node2
   docker swarm join-token worker
   docker swarm join --token TOKEN NODE1_IP:2377
   ```

2. Pastikan `docker node ls` menampilkan Node1 `Leader` dan Node2 `Ready`. Salin [.env.example](/home/haris/.env.example) menjadi `.env`, lalu isi `POSTGRES_PASSWORD`, `REPLICATION_PASSWORD` (alfanumerik), dan `JWT_SECRET` acak minimal 32 karakter. Jangan commit `.env`.
3. Di terminal deployment Node1, ekspor variabel untuk `docker stack deploy`:

   ```sh
   set -a
   . ./.env
   set +a
   docker build -t streamfix-playback:1.3 ./backend
   ```

4. Pastikan folder media [week6/files](/home/haris/week6/files) tersedia di Node1. Image backend harus tersedia di Node1; sebelum uji failover, bangun image dengan tag yang sama di Node2 dan salin file proyek serta `.env` ke sana.
5. Deploy stack dari Node1:

   ```sh
   docker stack deploy -c docker-compose.yml streamfix_stack
   docker service ls
   ```

   Tunggu seluruh service `1/1`, khususnya `db_*` dan `db_*_standby`. Standby pertama kali memakai `pg_basebackup`; proses dapat memerlukan waktu sesuai ukuran database.

Konfigurasi PostgreSQL dan bootstrap replikasi berada di [postgres/](/home/haris/postgres). Semua volume database baru memakai nama `streamfix_3node_*`; volume lama tidak disentuh dan data lama **tidak dimigrasikan**. Tuning menggunakan `shared_buffers=32MB`, `work_mem=1MB`, dan batas memori per container 256 MB (primary) / 128 MB (standby). Replication slot menahan WAL hingga batas `max_slot_wal_keep_size=512MB`; bila standby tertinggal melewati batas ini, standby perlu dibuat ulang dari primary. Nginx LB Node2 dibatasi 32 MB dan hanya dijalankan saat dibutuhkan.

## Uji beban dan failover end-to-end

Lakukan uji ini pada cluster disposable/yang memang diizinkan. k6/JMeter boleh dijalankan dari mesin penguji, tetapi target harus Node1. Script Week 5 menggunakan `/api/stream/data`, membaca ID yang tersebar di ketiga shard, dan tidak menulis data dengan sendirinya.

### 1. Catat baseline pada primary Node1

Gunakan helper berikut pada Node1 untuk mencatat jumlah baris di setiap primary:

```sh
count_db() {
  service="$1"; database="$2"; table="$3"
  cid=$(docker ps -q --filter "label=com.docker.swarm.service.name=streamfix_stack_${service}" | head -n1)
  test -n "$cid" || return 1
  printf '%s.%s: ' "$service" "$table"
  docker exec "$cid" psql -U streamfix_user -d "$database" -Atc "SELECT count(*) FROM $table;"
}
for service in db_shard1 db_shard2 db_shard3; do
  count_db "$service" streamfix_db songs
done
count_db db_auth streamfix_auth users
count_db db_auth streamfix_auth favorites
count_db db_auth streamfix_auth playlists
```

Untuk membuktikan ada write yang direplikasi di setiap shard, masukkan satu probe pada primary sesuai hasil router:

```sh
docker exec "$(docker ps -q --filter label=com.docker.swarm.service.name=streamfix_stack_db_shard1 | head -n1)" \
  psql -U streamfix_user -d streamfix_db -c \
  "INSERT INTO songs(id,title,genre,release_year,rating,poster_path,video_url) VALUES (900001,'Replication Probe 1','Test',2026,8.0,'/images/33x.png','/videos/aku-ada-untukmu.mp4') ON CONFLICT (id) DO NOTHING;"
docker exec "$(docker ps -q --filter label=com.docker.swarm.service.name=streamfix_stack_db_shard2 | head -n1)" \
  psql -U streamfix_user -d streamfix_db -c \
  "INSERT INTO songs(id,title,genre,release_year,rating,poster_path,video_url) VALUES (900006,'Replication Probe 2','Test',2026,8.0,'/images/33x.png','/videos/aku-ada-untukmu.mp4') ON CONFLICT (id) DO NOTHING;"
docker exec "$(docker ps -q --filter label=com.docker.swarm.service.name=streamfix_stack_db_shard3 | head -n1)" \
  psql -U streamfix_user -d streamfix_db -c \
  "INSERT INTO songs(id,title,genre,release_year,rating,poster_path,video_url) VALUES (900004,'Replication Probe 3','Test',2026,8.0,'/images/33x.png','/videos/aku-ada-untukmu.mp4') ON CONFLICT (id) DO NOTHING;"
```

Buat satu akun uji (opsional) agar Auth DB juga menerima write:

```sh
TEST_EMAIL="replication-$(date +%s)@example.test"
curl --fail -sS -c /tmp/streamfix-replication.cookies \
  -H 'Content-Type: application/json' \
  -d "{\"name\":\"Replication Probe\",\"email\":\"$TEST_EMAIL\",\"password\":\"test-password-123\"}" \
  http://192.168.56.102:8080/api/auth/register
```

Jalankan beban ke Node1. Untuk k6, dari root proyek:

```sh
k6 run -e BASE_URL=http://192.168.56.102:8080 -e STAGE=nocache week5/k6.js
```

Untuk JMeter/API gunakan `http://192.168.56.102:8080` sebagai target. Uji media gunakan Node1 port `8082` (Origin) atau `8083` (Edge), misalnya `BASE_URL=http://192.168.56.102:8083 k6 run week6/k6.js`. Jangan jalankan generator beban berat pada Node2; RAM-nya diprioritaskan untuk standby.

### 2. Pastikan standby menerima semua WAL dan bandingkan jumlah baris

Pada setiap primary, pastikan ada standby dengan `state = 'streaming'`, lalu tunggu `sent_lsn = replay_lsn` sebelum mematikan Node1:

```sh
CID=$(docker ps -q --filter label=com.docker.swarm.service.name=streamfix_stack_db_shard1 | head -n1)
docker exec "$CID" psql -U streamfix_user -d streamfix_db -c \
  "SELECT state, sent_lsn, replay_lsn, sent_lsn = replay_lsn AS caught_up FROM pg_stat_replication;"
```

Ulangi untuk `db_shard2`, `db_shard3`, dan `db_auth` (database Auth: `streamfix_auth`). Kemudian jalankan query hitung baris yang sama pada container standby Node2, memakai label service `streamfix_stack_db_shard1_standby`, `...db_shard2_standby`, `...db_shard3_standby`, `...db_auth_standby`. Untuk Auth DB, hitung `users`, `favorites`, dan `playlists`. Jumlah per tabel harus cocok dengan primary.

Jalankan helper yang sama di Node2 dengan filter label standby untuk membandingkan semua empat database sebelum mematikan Node1:

```sh
count_standby() {
  service="$1"; database="$2"; table="$3"
  cid=$(docker ps -q --filter "label=com.docker.swarm.service.name=streamfix_stack_${service}_standby" | head -n1)
  test -n "$cid" || return 1
  printf '%s.%s: ' "$service" "$table"
  docker exec "$cid" psql -U streamfix_user -d "$database" -Atc "SELECT count(*) FROM $table;"
}
for service in db_shard1 db_shard2 db_shard3; do
  count_standby "$service" streamfix_db songs
done
count_standby db_auth streamfix_auth users
count_standby db_auth streamfix_auth favorites
count_standby db_auth streamfix_auth playlists
```

### 3. Matikan Node1, promosikan semua standby di Node2

Setelah hasil replikasi cocok, matikan Node1 secara fisik/VM (misalnya `sudo poweroff` di Node1). Di terminal Node2, promosikan masing-masing PostgreSQL standby:

```sh
for service in db_shard1_standby db_shard2_standby db_shard3_standby db_auth_standby; do
  CID=$(docker ps -q --filter "label=com.docker.swarm.service.name=streamfix_stack_${service}" | head -n1)
  test -n "$CID" || { echo "Container standby $service tidak ditemukan"; exit 1; }
  docker exec --user postgres "$CID" pg_ctl \
    -D /var/lib/postgresql/data/pgdata promote
done
```

Pastikan setiap standby sudah menjadi primary:

```sh
for service in db_shard1_standby db_shard2_standby db_shard3_standby; do
  CID=$(docker ps -q --filter "label=com.docker.swarm.service.name=streamfix_stack_${service}" | head -n1)
  docker exec "$CID" psql -U streamfix_user -d streamfix_db -c 'SELECT pg_is_in_recovery();'
done
CID=$(docker ps -q --filter label=com.docker.swarm.service.name=streamfix_stack_db_auth_standby | head -n1)
docker exec "$CID" psql -U streamfix_user -d streamfix_auth -c 'SELECT pg_is_in_recovery();'
```

Setiap hasil harus `f`. Jalankan lagi helper `count_standby` dari langkah sebelumnya untuk memeriksa `songs` di tiga shard serta `users`, `favorites`, dan `playlists` di Auth DB. Bandingkan dengan catatan Node1; probe `900001`, `900006`, `900004` dan akun uji harus ada.

### 4. (Opsional) Jalankan aplikasi dan LB di Node2

Sesudah semua database berhasil dipromosikan, di Node2:

```sh
docker compose --env-file .env -f docker-compose.node2-failover.yml up -d backend frontend
curl --fail http://127.0.0.1:8085/api/health
```

Aktifkan Nginx LB ringan di Node2 pada port `8084` bila ingin mengujinya:

```sh
docker compose --env-file .env -f docker-compose.node2-failover.yml \
  --profile node2-lb up -d
curl --fail http://127.0.0.1:8084/api/health
```

Jangan hidupkan kembali primary Node1 dan sambungkan ke jaringan setelah promosi sebelum direseed sebagai standby baru; menjalankan kedua sisi sebagai primary dapat menyebabkan split-brain. Replikasi async tidak menjamin write terakhir ada di Node2 jika Node1 mati sebelum standby replay WAL tersebut.

## Komponen terkait

- Stack utama: [docker-compose.yml](/home/haris/docker-compose.yml)
- App failover Node2: [docker-compose.node2-failover.yml](/home/haris/docker-compose.node2-failover.yml)
- Express API, shard router, schema Auth dan katalog: [backend/](/home/haris/backend)
- PostgreSQL streaming replication: [postgres/](/home/haris/postgres)
- Nginx frontend dan Node2 LB: [frontend/](/home/haris/frontend)
- Origin/Edge dan load-test media: [week6/](/home/haris/week6)
- Cache dan shard-router test standalone: [week5/](/home/haris/week5)
