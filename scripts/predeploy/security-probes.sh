#!/usr/bin/env bash
# security-probes.sh — checklist 5.1/5.2: unauthenticated + cross-user probes.
# With a running stack (gateway on GATEWAY_URL), verifies:
#   * GET /v1/wallet/balance without token -> 401 (not 404/500)
#   * GET /v1/history/bets without token -> 401
#   * GET /v1/vip/status without token -> 401
# Run: GATEWAY_URL=http://localhost:8080 bash scripts/predeploy/security-probes.sh
set -euo pipefail
GATEWAY_URL="${GATEWAY_URL:-http://localhost:8080}"
fail=0
probe() {
  local path="$1"
  local code
  code="$(curl -s -o /dev/null -w '%{http_code}' "$GATEWAY_URL$path" || true)"
  if [ "$code" = "401" ]; then echo "PASS: $path -> 401"; else echo "FAIL: $path -> $code (expected 401)"; fail=1; fi
}
probe "/v1/wallet/balance"
probe "/v1/history/bets"
probe "/v1/vip/status"
probe "/v1/payments"
probe "/v1/support/tickets"
echo "security-probes: $([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
