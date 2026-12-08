#!/usr/bin/env bash
# deploy-readiness.sh — preflight for the tag/SHA-based VPS deployment.
#
# This gate checks deploy *configuration*, never deploy *values*: it verifies
# that the required env var names are declared by the workflow (and, when
# GP_VERIFY_RUNTIME_ENV=1, present in this process) without printing a single
# secret. It also checks that the artefacts a release needs actually exist and
# that the deploy path is an immutable tag/SHA, not a developer working tree.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

workflow='.github/workflows/deploy.yml'
required_names=(GP_SSH_KEY GP_HOST GP_USER GP_APP_DIR GP_IMAGE_TAG GP_RELEASE_ID)
secret_names=(GP_SSH_KEY GP_HOST GP_USER GP_APP_DIR)
registry_names=(GP_REGISTRY GP_REGISTRY_USER GP_REGISTRY_TOKEN)
fail=0

pass() { printf 'PASS: %s\n' "$1"; }
bad() { printf 'FAIL: %s\n' "$1" >&2; fail=1; }

# ---------------------------------------------------------------------------
# 1. Required env var NAMES, not values.
# ---------------------------------------------------------------------------
if [ ! -f "$workflow" ]; then
  bad "deploy workflow is missing: $workflow"
else
  for name in "${required_names[@]}"; do
    if grep -Fq "$name" "$workflow"; then
      pass "deploy workflow declares $name"
    else
      bad "deploy workflow never mentions $name"
    fi
  done

  for name in "${secret_names[@]}"; do
    if grep -Fq "secrets.$name" "$workflow"; then
      pass "deploy workflow reads secret name $name"
    else
      bad "deploy workflow does not read secret $name (add it to the job env)"
    fi
  done

  # GHCR is the default registry assumption in 09_DEPLOYMENT.md; a private
  # registry needs the same three names on the VPS. Document them even when a
  # public registry is used so enabling GHCR is a settings change, not a code
  # change.
  for name in "${registry_names[@]}"; do
    if grep -Fq "secrets.$name" "$workflow"; then
      pass "deploy workflow documents registry name $name"
    else
      bad "deploy workflow does not document registry name $name"
    fi
  done

  if grep -Fq 'packages: write' "$workflow"; then
    pass 'workflow requests packages: write to publish its images'
  else
    bad 'workflow is missing packages: write permission (it builds and pushes images)'
  fi
  if grep -Fq 'docker buildx build' "$workflow" && grep -Fq -- '--push' "$workflow"; then
    pass 'workflow builds and pushes images before deploy'
  else
    bad 'workflow has no image build/push step but the deploy pulls published tags'
  fi
  # A workflow_run trigger already carries CI's conclusion, but workflow_dispatch
  # could otherwise deploy any tag/SHA straight to a protected environment.
  if grep -Fq 'actions: read' "$workflow" &&
     grep -Fq 'Verify CI success for the deploy ref' "$workflow" &&
     grep -Fq 'gh api' "$workflow"; then
    pass 'deploy verifies a successful CI run for the exact ref'
  else
    bad 'deploy workflow has no CI-success gate for manually dispatched refs'
  fi
fi

# When running inside the deploy job (not the read-only CI readiness job), also
# require the runtime variables to be declared. `${!name+x}` inspects presence
# only; values are never expanded into output.
if [ "${GP_VERIFY_RUNTIME_ENV:-0}" = '1' ]; then
  for name in "${secret_names[@]}"; do
    if [ -n "${!name+x}" ] && [ -n "${!name}" ]; then
      pass "runtime environment declares $name (value not shown)"
    else
      bad "runtime environment is missing $name (value not shown)"
    fi
  done
  case "${GP_REGISTRY:-}" in
    ghcr.io/*)
      for name in GP_REGISTRY_USER GP_REGISTRY_TOKEN; do
        if [ -n "${!name+x}" ] && [ -n "${!name}" ]; then
          pass "GHCR environment declares $name (value not shown)"
        else
          bad "GHCR is in use but $name is unset (value not shown)"
        fi
      done
      ;;
    *) pass 'registry is not GHCR; GHCR credentials not required' ;;
  esac
else
  printf 'SKIP: runtime secret values (checked in the deploy job, never here)\n'
fi

# ---------------------------------------------------------------------------
# 2. Compose files exist and look like compose files.
# ---------------------------------------------------------------------------
# infra/docker-compose.prod.yml is the deployment source of truth; the
# generated stack file is for local work and is intentionally not deployed.
for compose in infra/docker-compose.prod.yml infra/docker-compose.yml; do
  if [ -r "$compose" ] && grep -q '^services:' "$compose"; then
    pass "compose file readable: $compose"
  else
    bad "compose file missing or not compose-shaped: $compose"
  fi
done
if [ -r infra/docker-compose.monitoring.yml ]; then
  pass 'monitoring overlay compose is available'
else
  bad 'monitoring overlay compose is missing: infra/docker-compose.monitoring.yml'
fi

# ---------------------------------------------------------------------------
# 3. Every migration file parses. .cjs uses node --check when available (CI has
#    Node 20); the Python structural fallback is only for operator machines.
#    .sql files get a lightweight lexical check: a statement and balanced
#    quotes/parens after comments are removed. Actual execution is covered by
#    the migrations job in ci.yml.
# ---------------------------------------------------------------------------
shopt -s nullglob
migrations=(services/*/migrations/*)
migration_count=0
parse_fail=0
structural_fallback=0
for file in "${migrations[@]}"; do
  case "$file" in
    *.cjs)
      if command -v node >/dev/null 2>&1; then
        if node --check "$file" >/dev/null 2>&1; then
          migration_count=$((migration_count + 1))
        else
          bad "migration does not parse: $file"
          parse_fail=1
        fi
      elif python3 - "$file" <<'PY'
import sys

path = sys.argv[1]
text = open(path, encoding='utf-8').read()
stack = []
quote = None
i = 0
while i < len(text):
    c = text[i]
    if quote:
        if c == '\\':
            i += 2
            continue
        if c == quote:
            quote = None
    elif text.startswith('//', i):
        i = text.find('\n', i)
        if i < 0:
            break
        continue
    elif text.startswith('/*', i):
        end = text.find('*/', i + 2)
        i = len(text) if end < 0 else end + 2
        continue
    elif c in ('"', "'", '`'):
        quote = c
    elif c in '({[':
        stack.append(c)
    elif c in ')}]':
        pairs = {')': '(', '}': '{', ']': '['}
        if not stack or stack.pop() != pairs[c]:
            sys.exit(1)
    i += 1
sys.exit(1 if quote or stack else 0)
PY
      then
        migration_count=$((migration_count + 1))
        structural_fallback=$((structural_fallback + 1))
      else
        bad "migration has unbalanced delimiters: $file (node unavailable)"
        parse_fail=1
      fi
      ;;
    *.sql)
      if python3 - "$file" <<'PY'
import re
import sys

path = sys.argv[1]
text = open(path, encoding='utf-8').read()
text = re.sub(r'/\*.*?\*/', '', text, flags=re.S)
text = re.sub(r'--[^\n]*', '', text)
if not re.search(r'\b(CREATE|ALTER|DROP|INSERT|UPDATE|DELETE|SELECT|COMMENT|DO|GRANT|REVOKE)\b', text, re.I):
    sys.exit(1)
depth = 0
quote = False
i = 0
while i < len(text):
    c = text[i]
    if quote:
        if c == "'":
            if i + 1 < len(text) and text[i + 1] == "'":
                i += 2
                continue
            quote = False
    elif c == "'":
        quote = True
    elif c == '(':
        depth += 1
    elif c == ')':
        depth -= 1
        if depth < 0:
            sys.exit(1)
    i += 1
sys.exit(1 if quote or depth else 0)
PY
      then
        migration_count=$((migration_count + 1))
      else
        bad "migration has unbalanced SQL or no statement: $file"
        parse_fail=1
      fi
      ;;
    *) ;;
  esac
done
if [ "$structural_fallback" -gt 0 ]; then
  printf 'NOTE: node unavailable; structural check used for %s .cjs migrations\n' "$structural_fallback"
fi
if [ "$migration_count" -eq 0 ] && [ "$parse_fail" -eq 0 ]; then
  bad 'no migration files found under services/*/migrations'
else
  pass "$migration_count migration files parse"
fi

# ---------------------------------------------------------------------------
# 4. Backup script and monitoring configuration exist.
# ---------------------------------------------------------------------------
if [ -r scripts/backup-db.sh ]; then
  pass 'backup script exists: scripts/backup-db.sh'
else
  bad 'backup script missing: scripts/backup-db.sh'
fi

monitoring_found=0
for candidate in \
  "${GP_MONITORING_CONFIG:-}" \
  infra/monitoring \
  infra/prometheus \
  infra/grafana \
  infra/observability \
  infra/alertmanager \
  infra/docker-compose.monitoring.yml \
  infra/docker-compose.observability.yml \
  monitoring; do
  if [ -n "$candidate" ] && [ -e "$candidate" ]; then
    monitoring_found=1
  fi
done
if grep -qiE 'prometheus|grafana|alertmanager|uptime.?kuma' infra/docker-compose.stack.yml 2>/dev/null; then
  monitoring_found=1
fi
if [ "$monitoring_found" -eq 1 ]; then
  pass 'monitoring collection configuration exists'
else
  bad 'no monitoring config found (expected infra/monitoring/, infra/prometheus/, infra/grafana/, an observability compose file, monitoring services in the stack, or GP_MONITORING_CONFIG)'
fi

# Collecting metrics and loading candidate rules is not the same as delivering
# an alert. Prometheus must point at an Alertmanager, and Alertmanager must have
# a route plus at least one named receiver integration. The CI readiness job
# only reports the gap; the deploy preflight refuses to call the stack ready
# until delivery is wired. Paths are overridable so operators can keep receiver
# credentials outside the repository (names only are checked, never values).
prom_config="${GP_PROMETHEUS_CONFIG:-infra/prometheus/prometheus.yml}"
alertmanager_config="${GP_ALERTMANAGER_CONFIG:-infra/alertmanager/alertmanager.yml}"
prom_alerting=0
if [ -r "$prom_config" ] &&
   grep -qE '^[[:space:]]*alerting:' "$prom_config" &&
   grep -qE '^[[:space:]]*alertmanagers:' "$prom_config"; then
  prom_alerting=1
fi
alertmanager_receiver=0
if [ "$prom_alerting" -eq 1 ] && [ -r "$alertmanager_config" ] &&
   grep -qE '^[[:space:]]*route:' "$alertmanager_config" &&
   grep -qE '^[[:space:]]*receivers:' "$alertmanager_config" &&
   grep -qE '^[[:space:]]*-[[:space:]]*name:' "$alertmanager_config" &&
   grep -qE '^[[:space:]]+(webhook_configs|email_configs|slack_configs|pagerduty_configs|opsgenie_configs|wechat_configs|telegram_configs|discord_configs):' "$alertmanager_config"; then
  alertmanager_receiver=1
fi
if [ "$alertmanager_receiver" -eq 1 ]; then
  pass 'Prometheus alerting is wired to an Alertmanager route and receiver'
else
  # This is a release gate, not a metric-presence check. A candidate rule file
  # with no route/receiver must fail in CI as well as on the deploy host:
  # otherwise a readiness PASS would claim monitoring that cannot deliver.
  bad 'Prometheus alerting is not wired to an Alertmanager route/receiver (candidate metrics/alerts are not live monitoring)'
fi

# Every image named by the production compose file must have a Dockerfile.
# The three app images used to be assumed to come from an external pipeline.
for app in web admin landing; do
  if [ -r "apps/$app/Dockerfile" ]; then
    pass "app image has a Dockerfile: apps/$app"
    if grep -q '^patchedDependencies:' pnpm-lock.yaml &&
       grep -q 'pnpm install --frozen-lockfile' "apps/$app/Dockerfile" &&
       ! grep -qE '^COPY patches( |$)' "apps/$app/Dockerfile"; then
      bad "apps/$app/Dockerfile installs patched dependencies without COPYing patches/"
    fi
  else
    bad "compose publishes an $app image but apps/$app/Dockerfile is missing"
  fi
done

# Host-side backup tools must not be handed an in-network-only hostname.
if grep -Fq 'GP_DB_ADMIN_URL' .env.production.example &&
   grep -Fq '127.0.0.1:5432:5432' infra/docker-compose.prod.yml; then
  pass 'host-side database access is an explicit loopback URL'
else
  bad 'backup/restore has no reachable GP_DB_ADMIN_URL or loopback port binding'
fi

# A whole private range was previously treated as an admin allowlist. Require
# the operator snippet to stay narrow and end with deny all.
if [ -r infra/nginx/admin-allowlist.conf ] &&
   ! grep -Eq '^[[:space:]]*allow[[:space:]]+(0\.0\.0\.0/0|10\.0\.0\.0/8|172\.(1[6-9]|2[0-9]|3[01])\.[0-9]+\.[0-9]+/16)' infra/nginx/admin-allowlist.conf &&
   grep -Eq '^[[:space:]]*deny[[:space:]]+all;' infra/nginx/admin-allowlist.conf; then
  pass 'admin allowlist is operator-provided and ends with deny all'
else
  bad 'admin allowlist is missing, too broad, or does not deny by default'
fi
if bash scripts/predeploy/nginx-admin-isolation-check.sh; then
  pass 'admin API is not proxied from a public nginx host'
else
  bad 'admin API isolation check failed'
fi

# ---------------------------------------------------------------------------
# 5. The deploy source is a tag/SHA, never the working tree.
# ---------------------------------------------------------------------------
if [ -f "$workflow" ]; then
  if grep -Eq 'github\.sha|inputs\.tag' "$workflow" && grep -Fq 'ref:' "$workflow"; then
    pass 'checkout is pinned to a commit/tag, not the working tree'
  else
    bad 'deploy checkout is not pinned to a commit/tag'
  fi
  if grep -Eq 'image: .*:latest|:latest[[:space:]]*$' "$workflow" >/dev/null 2>&1; then
    bad 'deploy workflow references a mutable :latest image'
  else
    pass 'deploy workflow does not deploy :latest'
  fi
  if grep -Fq 'scp -r' "$workflow"; then
    bad 'deploy workflow copies a working tree with scp -r'
  else
    pass 'deploy workflow does not scp a working tree'
  fi
fi

if [ -r scripts/deploy.sh ]; then
  if grep -Fq 'GP_IMAGE_TAG' scripts/deploy.sh && ! grep -Fq ':latest' scripts/deploy.sh; then
    pass 'deploy.sh selects images by GP_IMAGE_TAG'
  else
    bad 'deploy.sh does not select images by an immutable GP_IMAGE_TAG'
  fi
  # deploy.sh receives the tag through the environment; it never discovers a
  # version from a local checkout.
  if grep -Eq '(^|[^[:alnum:]_])git[[:space:]]' scripts/deploy.sh; then
    bad 'deploy.sh derives the release from a local working tree'
  else
    pass 'deploy.sh does not inspect a working tree'
  fi
fi

printf 'deploy-readiness: %s\n' "$([ "$fail" -eq 0 ] && echo PASS || echo FAIL)"
exit "$fail"
