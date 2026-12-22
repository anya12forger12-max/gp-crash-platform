#!/usr/bin/env bash
# Every service must be exercised by the integration suite.
#
# The claim "every repository has been executed by a real database / Redis / a real
# client" is only worth anything if it stays true, and a claim in a changelog is not
# a check. This asserts it directly: each service must be imported by at least one
# file under tests/integration/.
#
# The failure mode it guards against is specific and has already happened here. The
# suite grew one file at a time, and a reader counting files would reasonably
# conclude that wallet, responsible-gaming, rewards and tournaments had no coverage --
# when in fact they are covered cross-service, by money-path, protection-path and
# gateway-chain. Filename-based reasoning gives the wrong answer here, and the
# honest fix is to check what the tests actually import.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail=0
count=0
for dir in services/*/; do
  svc="$(basename "$dir")"
  count=$((count + 1))
  # match the service's own src, so a same-named package elsewhere cannot satisfy it
  if ! grep -rlq -- "services/${svc}/src" tests/integration/ 2>/dev/null; then
    printf '  %-20s not exercised by any integration test\n' "$svc"
    fail=1
  fi
done

# and the suite itself must not be empty, or "everything passes" means nothing
files="$(find tests/integration -name '*.test.ts' | wc -l | tr -d ' ')"
if [ "$files" -lt 1 ]; then
  echo "integration-coverage check FAILED: no test files under tests/integration/"
  exit 1
fi

if [ "$fail" -ne 0 ]; then
  echo "integration-coverage check FAILED: every service must be exercised by tests/integration/"
  exit 1
fi
printf 'integration-coverage check passed (%d services exercised by %d test files)\n' "$count" "$files"
