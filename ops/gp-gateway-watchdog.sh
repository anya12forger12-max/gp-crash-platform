#!/usr/bin/env bash
# Keeps the Quick Tunnel and its published pointer in sync.
#
# gp-refresh-gateway.sh is idempotent while the tunnel is healthy. If the
# tunnel dies, the next pass starts a new one and publishes the new origin. If
# the tunnel process is alive but the edge is unhealthy for several passes,
# force a restart. Installed APKs pick the published origin up at boot.
set -euo pipefail

PID_FILE=/home/anya/.gp-logs/gateway-watchdog.pid
LOG=/home/anya/.gp-logs/gateway-watchdog.log
REFRESH=/home/anya/gp-refresh-gateway.sh
INTERVAL_SECONDS=45

if [ -f "$PID_FILE" ]; then
  watchdog_pid=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "$watchdog_pid" ] && kill -0 "$watchdog_pid" 2>/dev/null &&
    tr '\0' ' ' < "/proc/$watchdog_pid/cmdline" 2>/dev/null | \
      grep -q 'gp-gateway-watchdog.sh'; then
    echo "watchdog already running (pid $watchdog_pid)"
    exit 0
  fi
fi

printf '%s\n' "$$" > "$PID_FILE"
trap 'rm -f "$PID_FILE"' EXIT

consecutive_failures=0
while :; do
  if "$REFRESH" >> "$LOG" 2>&1; then
    consecutive_failures=0
  else
    consecutive_failures=$((consecutive_failures + 1))
    if [ "$consecutive_failures" -ge 3 ]; then
      "$REFRESH" --restart >> "$LOG" 2>&1 || true
      consecutive_failures=0
    fi
  fi
  sleep "$INTERVAL_SECONDS"
done
