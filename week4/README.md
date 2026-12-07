# Week 4 — Partial Failure Simulation (Microservices Graceful Degradation)

Demo membuktikan saat backend Express mati sepenuhnya, halaman depan Frontend/Nginx tetap melayani pengunjung. Pesan error yang ditampilkan sopan (graceful degradation), bukan crash 500.

## Skenario arsitektur

```
[k6 500 VU] → Frontend Nginx (3 replika, tetap hidup)
                 ↓ /api/* → backend:3001  ← DIMATIKAN sengaja
                 ↓ hasilnya: Nginx intercept error → JSON warning
                 ↓ /         → streamfix.html   ← TETAP JALAN
```

## Langkah demo

### 1 · Pastikan stack berjalan normal

```sh
docker service ls
# frontend 3/3 · backend 2/2
```

### 2 · Terminal A — jalankan load test

```sh
k6 run week4/k6.js
```

### 3 · Terminal B — pantau service

```sh
watch -n 2 'docker service ls; docker service ps streamfix_stack_backend'
```

### 4 · Matikan backend saat VU sudah 500 (sekitar menit ke-1)

```sh
docker service scale streamfix_stack_backend=0
```

### 5 · Amati hasilnya

- k6: `homepage HTTP 200` tetap hijau → frontend tidak mati.
- k6: `api/health` mulai menunjukkan 502/503 → backend tidak tersedia.
- Browser: buka `http://192.168.56.102:8080` → katalog lagu tetap tampil.
- Browser: tekan Putar → muncul pesan "Layanan sedang gangguan. Coba lagi dalam beberapa saat."

### 6 · Kembalikan backend

```sh
docker service scale streamfix_stack_backend=2
docker service ps streamfix_stack_backend
```

## Indikator keberhasilan

| Kondisi | Yang diharapkan |
|---|---|
| Frontend Nginx | Tetap melayani `/` dengan HTTP 200 |
| `/api/*` saat backend mati | HTTP 503 + JSON warning (bukan 500 error mentah) |
| Browser | Halaman katalog tetap tampil |
| k6 `http_req_failed{path:homepage}` | < 1% |
