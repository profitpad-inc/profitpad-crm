#!/bin/bash
# Samples server load, memory, disk and the pc-db / pc-api containers every 30s into monitor.log.
cd "$(dirname "$0")"
if [[ -z "${PCRM_DEPLOY_HOST:-}" && -f ../../.local.env ]]; then set -a; . ../../.local.env; set +a; fi
host=${PCRM_DEPLOY_HOST:?set PCRM_DEPLOY_HOST to the SSH host of the server, or put it in .local.env}
containers=${PCRM_MONITOR_CONTAINERS:-pc-db pc-api n8n erpnext-backend-1}
while true; do
  ssh -o ClearAllForwardings=yes "$host" \
    'echo "$(date -u +%H:%M:%S) load=$(cut -d" " -f1-3 /proc/loadavg) mem_avail=$(free -m | awk "/Mem/{print \$7}")MB swap_used=$(free -m | awk "/Swap/{print \$3}")MB disk_used=$(df -h / | awk "NR==2{print \$3}") $(sudo docker stats --no-stream --format "{{.Name}}:{{.CPUPerc}}/{{.MemUsage}}" '"$containers"' | tr "\n" " " | sed "s/ \/ [0-9.]*GiB//g")"' >> monitor.log 2>&1
  sleep 30
done
