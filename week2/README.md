# Week 2 — Auto-Scaling (Dynamic Scaling under Load)

Demo menunjukkan autoscaler CPU Frontend bereaksi saat beban naik dari 1 VU hingga 1.000 VU.

## Prasyarat

Stack utama sudah berjalan (`docker stack deploy -c docker-compose.yml streamfix_stack`).

## Langkah demo

### 1 · Reset ke 1 replika

```sh
docker service scale streamfix_stack_frontend=1
docker service ls
```

### 2 · Jalankan autoscaler di terminal terpisah (Node1)

```sh
chmod +x autoscale.sh && ./autoscale.sh
```

Autoscaler akan mencetak log CPU setiap 10 detik.
Threshold: **CPU ≥ 70% × 2 cek berturut** → scale +1 · **CPU < 30% × 5 cek** → scale −1
Cooldown: 60 detik setelah setiap aksi scale. Min 1 replika · Max 10 replika.

### 3 · Pantau replika dan CPU

```sh
watch -n 3 'docker service ls | grep frontend; docker stats --no-stream'
```

### 4 · Jalankan load test

```sh
k6 run week2/k6.js
```

Beban naik bertahap hingga 1.000 VU. Amati autoscaler mencetak `SCALE OUT` dan `docker service ls` menunjukkan jumlah replika naik.

### 5 · Setelah demo

```sh
# Hentikan autoscaler dengan Ctrl+C
# Reset ke 3 replika (default)
docker service scale streamfix_stack_frontend=3
```

## Indikator keberhasilan

- Autoscaler mencetak `>>> SCALE OUT` saat CPU ≥ 70%.
- `docker service ls` menunjukkan replika frontend bertambah (hingga maks 10).
- Grafik `http_req_duration` di k6 turun setelah scale-out.
- `docker stats` menunjukkan CPU terdistribusi ke lebih banyak container.
