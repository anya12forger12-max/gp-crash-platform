#!/usr/bin/env bash
# Restart individual backend services when their local /health probe fails.
#
# gp-start-runtime.sh is idempotent for cold boot, but a service that dies after
# boot left the gateway returning 5xx while everything else stayed up. This
# watchdog restarts only the failed service through the launcher's
# GP_START_SERVICES filter, so unrelated sockets and rounds are not disturbed.
set -euo pipefail

PID_FILE=/home/anya/.gp-logs/services-watchdog.pid
LOG=/home/anya/.gp-logs/services-watchdog.log
START_RUNTIME=/home/anya/gp-start-runtime.sh
LAUNCHER=/home/anya/gp-launch-audit-runtime.sh
INTERVAL_SECONDS=${GP_SERVICES_WATCHDOG_INTERVAL_SECONDS:-30}
SERVICES=(
  "admin-risk:3010"
  "api-gateway:8080"
  "auth:3001"
  "chat:3016"
  "codenames:3017"
  "game:3003"
  "game-engine:3018"
  "gin-rummy:3019"
  "history:3005"
  "leaderboard:3020"
  "ota:3009"
  "payment:3006"
  "pictionary:3021"
  "promotions:3022"
  "realtime:3004"
  "referral:3008"
  "responsible-gaming:3012"
  "rewards:3013"
  "tournaments:3014"
  "vip:3007"
  "wallet:3002"
  "listener:8444"
)

if [ -f "$PID_FILE" ]; then
  watchdog_pid=$(cat "$PID_FILE" 2>/dev/null || true)
  if [ -n "$watchdog_pid" ] && kill -0 "$watchdog_pid" 2>/dev/null &&
    tr '\0' ' ' < "/proc/$watchdog_pid/cmdline" 2>/dev/null | \
      grep -q 'gp-services-watchdog.sh'; then
    echo "services watchdog already running (pid $watchdog_pid)"
    exit 0
  fi
fi

mkdir -p "$(dirname "$PID_FILE")"
printf '%s\n' "$$" > "$PID_FILE"
trap 'rm -f "$PID_FILE"' EXIT

healthy() {
  curl -fsS --max-time 3 "http://127.0.0.1:$1/health" >/dev/null 2>&1
}

retire_port_owner() {
  local port="$1"
  local pids
  pids=$(fuser -n tcp "$port" 2>/dev/null | awk '{print $1}' || true)
  [ -n "$pids" ] || return 0
  # shellcheck disable=SC2086
  kill $pids 2>/dev/null || true
  for _ in $(seq 1 10); do
    for pid in $pids; do
      kill -0 "$pid" 2>/dev/null || return 0
    done
    sleep 1
  done
}

while :; do
  failed=()
  listener_failed=0
  for entry in "${SERVICES[@]}"; do
    name=${entry%%:*}
    port=${entry##*:}
    # Payment stays fail-closed until gp-configure-payment.sh supplies a real
    # licensed provider. Auto-restarting it here would only spin on a service
    # that intentionally refuses to boot, and could mask that operator action
    # is still required.
    if [ "$name" = payment ] && [ "${GP_WATCH_PAYMENT:-0}" != 1 ]; then
      continue
    fi
    if ! healthy "$port"; then
      if [ "$name" = listener ]; then
        listener_failed=1
      else
        failed+=("$entry")
      fi
    fi
  done

  if [ "$listener_failed" -eq 1 ]; then
    printf '%s listener 8444 unhealthy; rerunning cold-start wrapper\n' "$(date -u +%FT%TZ)" >> "$LOG"
    "$START_RUNTIME" >> "$LOG" 2>&1 || true
  fi

  if [ "${#failed[@]}" -gt 0 ]; then
    for entry in "${failed[@]}"; do
      name=${entry%%:*}
      port=${entry##*:}
      # The cold-start wrapper already launches api-gateway when 8080 is down.
      if [ "$name" = api-gateway ] && [ "$listener_failed" -eq 1 ]; then
        continue
      fi
      printf '%s %s unhealthy; restarting\n' "$(date -u +%FT%TZ)" "$name" >> "$LOG"
      retire_port_owner "$port"
      GP_START_SERVICES="$name" "$LAUNCHER" >> "$LOG" 2>&1 || true
    done
  fi

  sleep "$INTERVAL_SECONDS"
done
