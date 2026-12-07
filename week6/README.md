# Week 6 — Simulasi CDN lokal untuk video

Demo memakai Origin Nginx pada port `8082` dan satu Edge Proxy Cache Nginx pada port `8083`. Semua VU melewati satu Edge sehingga berbagi cache yang sama. Layanan StreamFix utama tidak diubah.

Asset demo adalah `files/aku-ada-untukmu.mp4` dengan ukuran 35.848.342 byte. Default k6 menjalankan 1.000 VU dan 1.000 unduhan per tahap, sekitar 35,85 GB data per tahap; batas waktu dinaikkan menjadi 30 menit. Pastikan kapasitas host dan jaringan mencukupi.

## Mulai bersih dan siapkan laporan

```sh
cd /home/haris/week6
set -o pipefail
docker compose down -v
docker compose up -d
docker compose ps
docker compose exec edge nginx -t
: > laporan-cdn-video.txt
date -Is | tee -a laporan-cdn-video.txt
```

`down -v` hanya menghapus volume cache milik demo ini, bukan file video. URL contoh menggunakan IP Node 1 `192.168.56.102`; ganti dengan IP yang dapat dijangkau load tester jika berbeda.

## Cek Origin dan bukti cache MISS/HIT

Pastikan ukuran Origin adalah 35.848.342 byte:

```sh
curl --fail -sS -o /dev/null \
  -w 'Origin: HTTP %{http_code}, bytes=%{size_download}, waktu=%{time_total}s\n' \
  http://192.168.56.102:8082/aku-ada-untukmu.mp4 |
  tee -a laporan-cdn-video.txt
```

Request pertama ke Edge biasanya `MISS`; request kedua harus `HIT`:

```sh
curl --fail -sS -D - -o /dev/null \
  http://192.168.56.102:8083/aku-ada-untukmu.mp4 |
  grep -iE '^(HTTP/|Content-Length:|X-Cache-Status:)' |
  tee -a laporan-cdn-video.txt

curl --fail -sS -D - -o /dev/null \
  http://192.168.56.102:8083/aku-ada-untukmu.mp4 |
  grep -iE '^(HTTP/|Content-Length:|X-Cache-Status:)' |
  tee -a laporan-cdn-video.txt
```

Jika k6 berjalan di Node 1, URL `127.0.0.1` juga bisa digunakan. Smoke test opsional:

```sh
BASE_URL=http://127.0.0.1:8082 VUS=1 ITERATIONS=1 k6 run k6.js
BASE_URL=http://127.0.0.1:8083 VUS=1 ITERATIONS=1 k6 run k6.js
```

## Tahap 1 — 1.000 VU langsung ke Origin

Catat statistik sebelum dan sesudah. Jalankan k6 dari folder `/home/haris/week6`:

```sh
cd /home/haris/week6
set -o pipefail
printf '\n=== Tahap 1: sebelum Origin ===\n' | tee -a laporan-cdn-video.txt
docker stats --no-stream week6-origin-1 week6-edge-1 |
  tee -a laporan-cdn-video.txt

BASE_URL=http://192.168.56.102:8082 k6 run k6.js |
  tee -a laporan-cdn-video.txt

printf '\n=== Tahap 1: sesudah Origin ===\n' | tee -a laporan-cdn-video.txt
docker stats --no-stream week6-origin-1 week6-edge-1 |
  tee -a laporan-cdn-video.txt
```

Pastikan ringkasan k6 menunjukkan 1.000 iterasi dan pemeriksaan HTTP 200 berhasil.

## Tahap 2 — 1.000 VU melalui Edge

Restart Origin dan pastikan siap. Request readiness ini mengirim satu file ke Origin; ambil baseline statistik setelahnya:

```sh
docker compose restart origin
curl --fail -sS -o /dev/null \
  -w 'Origin siap: HTTP %{http_code}, bytes=%{size_download}\n' \
  http://192.168.56.102:8082/aku-ada-untukmu.mp4 |
  tee -a laporan-cdn-video.txt
```

Pastikan cache masih `HIT`, lalu ambil baseline:

```sh
curl --fail -sS -D - -o /dev/null \
  http://192.168.56.102:8083/aku-ada-untukmu.mp4 |
  grep -iE '^(HTTP/|Content-Length:|X-Cache-Status:)' |
  tee -a laporan-cdn-video.txt

printf '\n=== Tahap 2: sebelum Edge ===\n' | tee -a laporan-cdn-video.txt
docker stats --no-stream week6-origin-1 week6-edge-1 |
  tee -a laporan-cdn-video.txt
```

Di terminal lain, pantau log cache:

```sh
cd /home/haris/week6
docker compose logs -f edge
```

Jalankan k6 ke Edge, lalu catat statistik akhir dan log HIT:

```sh
cd /home/haris/week6
set -o pipefail
BASE_URL=http://192.168.56.102:8083 k6 run k6.js |
  tee -a laporan-cdn-video.txt

printf '\n=== Tahap 2: sesudah Edge ===\n' | tee -a laporan-cdn-video.txt
docker stats --no-stream week6-origin-1 week6-edge-1 |
  tee -a laporan-cdn-video.txt
docker compose logs --since 30m edge |
  grep 'cache=HIT' |
  tee -a laporan-cdn-video.txt
```

Bandingkan kenaikan `NET I/O` sebelum/sesudah tiap tahap. Pada tahap Edge, log harus menunjukkan `cache=HIT`; Origin hanya menerima trafik kecil dibanding total unduhan yang dikirim Edge. Statistik dan ringkasan tes tersimpan di `/home/haris/week6/laporan-cdn-video.txt`.

## Setelah demo

```sh
cd /home/haris/week6
docker compose down
```
