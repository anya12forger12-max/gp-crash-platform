#!/usr/bin/env bash
# nginx-mime-check.sh — server requirement: .apk maps to
# application/vnd.android.package-archive. Fails if either the http-level
# types block or the explicit .apk location block drops the mapping.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
CONF="$ROOT/infra/nginx/default.conf"
[ -f "$CONF" ] || { echo "FAIL: $CONF missing"; exit 1; }
fail=0
grep -q "application/vnd.android.package-archive apk" "$CONF" || { echo "FAIL: http types block missing apk mapping"; fail=1; }
grep -q 'location ~\* \\.apk\$' "$CONF" || { echo "FAIL: no explicit .apk location block"; fail=1; }
grep -q "default_type application/vnd.android.package-archive" "$CONF" || { echo "FAIL: .apk block default_type missing"; fail=1; }
[ "$fail" -eq 0 ] && echo "PASS: .apk MIME mapping present (http + location)" || echo "FAIL: .apk MIME mapping incomplete"
exit "$fail"
