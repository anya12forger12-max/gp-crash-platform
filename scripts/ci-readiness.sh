#!/usr/bin/env bash
# ci-readiness.sh — release gates that must hold before any deploy can run.
#
# Runs the deploy preflight, parses every workflow as YAML, rejects placeholder
# secrets in the production-capable deploy workflow, and rejects private-key
# material in tracked files. Nothing here needs a secret value.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

fail=0
pass() { printf 'PASS: %s\n' "$1"; }
bad() { printf 'FAIL: %s\n' "$1" >&2; fail=1; }

printf '%s\n' '--- deploy preflight ---'
if bash scripts/deploy-readiness.sh; then
  pass 'deploy-readiness.sh'
else
  bad 'deploy-readiness.sh'
fi

# ---------------------------------------------------------------------------
# YAML: prefer PyYAML, then Ruby's stdlib YAML, then a shape-only grep fallback.
# A workflow that is not parseable cannot be reviewed or deployed safely.
# ---------------------------------------------------------------------------
printf '%s\n' '--- workflow syntax ---'
yaml_files=(.github/workflows/*.yml)
if python3 -c 'import yaml' >/dev/null 2>&1; then
  for file in "${yaml_files[@]}"; do
    if python3 - "$file" <<'PY'
import sys
import yaml

with open(sys.argv[1], encoding='utf-8') as fh:
    yaml.safe_load(fh)
PY
    then
      pass "YAML parses: $file"
    else
      bad "YAML does not parse: $file"
    fi
  done
elif command -v ruby >/dev/null 2>&1; then
  for file in "${yaml_files[@]}"; do
    if ruby -ryaml -e 'YAML.load_file(ARGV[0], aliases: true)' "$file" >/dev/null 2>&1; then
      pass "YAML parses: $file"
    else
      bad "YAML does not parse: $file"
    fi
  done
else
  printf 'NOTE: no YAML parser available; using shape-only fallback\n'
  for file in "${yaml_files[@]}"; do
    if grep -q '^name:' "$file" && grep -q '^jobs:' "$file" && ! grep -q $'\t' "$file"; then
      pass "workflow shape looks valid: $file"
    else
      bad "workflow shape looks invalid: $file"
    fi
  done
fi

# ---------------------------------------------------------------------------
# The browser E2E suite is demo-mode only, but it still has to run in CI: a
# suite that exists locally and is never executed cannot catch a broken route.
# ---------------------------------------------------------------------------
printf '%s\n' '--- browser E2E gate ---'
ci_workflow='.github/workflows/ci.yml'
if [ -f "$ci_workflow" ] &&
   grep -Eq '^[[:space:]]*e2e:' "$ci_workflow" &&
   grep -Fq 'playwright install' "$ci_workflow" &&
   grep -Fq 'pnpm exec playwright test' "$ci_workflow"; then
  pass 'CI installs a browser and runs the Playwright demo E2E suite'
else
  bad 'CI does not run the Playwright demo E2E suite'
fi

# ---------------------------------------------------------------------------
# Placeholder secrets: the deploy workflow covers both staging and production,
# so it must never ship a fake credential. Only code lines are scanned; the
# setup instructions in comments are allowed to name the secrets.
# ---------------------------------------------------------------------------
printf '%s\n' '--- OTA release wiring ---'
if bash scripts/predeploy/ota-workflow-check.sh; then
  pass 'ota-workflow-check.sh'
else
  bad 'ota-workflow-check.sh'
fi

printf '%s\n' '--- production secret hygiene ---'
deploy_workflow='.github/workflows/deploy.yml'
if [ -f "$deploy_workflow" ]; then
  placeholders="$(grep -niE -e 'secrets\.[A-Za-z0-9_]*(PLACEHOLDER|EXAMPLE|CHANGEME|DUMMY|TODO|FIXME)' \
    -e '(changeme|replace[-_]?me|your[-_]?(secret|key|host|token)|xxxxxx|insert[-_]?(key|secret))' \
    "$deploy_workflow" | grep -vE '^[[:space:]]*[0-9]+:[[:space:]]*#' || true)"
  if [ -n "$placeholders" ]; then
    printf '%s\n' "$placeholders" >&2
    bad 'deploy workflow contains a placeholder secret'
  else
    pass 'no placeholder secrets in deploy workflow'
  fi
  if grep -qE 'environment:|name:.*(staging|production)' "$deploy_workflow"; then
    pass 'staging/production environments are declared'
  else
    bad 'deploy workflow does not declare staging/production environments'
  fi
else
  bad "deploy workflow is missing: $deploy_workflow"
fi

# ---------------------------------------------------------------------------
# Private keys: same high-signal header used by scripts/predeploy/secret-scan.sh
# and the ci.yml secrets job, over tracked files only.
# ---------------------------------------------------------------------------
printf '%s\n' '--- tracked private keys ---'
if git grep -nIE -e '-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----' -- . >/dev/null 2>&1; then
  git grep -nIE -e '-----BEGIN (RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----' -- . | head -5 >&2
  bad 'a private key header is present in a tracked file'
else
  pass 'no private key headers in tracked files'
fi

printf 'ci-readiness: %s\n' "$([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
