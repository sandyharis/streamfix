# ============================================================
# DEMO SOAL 3 — Load Test untuk trigger autoscaling
# Jalankan di terminal BERBEDA dari autoscaler
# .\demo\soal3-loadtest.ps1
# ============================================================

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " LOAD TEST — Trigger Autoscaling" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

Write-Host "[1] Fase BEBAN TINGGI (30 detik) — ekspektasi: scale UP" -ForegroundColor Red
$end = (Get-Date).AddSeconds(30)
$count = 0
while ((Get-Date) -lt $end) {
    try {
        Invoke-WebRequest -Uri "http://localhost:8080/api/catalog" -UseBasicParsing -TimeoutSec 2 | Out-Null
        Invoke-WebRequest -Uri "http://localhost:8080/api/stream/data?id=1" -UseBasicParsing -TimeoutSec 2 | Out-Null
        Invoke-WebRequest -Uri "http://localhost:8080/api/stream/data?id=3" -UseBasicParsing -TimeoutSec 2 | Out-Null
        $count += 3
        Write-Host "  Requests terkirim: $count" -ForegroundColor Red -NoNewline
        Write-Host "`r" -NoNewline
    } catch {}
}
Write-Host "`n  Total requests: $count dalam 30 detik" -ForegroundColor White

Write-Host "`n[2] Fase IDLE (60 detik) — ekspektasi: scale DOWN" -ForegroundColor Blue
Write-Host "  Menunggu 60 detik tanpa request..."
$remaining = 60
while ($remaining -gt 0) {
    Write-Host "  Idle: $remaining detik tersisa..." -ForegroundColor Gray -NoNewline
    Write-Host "`r" -NoNewline
    Start-Sleep -Seconds 5
    $remaining -= 5
}

Write-Host "`n  ✅ Load test selesai" -ForegroundColor Green
Write-Host "  Cek terminal autoscaler untuk melihat perubahan replica`n" -ForegroundColor White
