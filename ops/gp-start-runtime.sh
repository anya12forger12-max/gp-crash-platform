#!/usr/bin/env bash
# Idempotent cold-start wrapper for the GP audit runtime.
#
# Brings up Postgres, Redis, the hardened public listener, app services and the
# gateway watchdog. Safe to run repeatedly: each component is only started if
# it is not already healthy. Used by gp-runtime.service at boot.
set -u

export PATH=/home/anya/rudra/node/bin:$PATH
LOG_DIR=/home/anya/.gp-logs
mkdir -p "$LOG_DIR"

if ! pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1; then
  mkdir -p /home/anya/.gp-work/runtime/pgsock
  nohup /usr/lib/postgresql/18/bin/postgres \
    -D /home/anya/.gp-pgdata -c listen_addresses=127.0.0.1 -p 5432 \
    -k /home/anya/.gp-work/runtime/pgsock \
    >> "$LOG_DIR/postgres-autostart.log" 2>&1 &
fi

if ! redis-cli -h 127.0.0.1 -p 6379 ping >/dev/null 2>&1; then
  nohup redis-server --bind 127.0.0.1 --port 6379 \
    >> "$LOG_DIR/redis-autostart.log" 2>&1 &
fi

for _ in $(seq 1 30); do
  pg_isready -h 127.0.0.1 -p 5432 >/dev/null 2>&1 &&
    redis-cli -h 127.0.0.1 -p 6379 ping >/dev/null 2>&1 && break
  sleep 1
done

NGINX_CONF=/home/anya/gp-nginx-8444.conf
if ! curl -fsS --max-time 5 http://127.0.0.1:8444/health >/dev/null; then
  # A stale master can survive without a working listener (for example after a
  # port conflict or an interrupted boot). Retire it before starting fresh.
  if pgrep -f "nginx: master process.*$NGINX_CONF" >/dev/null; then
    /usr/sbin/nginx -c "$NGINX_CONF" -s quit >/dev/null 2>&1 || true
    for _ in $(seq 1 10); do
      pgrep -f "nginx: master process.*$NGINX_CONF" >/dev/null || break
      sleep 1
    done
  fi
  /usr/sbin/nginx -c "$NGINX_CONF"
fi

if ! curl -fsS --max-time 5 http://127.0.0.1:8080/health >/dev/null; then
  /home/anya/gp-launch-audit-runtime.sh
fi

for _ in $(seq 1 60); do
  curl -fsS --max-time 5 http://127.0.0.1:8444/health >/dev/null && break
  sleep 1
done

if ! curl -fsS --max-time 5 http://127.0.0.1:8444/health >/dev/null; then
  echo "error: local listener 8444 did not become healthy" >&2
  exit 1
fi

nohup /home/anya/gp-gateway-watchdog.sh >> "$LOG_DIR/gateway-watchdog.out" 2>&1 &
for _ in $(seq 1 10); do
  pid=$(cat /home/anya/.gp-logs/gateway-watchdog.pid 2>/dev/null || true)
  [ -n "$pid" ] && kill -0 "$pid" 2>/dev/null && break
  sleep 1
done
pid=$(cat /home/anya/.gp-logs/gateway-watchdog.pid 2>/dev/null || true)
if [ -z "$pid" ] || ! kill -0 "$pid" 2>/dev/null; then
  echo "error: gateway watchdog did not start" >&2
  exit 1
fi
echo "runtime healthy; watchdog active (pid $pid)"
