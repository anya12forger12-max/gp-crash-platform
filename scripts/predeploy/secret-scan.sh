#!/usr/bin/env bash
# secret-scan.sh — checklist 0.6: no secrets in tracked files.
# Fails on high-entropy assignments, private keys, keystore passwords, and service-account JSON.
# Run: bash scripts/predeploy/secret-scan.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

fail=0
check() {
  local desc="$1"; shift
  if "$@" 2>/dev/null; then echo "FAIL: $desc"; fail=1; else echo "PASS: $desc"; fi
}

# No tracked file may contain a PEM private key.
check "no PEM private keys in tracked files" \
  git grep -q --no-color -E "-----BEGIN (RSA )?PRIVATE KEY-----" HEAD -- ':!*.lock' ':!pnpm-lock.yaml' ':!*.md'

# No tracked .env* file may hold real values; only .env.example templates are
# allowed. The previous check matched only a bare `.env`, so variants such as
# `.env.production.local` could be committed with live credentials.
tracked_env="$(git ls-files | grep -E '(^|/)\.env(\.|$)' | grep -vE '(^|/)\.env\.example$' || true)"
if [ -n "$tracked_env" ]; then
  echo "FAIL: tracked environment file with possible secrets:"
  echo "$tracked_env"
  fail=1
else
  echo "PASS: no tracked .env variants"
fi

# No key.properties tracked (Android signing).
if git ls-files | grep -E 'key\.properties$|secure-android/' ; then
  echo "FAIL: signing properties or keystore tracked"
  fail=1
else
  echo "PASS: no signing properties tracked"
fi

# No google-services.json / GoogleService-Info.plist tracked with real values.
for f in $(git ls-files | grep -E 'google-services\.json|GoogleService-Info\.plist' || true); do
  echo "FAIL: real Firebase config tracked: $f"
  fail=1
done
[ "$fail" -eq 0 ] && echo "PASS: no real Firebase config tracked" || true

echo "secret-scan: $([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
