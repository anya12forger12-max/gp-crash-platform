#!/usr/bin/env bash
# Regression test for the production-compose safety gate. The deploy alignment
# commit accidentally nested the port/secret checks under an unrelated `if`,
# so an exposed port passed CI. Mutate only a temporary copy and assert the
# gate rejects it.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cp infra/docker-compose.prod.yml "$tmp/prod.yml"
python3 - "$tmp/prod.yml" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
text = path.read_text()
needle = "- 127.0.0.1:"
if needle not in text:
    raise SystemExit("no loopback port binding found to mutate")
path.write_text(text.replace(needle, "- 0.0.0.0:", 1))
PY

set +e
output="$(PROD_COMPOSE_FILE="$tmp/prod.yml" bash scripts/stack-check.sh 2>&1)"
status=$?
set -e

if [ "$status" -eq 0 ]; then
  echo "stack-check gate regression FAILED: an exposed production port was accepted"
  printf '%s\n' "$output"
  exit 1
fi
if ! printf '%s\n' "$output" | grep -q "not bound to loopback"; then
  echo "stack-check gate regression FAILED: rejected for an unexpected reason"
  printf '%s\n' "$output"
  exit 1
fi

echo "stack-check gate regression passed: exposed production port rejected"

# The generated local stack also runs auth with NODE_ENV=production. Hardcoded
# console OTP delivery there makes auth exit during schema validation, so the
# webhook mode and URL must come from the operator (as in docker-compose.prod).
stack_auth_block="$(python3 - <<'PY'
import pathlib, re
text = pathlib.Path("infra/docker-compose.stack.yml").read_text()
match = re.search(r'^  auth:\n(?:(?:    |      ).*\n|\n)*', text, re.MULTILINE)
if not match:
  raise SystemExit("auth service not found in stack compose")
print(match.group(0))
PY
)"
if ! printf '%s\n' "$stack_auth_block" | grep -q 'OTP_DELIVERY_MODE: "${OTP_DELIVERY_MODE:?required}"'; then
  echo "stack auth regression FAILED: OTP delivery mode is not operator-provided"
  exit 1
fi
if ! printf '%s\n' "$stack_auth_block" | grep -q 'OTP_DELIVERY_URL: "${OTP_DELIVERY_URL:?required}"'; then
  echo "stack auth regression FAILED: OTP delivery URL is not operator-provided"
  exit 1
fi
if printf '%s\n' "$stack_auth_block" | grep -q 'OTP_DELIVERY_MODE: "console"'; then
  echo "stack auth regression FAILED: production auth still hardcodes console OTP delivery"
  exit 1
fi
echo "stack auth regression passed: production OTP delivery is operator-provided"
