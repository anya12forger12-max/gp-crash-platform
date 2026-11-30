#!/usr/bin/env bash
# Regression gate for the local production-like launcher.
#
# The launcher used to carry live secrets, 1 ms admin/session windows and
# placeholder webhook secrets in a world-readable file. This checks the tracked
# template (and the live file when present) without needing the runtime itself.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
EXAMPLE="$ROOT/ops/gp-launch-audit-runtime.sh.example"
LIVE=/home/anya/gp-launch-audit-runtime.sh
ENV_EXAMPLE="$ROOT/ops/gp-runtime-secrets.env.example"
CONFIGURE="$ROOT/ops/gp-configure-payment.sh"
START_RUNTIME="$ROOT/ops/gp-start-runtime.sh"
GATEWAY_WATCHDOG="$ROOT/ops/gp-gateway-watchdog.sh"
SERVICES_WATCHDOG="$ROOT/ops/gp-services-watchdog.sh"
UNIT="$ROOT/ops/systemd/gp-runtime.service"
STALE_ADMINS="$ROOT/ops/gp-disable-stale-admins.mjs"
SECRET_KEYS=(
  ADMIN_JWT_SECRET JWT_ACCESS_SECRET JWT_REFRESH_SECRET OTP_HASH_KEY
  SERVICE_TOKEN SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD
  CRYPTO_WEBHOOK_SECRET FIAT_WEBHOOK_SECRET
)

fail=0
check_launcher() {
  local file="$1"
  if [ ! -f "$file" ]; then
    printf '  %s MISSING\n' "$file"
    fail=1
    return
  fi
  grep -q 'set -euo pipefail' "$file" || {
    printf '  %s does not use strict shell mode\n' "$file"; fail=1;
  }
  local key pattern=''
  for key in "${SECRET_KEYS[@]}"; do
    pattern="$pattern${pattern:+|}${key}='"
  done
  if grep -Eq "$pattern" "$file"; then
    printf '  %s still contains inline secret values\n' "$file"
    fail=1
  fi
  grep -q "ADMIN_JWT_TTL_MS='900000'" "$file" || {
    printf '  %s does not restore the 15-minute admin TTL\n' "$file"; fail=1;
  }
  if grep -Eq "(RATELIMIT|GAMEPLAY_RATE_LIMIT)_WINDOW_MS='1'" "$file"; then
    printf '  %s still has a 1 ms rate-limit window\n' "$file"
    fail=1
  fi
  grep -q "RESPONSIBLE_GAMING_URL='http://127.0.0.1:3012' WITHDRAW_REVIEW_THRESHOLD" "$file" || {
    printf '  %s does not pass RESPONSIBLE_GAMING_URL to payment\n' "$file"; fail=1;
  }
  grep -q 'GP_START_SERVICES' "$file" || {
    printf '  %s cannot start a single service for recovery\n' "$file"; fail=1;
  }
  grep -q 'ENV_FILE=${GP_RUNTIME_ENV_FILE' "$file" || {
    printf '  %s does not load secrets from a mode-600 env file\n' "$file"; fail=1;
  }
}

check_launcher "$EXAMPLE"
if [ -f "$LIVE" ]; then
  check_launcher "$LIVE"
fi

check_recovery() {
  local start="$1" gateway_wd="$2" services_wd="$3"
  grep -q 'set -euo pipefail' "$start" || {
    printf '  %s does not use strict shell mode\n' "$start"; fail=1;
  }
  grep -q 'set -euo pipefail' "$gateway_wd" || {
    printf '  %s does not use strict shell mode\n' "$gateway_wd"; fail=1;
  }
  grep -q 'set -euo pipefail' "$services_wd" || {
    printf '  %s does not use strict shell mode\n' "$services_wd"; fail=1;
  }
  grep -q 'gp-services-watchdog.sh' "$start" || {
    printf '  %s does not start the services watchdog\n' "$start"; fail=1;
  }
  grep -q 'GP_START_SERVICES="$name" "$LAUNCHER"' "$services_wd" || {
    printf '  %s cannot restart one failed service\n' "$services_wd"; fail=1;
  }
  grep -q '"listener:8444"' "$services_wd" || {
    printf '  %s does not watch the local listener\n' "$services_wd"; fail=1;
  }
  grep -q 'GP_WATCH_PAYMENT' "$services_wd" || {
    printf '  %s would auto-restart fail-closed payment\n' "$services_wd"; fail=1;
  }
}

check_recovery "$START_RUNTIME" "$GATEWAY_WATCHDOG" "$SERVICES_WATCHDOG"
grep -q 'KillMode=control-group' "$UNIT" || {
  printf '  systemd unit does not retire orphaned children on restart\n'; fail=1;
}

for key in "${SECRET_KEYS[@]}"; do
  grep -q "^${key}=" "$ENV_EXAMPLE" || {
    printf '  env example missing %s\n' "$key"; fail=1;
  }
done
grep -q 'flock -n 9' "$CONFIGURE" || {
  printf '  payment configuration wrapper is not locked\n'; fail=1;
}
if [ ! -f "$STALE_ADMINS" ]; then
  printf '  stale-admin rotation script MISSING\n'; fail=1
else
  grep -q 'includes("--apply")' "$STALE_ADMINS" || {
    printf '  stale-admin rotation has no explicit --apply step\n'; fail=1;
  }
  grep -q 'mode & 0o077' "$STALE_ADMINS" || {
    printf '  stale-admin rotation accepts a world-readable secrets file\n'; fail=1;
  }
  grep -q 'randomBytes(32)' "$STALE_ADMINS" || {
    printf '  stale-admin rotation keeps a guessable password on re-enable\n'; fail=1;
  }
fi

all_services=$(GP_LAUNCH_DRY_RUN=1 bash "$EXAMPLE")
if ! printf '%s\n' "$all_services" | grep -qx payment; then
  printf '  dry run does not select payment in the default set\n'; fail=1
fi
payment_only=$(GP_LAUNCH_DRY_RUN=1 GP_START_SERVICES=payment bash "$EXAMPLE")
if [ "$payment_only" != payment ]; then
  printf '  dry run cannot restrict the launcher to one service\n'; fail=1
fi
two_services=$(GP_LAUNCH_DRY_RUN=1 GP_START_SERVICES=wallet,api-gateway bash "$EXAMPLE")
if [ "$(printf '%s\n' "$two_services" | sort | tr '\n' ',')" != 'api-gateway,wallet,' ]; then
  printf '  dry run cannot restrict the launcher to an explicit service list\n'; fail=1
fi

if [ "$fail" -ne 0 ]; then
  echo "runtime launcher check FAILED"
  exit 1
fi
printf 'runtime launcher check passed (secrets externalized, TTLs restored, single-service recovery available)\n'
