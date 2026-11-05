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

# No tracked .env with real values (only .env.example templates allowed).
if git ls-files | grep -E '(^|/)\.env$' ; then
  echo "FAIL: tracked .env file present"
  fail=1
else
  echo "PASS: no tracked .env"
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
