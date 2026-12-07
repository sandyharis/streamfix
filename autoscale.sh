#!/bin/bash
# autoscale.sh — W2 Auto-Scaling · StreamFix · Docker Swarm
# Logika sesuai arsitektur:
#   CPU >70%  selama 2 cek berturut-turut  → replicas +1  (max 10)
#   CPU <30%  selama 5 cek berturut-turut  → replicas -1  (min 1)
#   Cooldown 60 detik setelah setiap aksi scale
#
# Jalankan di Node1 (Manager):
#   chmod +x autoscale.sh && ./autoscale.sh
# Hentikan dengan Ctrl+C

SERVICE="streamfix_stack_frontend"
CHECK_INTERVAL=10        # detik antar cek
CPU_HIGH=70              # % threshold scale-out
CPU_LOW=30               # % threshold scale-in
CHECKS_HIGH=2            # berturut-turut sebelum scale-out
CHECKS_LOW=5             # berturut-turut sebelum scale-in
MIN_REPLICAS=1
MAX_REPLICAS=10
COOLDOWN=60              # detik setelah aksi scale

NODE1="192.168.56.102"
NODE2="192.168.56.105"
NODE3="192.168.56.106"
SSH_USER="haris"

high_streak=0
low_streak=0
last_scale=0

log() {
    echo "[$(date '+%H:%M:%S')] $*"
}

get_avg_cpu() {
    local total=0
    local count=0

    # Node1 (lokal)
    while read -r _name cpu; do
        cpu="${cpu//%/}"
        if [[ "$cpu" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
            total=$(awk -v a="$total" -v b="$cpu" 'BEGIN{printf "%.2f",a+b}')
            count=$((count + 1))
        fi
    done < <(docker stats --no-stream --format '{{.Name}} {{.CPUPerc}}' 2>/dev/null \
              | grep "${SERVICE}")

    # Node2 & Node3 (via SSH)
    for NODE in "$NODE2" "$NODE3"; do
        while read -r _name cpu; do
            cpu="${cpu//%/}"
            if [[ "$cpu" =~ ^[0-9]+(\.[0-9]+)?$ ]]; then
                total=$(awk -v a="$total" -v b="$cpu" 'BEGIN{printf "%.2f",a+b}')
                count=$((count + 1))
            fi
        done < <(ssh -o ConnectTimeout=3 -o BatchMode=yes \
                     "${SSH_USER}@${NODE}" \
                     "docker stats --no-stream --format '{{.Name}} {{.CPUPerc}}'" \
                     2>/dev/null | grep "${SERVICE}")
    done

    if [ "$count" -gt 0 ]; then
        awk -v t="$total" -v c="$count" 'BEGIN{printf "%.2f",t/c}'
    else
        echo "0"
    fi
}

log "Autoscaler dimulai. Service: ${SERVICE}"
log "Threshold: scale-out >=${CPU_HIGH}% x${CHECKS_HIGH}, scale-in <=${CPU_LOW}% x${CHECKS_LOW}"
log "Min: ${MIN_REPLICAS} · Max: ${MAX_REPLICAS} · Cooldown: ${COOLDOWN}s"

while true; do
    avg_cpu=$(get_avg_cpu)
    replicas=$(docker service inspect "$SERVICE" \
                 --format '{{.Spec.Mode.Replicated.Replicas}}' 2>/dev/null || echo 0)
    now=$(date +%s)
    cooldown_remaining=$(( last_scale + COOLDOWN - now ))

    log "CPU rata-rata: ${avg_cpu}% | Replika: ${replicas} | high_streak: ${high_streak} | low_streak: ${low_streak}"

    if [ "$cooldown_remaining" -gt 0 ]; then
        log "Cooldown aktif, sisa ${cooldown_remaining}s — skip"
        sleep "$CHECK_INTERVAL"
        continue
    fi

    # Cek apakah CPU tinggi
    if awk -v cpu="$avg_cpu" -v thr="$CPU_HIGH" 'BEGIN{exit !(cpu >= thr)}'; then
        high_streak=$((high_streak + 1))
        low_streak=0
        log "CPU tinggi (streak ${high_streak}/${CHECKS_HIGH})"

        if [ "$high_streak" -ge "$CHECKS_HIGH" ]; then
            if [ "$replicas" -lt "$MAX_REPLICAS" ]; then
                new=$((replicas + 1))
                log ">>> SCALE OUT: ${replicas} → ${new} replika"
                docker service scale "${SERVICE}=${new}"
                last_scale=$(date +%s)
                high_streak=0
            else
                log "Sudah maksimum (${MAX_REPLICAS}), tidak bisa scale out"
                high_streak=0
            fi
        fi

    # Cek apakah CPU rendah
    elif awk -v cpu="$avg_cpu" -v thr="$CPU_LOW" 'BEGIN{exit !(cpu < thr)}'; then
        low_streak=$((low_streak + 1))
        high_streak=0
        log "CPU rendah (streak ${low_streak}/${CHECKS_LOW})"

        if [ "$low_streak" -ge "$CHECKS_LOW" ]; then
            if [ "$replicas" -gt "$MIN_REPLICAS" ]; then
                new=$((replicas - 1))
                log ">>> SCALE IN: ${replicas} → ${new} replika"
                docker service scale "${SERVICE}=${new}"
                last_scale=$(date +%s)
                low_streak=0
            else
                log "Sudah minimum (${MIN_REPLICAS}), tidak bisa scale in"
                low_streak=0
            fi
        fi

    else
        # CPU dalam rentang normal — reset streak
        high_streak=0
        low_streak=0
    fi

    sleep "$CHECK_INTERVAL"
done
