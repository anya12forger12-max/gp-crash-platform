#!/usr/bin/env bash
# Start the production payment service only after a real payout provider is
# configured. This script never invents a provider: it refuses localhost,
# placeholder and example URLs, so the audit fail-closed control stays intact.
set -euo pipefail

ENV_FILE=${GP_PAYMENT_ENV_FILE:-/home/anya/.gp-payment.env}
LAUNCHER=/home/anya/gp-launch-audit-runtime.sh
PORT=3006
LOCK_FILE=${GP_PAYMENT_LOCK_FILE:-/home/anya/.gp-configure-payment.lock}

# Two simultaneous runs could kill the healthy service started by the other and
# leave payment disabled. Serialize the whole configure-and-health-check pass.
umask 077
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
  echo "error: another gp-configure-payment.sh run holds $LOCK_FILE" >&2
  exit 1
fi

if [ ! -f "$ENV_FILE" ]; then
  echo "error: $ENV_FILE does not exist; copy gp-payment.env.example and set a real provider" >&2
  exit 1
fi
mode=$(stat -c %a "$ENV_FILE")
if [ "$mode" != 600 ] && [ "$mode" != 400 ]; then
  echo "error: $ENV_FILE must be mode 600 or 400 (currently $mode)" >&2
  exit 1
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

: "${PAYOUT_API_URL:?PAYOUT_API_URL is required in $ENV_FILE}"
case "$PAYOUT_API_URL" in
  https://*) ;;
  *) echo "error: PAYOUT_API_URL must use https://" >&2; exit 1 ;;
esac
case "$PAYOUT_API_URL" in
  *REPLACE_WITH*|*localhost*|*127.0.0.1*|*payout-adapter*|*payout-api-url*)
    echo "error: PAYOUT_API_URL is still a placeholder/local example" >&2
    exit 1
    ;;
esac

export NODE_ENV=production

old_pid=$(fuser -n tcp "$PORT" 2>/dev/null | awk '{print $1}' || true)
if [ -n "$old_pid" ]; then
  kill "$old_pid" 2>/dev/null || true
  for _ in $(seq 1 10); do
    kill -0 "$old_pid" 2>/dev/null || break
    sleep 1
  done
fi

"$LAUNCHER" --payment-only

healthy=0
for _ in $(seq 1 30); do
  if curl -fsS --max-time 3 "http://127.0.0.1:$PORT/health" >/dev/null; then
    healthy=1
    break
  fi
  sleep 1
done
if [ "$healthy" -ne 1 ]; then
  echo "error: payment service failed to start; tail /home/anya/.gp-logs/services/payment.log" >&2
  new_pid=$(fuser -n tcp "$PORT" 2>/dev/null | awk '{print $1}' || true)
  [ -z "$new_pid" ] || kill "$new_pid" 2>/dev/null || true
  exit 1
fi

echo "payment service enabled with configured payout provider"
echo "health=$(curl -fsS --max-time 3 "http://127.0.0.1:$PORT/health")"
