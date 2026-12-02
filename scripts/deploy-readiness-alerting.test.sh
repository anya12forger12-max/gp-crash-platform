#!/usr/bin/env bash
# Regression test for the monitoring preflight. A Prometheus rule file is not
# monitoring readiness if no Alertmanager route/receiver can deliver the alert.
# Only temporary config paths are used; no receiver credentials are stored here.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

cat > "$tmp/prometheus.yml" <<'YAML'
alerting:
  alertmanagers:
    - static_configs:
        - targets: ["alertmanager:9093"]
YAML

mkdir -p "$tmp/alertmanager"
cat > "$tmp/alertmanager/alertmanager.yml" <<'YAML'
route:
  receiver: evidence-only
receivers:
  - name: evidence-only
    webhook_configs:
      - url: http://example.invalid/evidence
YAML

# Positive case: the gate must recognise a wired route and receiver. The
# overall script can still fail on the deliberately absent runtime env vars;
# this test only inspects the alerting verdict.
set +e
wired_output="$(
  GP_VERIFY_RUNTIME_ENV=1 \
  GP_PROMETHEUS_CONFIG="$tmp/prometheus.yml" \
  GP_ALERTMANAGER_CONFIG="$tmp/alertmanager/alertmanager.yml" \
  bash scripts/deploy-readiness.sh 2>&1
)"
set -e
if ! printf '%s\n' "$wired_output" | grep -q 'PASS: Prometheus alerting is wired to an Alertmanager route and receiver'; then
  echo "alerting gate regression FAILED: a wired receiver was not accepted"
  printf '%s\n' "$wired_output"
  exit 1
fi

# Negative case: the repository's Prometheus config has candidate rules but no
# alerting block, and there is no Alertmanager config. Both the plain CI gate
# and the runtime deploy preflight must refuse to call that ready instead of
# passing on config-directory presence.
set +e
unwired_output="$(bash scripts/deploy-readiness.sh 2>&1)"
unwired_status=$?
runtime_output="$(GP_VERIFY_RUNTIME_ENV=1 bash scripts/deploy-readiness.sh 2>&1)"
runtime_status=$?
set -e
if ! printf '%s\n' "$unwired_output" | grep -q 'FAIL: Prometheus alerting is not wired'; then
  echo "alerting gate regression FAILED: CI gate accepted missing alert delivery"
  printf '%s\n' "$unwired_output"
  exit 1
fi
if ! printf '%s\n' "$runtime_output" | grep -q 'FAIL: Prometheus alerting is not wired'; then
  echo "alerting gate regression FAILED: deploy preflight accepted missing alert delivery"
  printf '%s\n' "$runtime_output"
  exit 1
fi
if [ "$unwired_status" -eq 0 ] || [ "$runtime_status" -eq 0 ]; then
  echo "alerting gate regression FAILED: readiness exited 0 without alert delivery"
  exit 1
fi
if printf '%s\n' "$unwired_output" | grep -q 'NOTE: monitoring config exists but alert delivery is not configured'; then
  echo "alerting gate regression FAILED: the alerting gap was downgraded to a note"
  exit 1
fi

echo "alerting gate regression passed: wired receiver accepted, unwired gates refused"
