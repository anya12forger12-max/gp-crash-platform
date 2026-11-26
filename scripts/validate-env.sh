#!/usr/bin/env bash
# Thin wrapper so CI and operators can call the validator with bash.
# All validation logic lives in scripts/validate-env.mjs (zero dependencies).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
exec node "$ROOT/scripts/validate-env.mjs" "$@"
