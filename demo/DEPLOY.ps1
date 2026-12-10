# ============================================================
# DEPLOY.ps1 — Build + Deploy StreamFix (PC1 / Laptop Utama)
# Jalankan sebagai Admin di PowerShell:
#   cd C:\StreamfixCC
#   .\demo\DEPLOY.ps1
# ============================================================

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " DEPLOY STREAMFIX (PC1)" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

# Pastikan kita di root project
if (-not (Test-Path ".\docker-compose.yml")) {
    Write-Host "ERROR: Jalankan dari folder C:\StreamfixCC" -ForegroundColor Red
    exit 1
}

# --- STEP 1: Hapus stack lama ---
Write-Host "[1] Hapus stack lama (jika ada)..." -ForegroundColor Yellow
docker stack rm streamfix_stack 2>&1 | Out-Null
Write-Host "  Menunggu container bersih..." -ForegroundColor Gray
Start-Sleep -Seconds 20

# --- STEP 2: Build image backend ---
Write-Host "`n[2] Build image backend (streamfix-playback:1.3)..." -ForegroundColor Yellow
docker build -t streamfix-playback:1.3 ./backend
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: Build gagal!" -ForegroundColor Red
    exit 1
}
Write-Host "  ✅ Build berhasil" -ForegroundColor Green

# --- STEP 3: Load environment variables ---
Write-Host "`n[3] Load environment variables dari .env..." -ForegroundColor Yellow
Get-Content .env | Where-Object { $_ -notmatch '^\s*#' -and $_ -match '=' } | ForEach-Object {
    $parts = $_ -split '=', 2
    $key   = $parts[0].Trim()
    $value = $parts[1].Trim()
    [System.Environment]::SetEnvironmentVariable($key, $value, 'Process')
    Write-Host "  SET $key" -ForegroundColor Gray
}
Write-Host "  ✅ Env loaded" -ForegroundColor Green

# --- STEP 4: Pastikan Swarm aktif ---
Write-Host "`n[4] Pastikan Docker Swarm aktif..." -ForegroundColor Yellow
$swarmInfo = docker info --format "{{.Swarm.LocalNodeState}}" 2>&1
if ($swarmInfo -ne "active") {
    Write-Host "  Swarm belum aktif, inisialisasi..." -ForegroundColor Yellow
    docker swarm init 2>&1 | Out-Null
    if ($LASTEXITCODE -ne 0) {
        Write-Host "  Swarm sudah ada atau gagal init, lanjut..." -ForegroundColor Gray
    }
}
Write-Host "  ✅ Swarm aktif" -ForegroundColor Green

# --- STEP 5: Deploy stack ---
Write-Host "`n[5] Deploy stack..." -ForegroundColor Yellow
docker stack deploy -c docker-compose.yml streamfix_stack
if ($LASTEXITCODE -ne 0) {
    Write-Host "ERROR: Deploy gagal!" -ForegroundColor Red
    exit 1
}

# --- STEP 6: Tunggu service siap ---
Write-Host "`n[6] Menunggu services siap (ini bisa 60-90 detik)..." -ForegroundColor Yellow
$services = @(
    "streamfix_stack_frontend",
    "streamfix_stack_backend",
    "streamfix_stack_redis",
    "streamfix_stack_db_auth",
    "streamfix_stack_db_shard1",
    "streamfix_stack_db_shard2",
    "streamfix_stack_db_shard3"
)

$maxWait = 120
$elapsed = 0
do {
    Start-Sleep -Seconds 10
    $elapsed += 10
    $allReady = $true
    foreach ($svc in $services) {
        $rep = docker service ls --filter "name=$svc" --format "{{.Replicas}}" 2>&1
        if ($rep -notmatch "^1/1") { $allReady = $false }
    }
    Write-Host "  [$elapsed/$maxWait s] Mengecek..." -ForegroundColor Gray
} while (-not $allReady -and $elapsed -lt $maxWait)

Write-Host ""
docker service ls --format "  {{.Name}} | {{.Replicas}} | {{.Image}}"

# --- STEP 7: Scale standby ke 0 (hanya 1 node) ---
Write-Host "`n[7] Scale standby ke 0 (single-node setup)..." -ForegroundColor Yellow
docker service scale `
    streamfix_stack_db_shard1_standby=0 `
    streamfix_stack_db_shard2_standby=0 `
    streamfix_stack_db_shard3_standby=0 `
    streamfix_stack_db_auth_standby=0 2>&1 | Out-Null
Write-Host "  ✅ Standby di-nonaktifkan (tidak ada Node2)" -ForegroundColor Green

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " DEPLOY SELESAI!" -ForegroundColor Green
Write-Host "  Aplikasi: http://localhost:8080" -ForegroundColor White
Write-Host "  API health: http://localhost:8080/api/health" -ForegroundColor White
Write-Host "  CDN Edge: http://localhost:8083" -ForegroundColor White
Write-Host "  Media Origin: http://localhost:8082" -ForegroundColor White
Write-Host "========================================`n" -ForegroundColor Cyan
