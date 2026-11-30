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

# Generated Compose files must not carry usable credentials, even "local" ones.
# The generator's generic string fallback emits 32 L's, which satisfies the
# schemas' min(16) and is therefore a real (publicly known) credential. Both
# the local stack and the production companion are generated from the same
# graph, so a generator regression can put one in either file. They may only
# reference the operator's environment (see .env.example).
if grep -nE 'gp_dev_password|local-(admin|access|refresh|internal-service|otp)-secret|LLLLLLLLLLLLLLLL' infra/docker-compose.stack.yml infra/docker-compose.prod.yml 2>/dev/null; then
  echo "FAIL: hardcoded credential in a generated Compose file"
  fail=1
else
  echo "PASS: generated Compose files contain no hardcoded credentials"
fi

# No tracked source/config file may contain a high-confidence secret assignment.
# .env.example is a template and is intentionally excluded.
# test/ota-publish.test.ts pins AWS's published SigV4 reference vector, whose
# access key deliberately has the AKIA shape. It is documentation, not a
# credential; every other test file remains in scope.
SECRET_PATTERN='(AKIA[0-9A-Z]{16}|ghp_[A-Za-z0-9]{36}|github_pat_[A-Za-z0-9_]{40,}|sk-[A-Za-z0-9]{32,}|xox[baprs]-[A-Za-z0-9-]{10,}|AIza[0-9A-Za-z_-]{35}|-----BEGIN (RSA |EC |OPENSSH |PGP )?PRIVATE KEY-----)'
SECRET_EXCLUDES=(':!*.lock' ':!pnpm-lock.yaml' ':!*.md' ':!*.example' ':!**/testdata/**' ':!test/ota-publish.test.ts')
# -l names the file, never the credential itself. HEAD alone misses a staged or
# uncommitted edit to a tracked file, which is exactly what a local predeploy
# gate must catch -- deployment happens from the working tree, not HEAD.
check "no high-confidence secrets at HEAD" \
  git grep -q -I -l -E -e "$SECRET_PATTERN" HEAD -- "${SECRET_EXCLUDES[@]}"
check "no high-confidence secrets in tracked working tree" \
  git grep -q -I -l -E -e "$SECRET_PATTERN" -- "${SECRET_EXCLUDES[@]}"
check "no high-confidence secrets in the index" \
  git grep -q -I -l --cached -E -e "$SECRET_PATTERN" -- "${SECRET_EXCLUDES[@]}"

echo "secret-scan: $([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
