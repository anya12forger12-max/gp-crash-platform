#!/usr/bin/env bash
# Print the current public URL of the Aviator Cloudflare quick tunnel.
# Quick-tunnel URLs rotate whenever the tunnel restarts, so this reads the
# newest one from the service journal.
set -euo pipefail

url=$(journalctl --user -u aviator-tunnel.service --no-pager -o cat --since "30 days ago" 2>/dev/null \
  | grep -oE "https://[a-z0-9-]+\.trycloudflare\.com" \
  | grep -v "api\.trycloudflare\.com" \
  | tail -1)

if [ -z "$url" ]; then
  echo "no tunnel URL found (is aviator-tunnel.service running?)" >&2
  exit 1
fi
echo "$url"
