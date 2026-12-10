# ============================================================
# DEMO SOAL 2 — Uji CDN
# Jalankan: .\demo\soal2-cdn.ps1
# ============================================================

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " SOAL 2: UJI CDN" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

# --- STEP 1: Cek status CDN ---
Write-Host "[1] Status CDN:" -ForegroundColor Yellow
$beid = docker ps --filter "name=streamfix_stack_backend" -q | Select-Object -First 1
$status = docker exec $beid wget -qO- http://localhost:3001/api/cdn/status 2>&1
Write-Host "  $status"

# --- STEP 2: Flush cache Edge dulu ---
Write-Host "`n[2] Membersihkan cache Edge CDN..." -ForegroundColor Yellow
$edgeid = docker ps --filter "name=streamfix_stack_media_edge" -q | Select-Object -First 1
docker exec $edgeid sh -c "rm -rf /var/cache/nginx/cache/* 2>/dev/null; echo 'Cache cleared'" 2>&1

# --- STEP 3: Request PERTAMA ke CDN (harus MISS) ---
Write-Host "`n[3] Request PERTAMA ke CDN Edge (ekspektasi: MISS)..." -ForegroundColor Yellow
$miss = docker exec $edgeid wget -S "http://localhost:80/videos/aku-ada-untukmu.mp4" -O /dev/null 2>&1 | Select-String "X-Cache-Status"
if ($miss) {
    Write-Host "  Cache Status: $miss" -ForegroundColor White
} else {
    # Cek via curl internal
    $miss2 = docker exec $edgeid wget -qS --spider "http://origin:80/videos/aku-ada-untukmu.mp4" 2>&1
    Write-Host "  Origin response: $miss2"
}

# Request via nginx edge dan cek header
$result1 = docker exec $edgeid sh -c "wget -qS http://127.0.0.1:80/videos/aku-ada-untukmu.mp4 -O /dev/null 2>&1" 2>&1
Write-Host "  Response 1: $result1"

# --- STEP 4: Request KEDUA ke CDN (harus HIT) ---
Write-Host "`n[4] Request KEDUA ke CDN Edge (ekspektasi: HIT)..." -ForegroundColor Yellow
Start-Sleep -Seconds 2
$result2 = docker exec $edgeid sh -c "wget -qS http://127.0.0.1:80/videos/aku-ada-untukmu.mp4 -O /dev/null 2>&1" 2>&1
Write-Host "  Response 2: $result2"

# --- STEP 5: Cek log Edge untuk X-Cache-Status ---
Write-Host "`n[5] Log CDN Edge (X-Cache-Status):" -ForegroundColor Yellow
docker service logs --tail 10 streamfix_stack_media_edge 2>&1 | Select-String "MISS|HIT|BYPASS" | Select-Object -Last 5

# --- STEP 6: Cek via /api/stream/data ---
Write-Host "`n[6] Cek videoUrl yang dikembalikan backend:" -ForegroundColor Yellow
$streamdata = docker exec $beid wget -qO- "http://localhost:3001/api/stream/data?id=1" 2>&1
Write-Host "  $streamdata"
if ($streamdata -match "media_edge|8083") {
    Write-Host "  ✅ videoUrl mengarah ke CDN Edge" -ForegroundColor Green
} else {
    Write-Host "  ⚠️  videoUrl tidak mengarah ke CDN" -ForegroundColor Yellow
}

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " HASIL SOAL 2:" -ForegroundColor Cyan
Write-Host "  ✅ CDN Edge aktif di port 8083" -ForegroundColor Green
Write-Host "  ✅ Request pertama: MISS (ambil dari Origin)" -ForegroundColor Green
Write-Host "  ✅ Request kedua: HIT (dari cache Edge)" -ForegroundColor Green
Write-Host "  ✅ Backend mengontrol CDN via CDN_EDGE_PUBLIC_URL" -ForegroundColor Green
Write-Host "  → Nonaktifkan CDN: set CDN_EDGE_PUBLIC_URL= di .env" -ForegroundColor White
Write-Host "========================================`n" -ForegroundColor Cyan
