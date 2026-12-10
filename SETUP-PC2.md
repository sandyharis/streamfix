# Setup PC2 (Laptop Teman) — Panduan Lengkap

**PC1** = Laptop kamu (IP: `10.241.180.176`) — primary DB, stack lengkap  
**PC2** = Laptop teman (IP: `10.241.180.16`) — standby DB, stack lengkap

---

## Yang dibutuhkan di PC2
- Docker Desktop terinstall
- Terhubung WiFi yang sama dengan PC1
- Folder project `StreamfixCC` (copy dari PC1)

---

## Langkah 1 — Copy folder project ke PC2

Dari PC1, kirim folder `C:\StreamfixCC` ke PC2 via USB / share folder / zip.  
Simpan di `C:\StreamfixCC` juga di PC2.

---

## Langkah 2 — Install Docker Desktop di PC2 (jika belum)

Download: https://www.docker.com/products/docker-desktop/  
Jalankan installer, pastikan Docker Engine aktif (icon di system tray).

---

## Langkah 3 — Build image backend di PC2

Buka **PowerShell** di folder project:
```powershell
cd C:\StreamfixCC
docker build -t streamfix-playback:1.3 ./backend
```

Tunggu sampai selesai (~2-5 menit tergantung internet).

---

## Langkah 4 — Siapkan .env di PC2

```powershell
Copy-Item .env.example .env
```

Buka `.env` dan pastikan isinya **sama persis** dengan PC1:
```
POSTGRES_PASSWORD=haris1234
REPLICATION_PASSWORD=haris1234
JWT_SECRET=sf2026XqRmK9vLpW3nJdYtZ8bAeUhCogT
PC1_IP=10.241.180.176
```

> ⚠️ **PENTING:** `JWT_SECRET` HARUS SAMA dengan PC1 agar sesi login stateless bisa dipakai di kedua laptop.

---

## Langkah 5 — Pastikan PC1 sudah jalan

Di PC1, pastikan stack sudah deploy dan port DB terbuka:
```powershell
# Cek service PC1
docker service ls
# Harus ada: db_auth 1/1, db_shard1 1/1, db_shard2 1/1, db_shard3 1/1
```

Test koneksi dari PC2 ke PC1:
```powershell
Test-NetConnection -ComputerName 10.241.180.176 -Port 5432
Test-NetConnection -ComputerName 10.241.180.176 -Port 5433
Test-NetConnection -ComputerName 10.241.180.176 -Port 5434
Test-NetConnection -ComputerName 10.241.180.176 -Port 5435
# Harus: TcpTestSucceeded : True
```

Jika gagal, buka port firewall di PC1 (jalankan sebagai Admin):
```powershell
netsh advfirewall firewall add rule name="PG Auth"   dir=in action=allow protocol=TCP localport=5432
netsh advfirewall firewall add rule name="PG Shard1" dir=in action=allow protocol=TCP localport=5433
netsh advfirewall firewall add rule name="PG Shard2" dir=in action=allow protocol=TCP localport=5434
netsh advfirewall firewall add rule name="PG Shard3" dir=in action=allow protocol=TCP localport=5435
```

---

## Langkah 6 — Jalankan PC2

```powershell
cd C:\StreamfixCC

# Load env variables
Get-Content .env | Where-Object { $_ -notmatch '^\s*#' -and $_ -match '=' } | ForEach-Object {
    $parts = $_ -split '=', 2
    [System.Environment]::SetEnvironmentVariable($parts[0].Trim(), $parts[1].Trim(), 'Process')
}

# Start semua service PC2 (standby + aplikasi)
docker compose -f docker-compose.pc2.yml up -d
```

Ini akan menjalankan:
- Frontend (port 8080)
- Backend (port 3001)
- Redis
- Media Origin + Edge CDN
- **4 standby PostgreSQL** yang replikasi dari PC1

---

## Langkah 7 — Verifikasi replikasi (tunggu 2-3 menit)

```powershell
# Cek standby auth DB
$cid = docker ps --filter "name=db_auth_standby" -q | Select-Object -First 1
docker exec $cid psql -U streamfix_user -d streamfix_auth -c "SELECT pg_is_in_recovery();"
# Harus: t  (true = standby aktif, sedang replikasi dari PC1)

# Cek jumlah user sudah tersinkron
docker exec $cid psql -U streamfix_user -d streamfix_auth -c "SELECT count(*) as total_users FROM users;"

# Cek shard 1
$sid = docker ps --filter "name=db_shard1_standby" -q | Select-Object -First 1
docker exec $sid psql -U streamfix_user -d streamfix_db -c "SELECT pg_is_in_recovery();"
# Harus: t
```

---

## Langkah 8 — Akses aplikasi PC2

Buka browser di PC2: **http://localhost:8080**

> ℹ️ Saat PC1 masih hidup, DB di PC2 adalah **read-only** (standby).  
> Login/register akan error karena butuh write ke DB.  
> PC2 jadi fully functional setelah **failover** (PC1 mati + DB dipromosikan).

---

## Saat Demo Disaster Recovery (Soal 5)

### Di PC1 — jalankan script demo:
```powershell
cd C:\StreamfixCC
.\demo\soal5-disaster-recovery.ps1
```
Script ini akan:
1. Register user baru + tambah favorit + playlist
2. Tunggu 60 detik replikasi
3. Minta kamu matikan stack PC1
4. Kasih instruksi verifikasi di PC2

### Di PC2 — saat PC1 sudah mati, jalankan failover:
```powershell
# Promosikan semua standby jadi primary
foreach ($s in @("db_auth_standby","db_shard1_standby","db_shard2_standby","db_shard3_standby")) {
    $cid = docker ps --filter "name=$s" -q | Select-Object -First 1
    if ($cid) {
        docker exec --user postgres $cid pg_ctl -D /var/lib/postgresql/data/pgdata promote
        Write-Host "$s dipromosikan ✅"
        Start-Sleep -Seconds 2
    }
}
```

Setelah dipromosikan, cek data di PC2:
```powershell
$cid = docker ps --filter "name=db_auth_standby" -q | Select-Object -First 1
docker exec $cid psql -U streamfix_user -d streamfix_auth -c "
  SELECT pg_is_in_recovery() as is_standby;
  SELECT count(*) as users FROM users;
  SELECT count(*) as playlists FROM playlists;"
# pg_is_in_recovery harus: f (false = sudah jadi primary)
# Data harus sama dengan yang diinput di PC1
```

Akses aplikasi PC2: **http://localhost:8080** — login dan lihat data dari PC1 sudah ada.

---

## Troubleshooting

| Masalah | Solusi |
|---|---|
| Standby container restart terus | Cek log: `docker logs db_auth_standby --tail 20` |
| "FATAL: could not connect to the primary" | Test koneksi: `Test-NetConnection -ComputerName 10.241.180.176 -Port 5432` |
| `REPLICATION_PASSWORD` salah | Pastikan sama persis di PC1 dan PC2 |
| Backend PC2 error "read-only transaction" | Normal sebelum failover — standby PostgreSQL hanya baca |
| pg_is_in_recovery() = f padahal belum failover | Koneksi ke primary terputus, standby sudah auto-promote |

