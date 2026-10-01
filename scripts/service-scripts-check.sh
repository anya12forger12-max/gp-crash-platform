#!/usr/bin/env bash
# Every service must actually be runnable by the documented commands.
#
# The root `dev` script runs `pnpm -r --parallel dev`, which silently skips any
# workspace project that does not declare a `dev` script -- no error, no warning,
# just a service that never starts. That is exactly what happened: all 14 backend
# services shipped a `start` script only, so `pnpm dev` brought up the web app and
# the databases and *none of the backend*. Every test passed, because not one of
# them starts the platform the way a developer does.
#
# A missing script is invisible by construction, so the only defence is to assert
# it. This compares the script names every service declares against a required set
# and fails loudly on the first gap, naming the service.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
# dev/start/build for every service. `migrate` only where a service owns a schema:
# api-gateway is pure routing and realtime is Redis-only, so neither has migrations
# to apply and demanding one would be demanding a lie.
REQUIRED=(dev start build)

fail=0
count=0
for dir in "$ROOT"/services/*/; do
  svc="$(basename "$dir")"
  pkg="$dir/package.json"
  if [ ! -f "$pkg" ]; then
    printf '  %-20s MISSING package.json\n' "$svc"
    fail=1
    continue
  fi
  count=$((count + 1))
  required=("${REQUIRED[@]}")
  if [ -d "$dir/migrations" ]; then
    required+=(migrate)
  fi
  missing=""
  for script in "${required[@]}"; do
    # parse with node so the answer comes from the same JSON the package manager reads
    if ! node -e '
      const p = require(process.argv[1]);
      const name = process.argv[2];
      const v = p.scripts && p.scripts[name];
      if (typeof v !== "string" || v.trim() === "") process.exit(1);
    ' "$pkg" "$script" 2>/dev/null; then
      missing="$missing $script"
    fi
  done
  if [ -n "$missing" ]; then
    printf '  %-20s missing script(s):%s\n' "$svc" "$missing"
    fail=1
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "service-scripts check FAILED: every service must declare ${REQUIRED[*]} (plus migrate where it owns a schema)"
  exit 1
fi
printf 'service-scripts check passed (%d services declare %s, plus migrate where owned)\n' "$count" "${REQUIRED[*]}"
