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
needle = '"127.0.0.1:5432:5432"'
if needle not in text:
    raise SystemExit("no loopback port binding found to mutate")
path.write_text(text.replace(needle, '"0.0.0.0:5432:5432"', 1))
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

# The gate must also require a *required* image tag. A `:-latest` fallback
# silently resolves to a mutable image even though it mentions GP_IMAGE_TAG.
cp infra/docker-compose.prod.yml "$tmp/tag.yml"
python3 - "$tmp/tag.yml" <<'PY'
import pathlib
import sys

path = pathlib.Path(sys.argv[1])
text = path.read_text()
required = '${GP_IMAGE_TAG:?set GP_IMAGE_TAG in .env.production}'
if required not in text:
    raise SystemExit("no required image tag found to mutate")
path.write_text(text.replace(required, '${GP_IMAGE_TAG:-latest}', 1))
PY

set +e
output="$(PROD_COMPOSE_FILE="$tmp/tag.yml" bash scripts/stack-check.sh 2>&1)"
status=$?
set -e

if [ "$status" -eq 0 ]; then
  echo "stack-check gate regression FAILED: a mutable :latest image was accepted"
  printf '%s\n' "$output"
  exit 1
fi
if ! printf '%s\n' "$output" | grep -q "not tag-driven"; then
  echo "stack-check gate regression FAILED: rejected for an unexpected reason"
  printf '%s\n' "$output"
  exit 1
fi

echo "stack-check gate regression passed: mutable image tag rejected"
