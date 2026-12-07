# Week 3 — Resource Limit & Isolation

Demo membuktikan Docker membatasi CPU container pada 0,5 CPU (50%) dan 256 MiB RAM sesuai `deploy.resources.limits` di `docker-compose.yml`. Host tidak ikut hang meski container menerima 1.000 VU.

## Langkah demo

### 1 · Pastikan stack berjalan dengan resource limit

```sh
docker stack deploy -c docker-compose.yml streamfix_stack
docker service inspect streamfix_stack_frontend --pretty | grep -A5 Resources
```

Output harus menunjukkan:
```
Limits:
 CPU:    0.5
 Memory: 256MiB
```

### 2 · Pantau resource di terminal terpisah

```sh
watch -n 2 'docker stats --no-stream'
```

### 3 · Jalankan load test

```sh
k6 run week3/k6.js
```

### 4 · Yang harus diamati

| Kolom docker stats | Yang diharapkan |
|---|---|
| CPU % frontend | Mentok ≤ 50% per replika (bukan 100%) |
| MEM USAGE frontend | Tidak melebihi 256MiB |
| CPU % host (htop) | Tidak 100% — host tetap responsif |

### Verifikasi limit

```sh
# Cek semua service limits
docker service inspect streamfix_stack_frontend \
  --format '{{json .Spec.TaskTemplate.Resources}}' | python3 -m json.tool

docker service inspect streamfix_stack_backend \
  --format '{{json .Spec.TaskTemplate.Resources}}' | python3 -m json.tool
```

## Indikator keberhasilan

- CPU tiap container frontend tidak melampaui 50%.
- RAM tidak melampaui 256 MiB.
- `ssh` ke Node1 tetap responsif selama load test berjalan.
