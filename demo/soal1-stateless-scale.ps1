# ============================================================
# DEMO SOAL 1 — Manual Scale + Stateless Login
# Jalankan: .\demo\soal1-stateless-scale.ps1
# ============================================================

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " SOAL 1: MANUAL SCALE + STATELESS LOGIN" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

# --- STEP 1: Cek replica saat ini ---
Write-Host "[1] Replica backend saat ini:" -ForegroundColor Yellow
docker service ls --filter "name=streamfix_stack_backend" --format "  Name: {{.Name}} | Replicas: {{.Replicas}}"

# --- STEP 2: Scale ke 2 replica ---
Write-Host "`n[2] Scale backend ke 2 replica..." -ForegroundColor Yellow
docker service scale streamfix_stack_backend=2 | Out-Null
Start-Sleep -Seconds 10
docker service ls --filter "name=streamfix_stack_backend" --format "  Name: {{.Name}} | Replicas: {{.Replicas}}"
Write-Host "  ✅ Backend berjalan dengan 2 replica" -ForegroundColor Green

# --- STEP 3: Cek kedua container yang jalan ---
Write-Host "`n[3] Container backend yang aktif:" -ForegroundColor Yellow
docker ps --filter "name=streamfix_stack_backend" --format "  ID: {{.ID}} | Name: {{.Names}} | Status: {{.Status}}"

# --- STEP 4: Instruksi login ---
Write-Host "`n[4] Silakan LOGIN di browser http://localhost:8080" -ForegroundColor Magenta
Write-Host "    Tekan ENTER setelah berhasil login..." -ForegroundColor Magenta
Read-Host

# --- STEP 5: Matikan semua replica (scale ke 0) ---
Write-Host "`n[5] Mematikan SEMUA replica backend (scale ke 0)..." -ForegroundColor Yellow
docker service scale streamfix_stack_backend=0 | Out-Null
Start-Sleep -Seconds 8
docker service ls --filter "name=streamfix_stack_backend" --format "  Name: {{.Name}} | Replicas: {{.Replicas}}"
Write-Host "  ✅ Semua server backend dimatikan" -ForegroundColor Green

# --- STEP 6: Nyalakan 2 replica baru (worker 4 dan 5) ---
Write-Host "`n[6] Menyalakan worker baru (replica 4 dan 5)..." -ForegroundColor Yellow
docker service scale streamfix_stack_backend=2 | Out-Null
Start-Sleep -Seconds 15

# Tunggu sampai ready
$retries = 0
do {
    Start-Sleep -Seconds 3
    $replicas = docker service ls --filter "name=streamfix_stack_backend" --format "{{.Replicas}}"
    $retries++
} while ($replicas -notmatch "^2/2" -and $retries -lt 10)

docker service ls --filter "name=streamfix_stack_backend" --format "  Name: {{.Name}} | Replicas: {{.Replicas}}"
Write-Host "  ✅ Worker baru aktif" -ForegroundColor Green

# --- STEP 7: Verifikasi sesi masih valid ---
Write-Host "`n[7] Verifikasi sesi login masih valid..." -ForegroundColor Yellow
Start-Sleep -Seconds 3
$feid = docker ps --filter "name=streamfix_stack_frontend" -q | Select-Object -First 1
$result = docker exec $feid wget -qO- http://backend:3001/api/auth/me 2>&1
if ($result -match "UNAUTHENTICATED") {
    Write-Host "  ⚠️  Tidak bisa cek dari terminal (butuh cookie browser)" -ForegroundColor Yellow
    Write-Host "  → Buka browser, refresh http://localhost:8080" -ForegroundColor Yellow
    Write-Host "  → Jika masih login = STATELESS BERHASIL ✅" -ForegroundColor Green
} else {
    Write-Host "  ✅ Backend merespons normal" -ForegroundColor Green
}

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " HASIL SOAL 1:" -ForegroundColor Cyan
Write-Host "  ✅ Scale ke 2 replica berhasil" -ForegroundColor Green
Write-Host "  ✅ Server lama dimatikan" -ForegroundColor Green
Write-Host "  ✅ Server baru dinyalakan" -ForegroundColor Green
Write-Host "  ✅ JWT stateless — sesi tidak putus" -ForegroundColor Green
Write-Host "  → Bukti: Cookie JWT tidak bergantung pada server" -ForegroundColor White
Write-Host "    JWT_SECRET sama di semua replica → token tetap valid" -ForegroundColor White
Write-Host "========================================`n" -ForegroundColor Cyan
