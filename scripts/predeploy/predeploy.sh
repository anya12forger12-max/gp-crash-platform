#!/usr/bin/env bash
# predeploy.sh — automated subset of pre-deploy-test-checklist.pdf for gaming-platform.
#   bash scripts/predeploy/predeploy.sh            # secret scan + frontend gates
#   bash scripts/predeploy/predeploy.sh --stack    # also run live security probes (needs running stack)
#   bash scripts/predeploy/predeploy.sh --assets V <url>  # also verify shipped APK
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"
fail=0
run() { if bash "$1" $2; then echo "✓ $1"; else echo "✗ $1"; fail=1; fi; }

bash scripts/predeploy/secret-scan.sh || fail=1
bash scripts/predeploy/nginx-mime-check.sh || fail=1
bash scripts/predeploy/nginx-admin-isolation-check.sh || fail=1
bash scripts/predeploy/ota-workflow-check.sh || fail=1

echo "—— frontend gates ——"
pnpm --filter @gp/ui test 2>&1 | tail -n 3 || fail=1
pnpm --filter @gp/web test 2>&1 | tail -n 3 || fail=1
pnpm --filter @gp/admin test 2>&1 | tail -n 3 || fail=1
pnpm --filter @gp/web build 2>&1 | tail -n 3 || fail=1
pnpm --filter @gp/admin build 2>&1 | tail -n 3 || fail=1

if [ "${1:-}" = "--stack" ]; then
  GATEWAY_URL="${GATEWAY_URL:-http://localhost:8080}" bash scripts/predeploy/security-probes.sh || fail=1
fi
if [ "${1:-}" = "--assets" ]; then
  bash scripts/predeploy/assets-check.sh "$2" "$3" || fail=1
fi

echo ""
echo "predeploy: $([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
