#!/usr/bin/env bash
# Demo-only localhost.run tunnel with endpoint-manifest republishing.
#
# Free tunnel hostnames rotate on reconnect. This wrapper starts the SSH
# tunnel, publishes the assigned host to the gateway manifest, keeps the tunnel
# warm with health polls, and restarts + republishes when the host dies. It is
# a lab helper for the HTTPS demo, not part of the production deploy pipeline.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
PORT="${GP_DEMO_PORT:-5180}"
LOG="${GP_TUNNEL_LOG:-/tmp/opencode/tunnel/localhost-run-auto.log}"
mkdir -p "$(dirname "$LOG")"

while true; do
  : > "$LOG"
  ssh -o StrictHostKeyChecking=no -o ServerAliveInterval=30 -o ServerAliveCountMax=3 \
    -R "80:127.0.0.1:${PORT}" nokey@localhost.run >"$LOG" 2>&1 &
  ssh_pid=$!

  host=""
  for _ in $(seq 1 30); do
    host=$(grep -oE 'https://[a-z0-9]+\.app\.lhr\.life' "$LOG" | head -1 | sed 's#https://##' || true)
    [[ -n "$host" ]] && break
    sleep 1
  done

  if [[ -z "$host" ]]; then
    echo "[$(date -Is)] no tunnel host assigned; retrying"
    kill "$ssh_pid" 2>/dev/null || true
    sleep 5
    continue
  fi

  echo "[$(date -Is)] tunnel host: ${host}"
  bash "${ROOT}/scripts/publish-gateway-manifest.sh" "https://${host}" || true

  # Poll health: localhost.run closes idle tunnels, and a poll both keeps the
  # connection active and detects a rotation that needs a fresh manifest.
  while kill -0 "$ssh_pid" 2>/dev/null; do
    code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 10 "https://${host}/v1/health" || true)
    if [[ "$code" != "200" ]]; then
      echo "[$(date -Is)] health ${code:-no-response}; restarting tunnel"
      break
    fi
    sleep 60
  done

  kill "$ssh_pid" 2>/dev/null || true
  wait "$ssh_pid" 2>/dev/null || true
  sleep 3
done
