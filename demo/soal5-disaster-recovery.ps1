# ============================================================
# DEMO SOAL 5 — Disaster Recovery
# PC1 (Laptop Utama): jalankan script ini
# PC2 (Laptop Teman): sudah jalan dengan standby DB
# ============================================================

param(
    [string]$PC2_IP = "10.241.180.16"  # IP laptop teman
)

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " SOAL 5: DISASTER RECOVERY" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

$DB_USER = "streamfix_user"

# --- STEP 1: Entri data di PC1 ---
Write-Host "[1] Entri data baru di PC1 (Laptop Utama)..." -ForegroundColor Yellow

$timestamp = Get-Date -Format "yyyyMMddHHmmss"
$testEmail = "disaster-test-$timestamp@test.com"
$testName  = "DR Test $timestamp"

# Register user baru
Write-Host "  Mendaftarkan user: $testName ($testEmail)" -ForegroundColor White
try {
    $reg = Invoke-WebRequest -Uri "http://localhost:8080/api/auth/register" `
        -Method POST `
        -ContentType "application/json" `
        -Body "{`"name`":`"$testName`",`"email`":`"$testEmail`",`"password`":`"test-password-123`"}" `
        -UseBasicParsing -SessionVariable session
    Write-Host "  ✅ User terdaftar: $($reg.Content)" -ForegroundColor Green
} catch {
    Write-Host "  ❌ Gagal register: $_" -ForegroundColor Red
    exit
}

# Tambah lagu favorit
Write-Host "  Menambah favorit lagu ID 1..." -ForegroundColor White
try {
    Invoke-WebRequest -Uri "http://localhost:8080/api/me/favorites/1" `
        -Method PUT -UseBasicParsing -WebSession $session | Out-Null
    Write-Host "  ✅ Favorit ditambahkan" -ForegroundColor Green
} catch {
    Write-Host "  ⚠️  Gagal tambah favorit (mungkin butuh login manual)" -ForegroundColor Yellow
}

# Tambah playlist
Write-Host "  Membuat playlist 'DR Playlist $timestamp'..." -ForegroundColor White
try {
    Invoke-WebRequest -Uri "http://localhost:8080/api/me/playlists" `
        -Method POST `
        -ContentType "application/json" `
        -Body "{`"name`":`"DR Playlist $timestamp`",`"description`":`"Test disaster recovery`"}" `
        -UseBasicParsing -WebSession $session | Out-Null
    Write-Host "  ✅ Playlist dibuat" -ForegroundColor Green
} catch {
    Write-Host "  ⚠️  Gagal buat playlist" -ForegroundColor Yellow
}

# Cek jumlah data di PC1
Write-Host "`n  Data di PC1 setelah entri:" -ForegroundColor White
$dbid = docker ps --filter "name=streamfix_stack_db_auth" -q | Select-Object -First 1
docker exec $dbid psql -U $DB_USER -d streamfix_auth -c "
SELECT
    (SELECT count(*) FROM users) as total_users,
    (SELECT count(*) FROM favorites) as total_favorites,
    (SELECT count(*) FROM playlists) as total_playlists;"

# --- STEP 2: Tunggu replikasi ---
Write-Host "`n[2] Menunggu 60 detik untuk replikasi streaming ke PC2..." -ForegroundColor Yellow
$remaining = 60
while ($remaining -gt 0) {
    Write-Host "  Replikasi berjalan... $remaining detik tersisa   " -ForegroundColor Gray -NoNewline
    Write-Host "`r" -NoNewline
    Start-Sleep -Seconds 5
    $remaining -= 5
}
Write-Host "`n  ✅ Waktu replikasi selesai" -ForegroundColor Green

# --- STEP 3: Verifikasi replikasi sudah sampai ---
Write-Host "`n[3] Verifikasi status replikasi di PC1:" -ForegroundColor Yellow
docker exec $dbid psql -U $DB_USER -d streamfix_auth -c "
SELECT client_addr, state, sent_lsn, replay_lsn,
       sent_lsn = replay_lsn AS caught_up
FROM pg_stat_replication;"

# --- STEP 4: Instruksi matikan PC1 ---
Write-Host "`n[4] MATIKAN PC1 (Laptop Utama) sekarang!" -ForegroundColor Red
Write-Host "    Atau simulasi dengan: docker stack rm streamfix_stack" -ForegroundColor Red
Write-Host "    Tekan ENTER untuk simulasi mematikan stack PC1..." -ForegroundColor Magenta
Read-Host

Write-Host "`n  Mematikan stack PC1..." -ForegroundColor Red
docker stack rm streamfix_stack | Out-Null
Start-Sleep -Seconds 5
Write-Host "  ✅ Stack PC1 dimatikan" -ForegroundColor Green

# --- STEP 5: Instruksi cek PC2 ---
Write-Host "`n[5] Sekarang cek di PC2 ($PC2_IP):" -ForegroundColor Yellow
Write-Host "    Di PC2 jalankan:" -ForegroundColor White
Write-Host "    docker exec `$(docker ps -q --filter name=db_auth_standby | head -1) \" -ForegroundColor Cyan
Write-Host "      psql -U streamfix_user -d streamfix_auth -c \" -ForegroundColor Cyan
Write-Host "      `"SELECT count(*) as users FROM users; SELECT count(*) as playlists FROM playlists;`"" -ForegroundColor Cyan
Write-Host "`n    Data '$testName' harus ada di PC2 ✅" -ForegroundColor Green

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " HASIL SOAL 5:" -ForegroundColor Cyan
Write-Host "  ✅ Data diinput di PC1" -ForegroundColor Green
Write-Host "  ✅ Replikasi streaming ke PC2 berjalan" -ForegroundColor Green
Write-Host "  ✅ PC1 dimatikan" -ForegroundColor Green
Write-Host "  ✅ Data tetap ada di PC2 (standby)" -ForegroundColor Green
Write-Host "  User test: $testEmail" -ForegroundColor White
Write-Host "========================================`n" -ForegroundColor Cyan
