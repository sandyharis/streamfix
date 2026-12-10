# ============================================================
# DEMO SOAL 3 — Autoscaling
# Jalankan di terminal terpisah: .\demo\soal3-autoscaler.ps1
# ============================================================

Write-Host "`n========================================" -ForegroundColor Cyan
Write-Host " SOAL 3: AUTOSCALING" -ForegroundColor Cyan
Write-Host "========================================`n" -ForegroundColor Cyan

# Konfigurasi threshold
$SCALE_UP_THRESHOLD   = 10   # requests/detik untuk scale up
$SCALE_DOWN_THRESHOLD = 3    # requests/detik untuk scale down
$MIN_REPLICAS         = 1
$MAX_REPLICAS         = 5
$CHECK_INTERVAL       = 10   # detik antar pengecekan
$SERVICE_NAME         = "streamfix_stack_backend"

Write-Host "Konfigurasi Autoscaler:" -ForegroundColor White
Write-Host "  Scale UP   jika req/s > $SCALE_UP_THRESHOLD" -ForegroundColor White
Write-Host "  Scale DOWN jika req/s < $SCALE_DOWN_THRESHOLD" -ForegroundColor White
Write-Host "  Min replica: $MIN_REPLICAS | Max replica: $MAX_REPLICAS" -ForegroundColor White
Write-Host "  Interval cek: ${CHECK_INTERVAL}s" -ForegroundColor White
Write-Host "`nAutoscaler berjalan... (Ctrl+C untuk berhenti)`n" -ForegroundColor Yellow

$prevRequests = 0
$iteration = 0

while ($true) {
    $iteration++
    $timestamp = Get-Date -Format "HH:mm:ss"

    # Ambil jumlah replica saat ini
    $currentReplicas = docker service ls --filter "name=$SERVICE_NAME" --format "{{.Replicas}}" 2>&1
    $runningReplicas = if ($currentReplicas -match "(\d+)/(\d+)") { [int]$matches[1] } else { 1 }

    # Hitung request rate dari log nginx (request per interval)
    $logCount = docker service logs --tail 50 streamfix_stack_frontend 2>&1 |
        Select-String "api/" |
        Where-Object { $_ -match (Get-Date).ToString("HH:mm") } |
        Measure-Object | Select-Object -ExpandProperty Count

    $reqPerSec = [math]::Round($logCount / $CHECK_INTERVAL, 1)

    Write-Host "[$timestamp] Replicas: $runningReplicas | Req/s: $reqPerSec" -ForegroundColor White

    # Logic scale UP
    if ($reqPerSec -gt $SCALE_UP_THRESHOLD -and $runningReplicas -lt $MAX_REPLICAS) {
        $newReplicas = [math]::Min($runningReplicas + 1, $MAX_REPLICAS)
        Write-Host "  🔺 SCALE UP: $runningReplicas → $newReplicas replica (beban tinggi: $reqPerSec req/s)" -ForegroundColor Red
        docker service scale "${SERVICE_NAME}=${newReplicas}" | Out-Null
    }
    # Logic scale DOWN
    elseif ($reqPerSec -lt $SCALE_DOWN_THRESHOLD -and $runningReplicas -gt $MIN_REPLICAS) {
        $newReplicas = [math]::Max($runningReplicas - 1, $MIN_REPLICAS)
        Write-Host "  🔻 SCALE DOWN: $runningReplicas → $newReplicas replica (beban rendah: $reqPerSec req/s)" -ForegroundColor Blue
        docker service scale "${SERVICE_NAME}=${newReplicas}" | Out-Null
    }
    else {
        Write-Host "  ➡  Tidak ada perubahan" -ForegroundColor Gray
    }

    Start-Sleep -Seconds $CHECK_INTERVAL
}
