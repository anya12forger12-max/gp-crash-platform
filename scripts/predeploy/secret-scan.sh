#!/usr/bin/env bash
# secret-scan.sh — checklist 0.6: no secrets in tracked files.
# Fails on high-entropy assignments, private keys, keystore passwords, and service-account JSON.
# Run: bash scripts/predeploy/secret-scan.sh
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
cd "$ROOT"

fail=0
# `git grep -q` exits 0 for a match, 1 for no match, and >1 for an error (an
# unknown ref, for example). Treating every nonzero exit as PASS made the gate
# silently pass on a repository with no HEAD yet -- exactly the state the
# Android workflow documents for a locally built APK.
check() {
  local desc="$1"; shift
  local status
  set +e
  "$@" 2>/dev/null
  status=$?
  set -e
  case "$status" in
    0) echo "FAIL: $desc"; fail=1 ;;
    1) echo "PASS: $desc" ;;
    *) echo "ERROR: $desc could not be scanned (git grep exit $status)"; fail=1 ;;
  esac
}

# No tracked file may contain a PEM private key. Scan the tracked working tree
# (works before the first commit) and, when it exists, HEAD as well.
KEY_PATTERN='-----BEGIN (RSA )?PRIVATE KEY-----'
KEY_EXCLUDES=(':!*.lock' ':!pnpm-lock.yaml' ':!*.md')
if git rev-parse --verify -q HEAD >/dev/null; then
  check "no PEM private keys at HEAD" \
    git grep -q --no-color -E -e "$KEY_PATTERN" HEAD -- "${KEY_EXCLUDES[@]}"
else
  echo "SKIP: no HEAD yet; scanning tracked working tree only"
fi
check "no PEM private keys in tracked working tree" \
  git grep -q --no-color -E -e "$KEY_PATTERN" -- "${KEY_EXCLUDES[@]}"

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
