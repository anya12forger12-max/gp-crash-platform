#!/usr/bin/env bash
# Cross-service integration tests against real Postgres and real Redis.
#
# Why this exists: every other suite tests a service against a stand-in for its
# neighbour. That is correct for unit tests and blind for wiring. If the wallet
# renames a route, changes its response envelope, or shifts an error code, both
# sides of the broken conversation still pass their own tests and the whole gate
# stays green -- the failure only appears at runtime, in production. These tests
# run the real client against the real service over real HTTP, so that class of
# defect fails the build instead.
#
# Not a substitute for a full end-to-end environment: there is no gateway, auth,
# or browser here. It is the layer between "unit tested" and "deployed".
#
# Usage: scripts/integration-test.sh [--keep]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
KEEP=0
[[ "${1:-}" == "--keep" ]] && KEEP=1

PG_CONTAINER="gp-integration-pg"
REDIS_CONTAINER="gp-integration-redis"
PG_PORT="${IT_PG_PORT:-55433}"
REDIS_PORT="${IT_REDIS_PORT:-56379}"
PASSWORD="integration"

red()   { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }

cleanup() {
  if [[ $KEEP -eq 0 ]]; then
    docker rm -f "$PG_CONTAINER" "$REDIS_CONTAINER" >/dev/null 2>&1 || true
  else
    echo "kept $PG_CONTAINER (port $PG_PORT) and $REDIS_CONTAINER (port $REDIS_PORT)"
  fi
}
trap cleanup EXIT

docker rm -f "$PG_CONTAINER" "$REDIS_CONTAINER" >/dev/null 2>&1 || true

echo "starting postgres :$PG_PORT and redis :$REDIS_PORT ..."
docker run -d --name "$PG_CONTAINER" \
  -e POSTGRES_PASSWORD="$PASSWORD" -e POSTGRES_USER=gp -e POSTGRES_DB=gp \
  -p "$PG_PORT:5432" postgres:16-alpine >/dev/null || { red "could not start postgres"; exit 1; }
docker run -d --name "$REDIS_CONTAINER" -p "$REDIS_PORT:6379" redis:7-alpine >/dev/null \
  || { red "could not start redis"; exit 1; }

# A gate that flakes is worse than no gate, so readiness is a real query, not a
# fixed sleep -- container start order says nothing about service readiness.
wait_ready() {
  for _ in $(seq 1 60); do
    if docker exec "$PG_CONTAINER" psql -U gp -d gp -tAc "SELECT 1" >/dev/null 2>&1 \
       && docker exec "$REDIS_CONTAINER" redis-cli ping 2>/dev/null | grep -q PONG; then
      return 0
    fi
    sleep 1
  done
  return 1
}
if ! wait_ready; then
  red "datastores never became ready"
  docker logs --tail 20 "$PG_CONTAINER" 2>&1 | sed 's/^/    /'
  exit 1
fi

# Each service owns its own Postgres schema and the repositories use unqualified
# table names, so the schema is selected by the connection itself -- exactly as
# every services/*/.env.example documents:
#   postgres://gp:...@localhost:5432/gp?options=-csearch_path%3Dwallet
# Dropping that option is not a simplification, it is a different database: the
# first run of this suite failed with 'relation "wallets" does not exist' because
# the tables were in the wallet schema and nothing had selected it.
export DATABASE_URL="postgres://gp:${PASSWORD}@localhost:${PG_PORT}/gp"
export IT_DATABASE_URL="${DATABASE_URL}?options=-csearch_path%3Dwallet"
export IT_REDIS_URL="redis://localhost:${REDIS_PORT}"

# The real migrations, not a hand-built schema: this also means a migration that
# no longer matches the queries the code sends would fail here.
echo "applying migrations ..."
for svc in wallet game responsible-gaming rewards tournaments history payment auth admin-risk vip referral ota chat codenames game-engine gin-rummy leaderboard pictionary promotions personalization; do
  if [ ! -f "$ROOT/services/$svc/package.json" ]; then
    red "  $svc is listed, but services/$svc is not a service (no package.json)"
    exit 1
  fi
  if ! (cd "$ROOT/services/$svc" && timeout 180 npm run --silent migrate >/dev/null 2>&1); then
    red "  $svc migration FAILED"
    (cd "$ROOT/services/$svc" && timeout 180 npm run --silent migrate 2>&1 | tail -5 | sed 's/^/      /')
    exit 1
  fi
  green "  $svc migrated"
done

echo "running integration tests ..."
set +e
(cd "$ROOT" && npx vitest run --config vitest.integration.config.ts 2>&1 | tail -70)
rc=${PIPESTATUS[0]}
set -e
if [[ $rc -ne 0 ]]; then
  red "integration tests FAILED"
  exit 1
fi
green "integration tests passed"
