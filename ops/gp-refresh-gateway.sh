#!/usr/bin/env bash
# Restart (or verify) the Cloudflare Quick Tunnel and publish its origin to the
# stable pointer that installed APKs read at boot. No APK rebuild is needed.
#
# GitHub's raw CDN caches gateway-url.txt for up to five minutes, so a restart
# must keep the previous tunnel alive for that whole window. Otherwise an app
# booting during the stale-cache window would get a dead URL. Verification uses
# the GitHub API, which reflects the new commit immediately.
set -euo pipefail

LOG=/home/anya/.gp-logs/cloudflared-quick-http2.log
PID_FILE=/home/anya/.gp-logs/cloudflared-quick.pid
LOCK_FILE=${GP_REFRESH_LOCK_FILE:-/home/anya/.gp-logs/gp-refresh-gateway.lock}
PUBLIC=/tmp/opencode/gp-apk-public
POINTER_URL=https://raw.githubusercontent.com/anya12forger12-max/aviator-crash/apk-release/gateway-url.txt
REPO=anya12forger12-max/aviator-crash
DOCS=/home/anya/rudra/PUBLIC-APK-LINK.md
LOCAL_URL_FILE=/home/anya/.gp-gateway-url.txt
CACHE_GRACE_SECONDS=330

usage() {
  echo "usage: $0 [--restart]" >&2
  exit 2
}

# GitHub and DNS occasionally flap during a tunnel restart. Retry the pointer
# publication instead of forcing another tunnel restart on a transient error.
retry() {
  local attempts=$1
  shift
  local n=1
  until "$@"; do
    [ "$n" -ge "$attempts" ] && return 1
    n=$((n + 1))
    sleep 3
  done
}

restart=0
case "${1:-}" in
  "") ;;
  --restart) restart=1 ;;
  *) usage ;;
esac

# The watchdog and any manual run must never race: two simultaneous refreshes
# could publish two different tunnel URLs.
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "another gateway refresh is already running"
  exit 0
fi

tunnel_pids() {
  pgrep -f '^/home/anya/\.cloudflared/cloudflared tunnel' || true
}

# The tunnel only fronts the hardened local listener; do not publish a broken
# origin if the services or nginx did not survive a machine restart.
if ! curl -fsS --max-time 5 http://127.0.0.1:8444/health >/dev/null; then
  echo "error: local listener 8444 is not healthy" >&2
  exit 1
fi

mkdir -p "$(dirname "$LOG")"

old_pids=$(tunnel_pids)
new_tunnel=0

if [ "$restart" -eq 1 ] || [ -z "$old_pids" ]; then
  # Start the replacement BEFORE retiring the old tunnel. Both forward to the
  # same local listener; the old one is killed only after the raw CDN expires.
  # Remember the byte offset so only the NEW process's log lines are considered.
  log_offset=$(wc -c < "$LOG")
  printf '\n=== gateway refresh %s ===\n' "$(date -u +%FT%TZ)" >> "$LOG"
  # 9>&- is essential: a background child inheriting the flock descriptor would
  # hold the refresh lock for its whole lifetime.
  nohup /home/anya/.cloudflared/cloudflared tunnel \
    --no-autoupdate --protocol http2 --url http://127.0.0.1:8444 >> "$LOG" 2>&1 9>&- &
  echo $! > "$PID_FILE"
  new_tunnel=1
fi

url=""
for _ in $(seq 1 60); do
  if [ "$new_tunnel" -eq 1 ]; then
    candidate=$(tail -c "+$((log_offset + 1))" "$LOG" | \
      grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' | tail -1 || true)
  else
    candidate=$(grep -Eo 'https://[a-z0-9-]+\.trycloudflare\.com' "$LOG" | tail -1 || true)
  fi
  if [ -n "$candidate" ] && curl -fsS --max-time 8 "$candidate/health" >/dev/null; then
    url="$candidate"
    break
  fi
  sleep 2
done
if [ -z "$url" ]; then
  echo "error: tunnel did not become healthy" >&2
  exit 1
fi

if [ "$restart" -eq 1 ] && [ -n "$old_pids" ]; then
  nohup bash -c 'sleep "$1"; shift; kill "$@" 2>/dev/null || true' \
    gp-old-tunnel-grace "$CACHE_GRACE_SECONDS" $old_pids >> "$LOG" 2>&1 9>&- &
fi

# The APK repo must be publicly readable for the pointer and downloads.
# A failed visibility read must not stop the refresh: assume the repo may be
# private and retry the idempotent PATCH so raw downloads stay public.
private=$(retry 5 gh api "repos/$REPO" --jq .private 2>/dev/null || echo unknown)
if [ "$private" != "false" ]; then
  retry 5 gh api -X PATCH "repos/$REPO" -f private=false >/dev/null
fi

if [ ! -d "$PUBLIC/.git" ]; then
  retry 5 git clone --branch apk-release --single-branch \
    "https://github.com/$REPO.git" "$PUBLIC" >/dev/null 2>&1
fi

printf '%s\n' "$url" > "$LOCAL_URL_FILE"

python3 - "$DOCS" "$url" <<'PY'
import re
import sys
from pathlib import Path

path, url = Path(sys.argv[1]), sys.argv[2]
text = path.read_text()
updated, count = re.subn(
    r"(?m)^- Current authoritative URL: .*$",
    f"- Current authoritative URL: {url}",
    text,
)
if count != 1:
    raise SystemExit(f"expected one authoritative URL line in {path}, found {count}")
path.write_text(updated)
PY

published_ok=0
for _ in 1 2 3 4 5; do
  if ! retry 2 git -C "$PUBLIC" fetch origin apk-release:refs/remotes/origin/apk-release >/dev/null; then
    sleep 3
    continue
  fi
  if ! retry 2 git -C "$PUBLIC" reset --hard origin/apk-release >/dev/null; then
    sleep 3
    continue
  fi
  printf '%s\n' "$url" > "$PUBLIC/gateway-url.txt"
  if git -C "$PUBLIC" diff --quiet -- gateway-url.txt; then
    published_ok=1
    break
  fi
  if retry 2 git -C "$PUBLIC" add gateway-url.txt &&
    retry 2 git -C "$PUBLIC" commit -m 'chore(gateway): publish current tunnel origin' >/dev/null &&
    retry 2 git -C "$PUBLIC" push origin apk-release >/dev/null; then
    published_ok=1
    break
  fi
  sleep 3
done
if [ "$published_ok" -ne 1 ]; then
  echo "error: could not publish pointer after retries" >&2
  exit 1
fi

# raw.githubusercontent.com can serve a cached value for up to five minutes,
# so it cannot be used as the success check. The GitHub API reflects the commit.
published=""
for _ in $(seq 1 20); do
  published=$(gh api "repos/$REPO/contents/gateway-url.txt?ref=apk-release" \
    --jq .content 2>/dev/null | base64 -d 2>/dev/null | tr -d '\r\n' || true)
  # If the gh CLI ever loses its token, the unauthenticated API still gives a
  # fresh answer. Never use the CDN-cached raw URL for this check.
  if [ "$published" != "$url" ]; then
    published=$(curl -fsSL --max-time 10 -H 'Accept: application/vnd.github.raw' \
      "https://api.github.com/repos/$REPO/contents/gateway-url.txt?ref=apk-release" \
      2>/dev/null | tr -d '\r\n' || true)
  fi
  [ "$published" = "$url" ] && break
  sleep 2
done
if [ "$published" != "$url" ]; then
  echo "error: pointer did not publish the new URL" >&2
  exit 1
fi

echo "gateway=$url"
echo "pointer=$POINTER_URL"
echo "apk_branch_head=$(git -C "$PUBLIC" rev-parse --short HEAD)"
