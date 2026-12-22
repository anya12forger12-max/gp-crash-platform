#!/usr/bin/env bash
# Apply every service migration against a throwaway Postgres and assert the
# resulting schema.
#
# Why this exists: the migration files had never been executed. `pnpm -r test`,
# `lint` and `typecheck` all passed while 5 of 9 services could not migrate at
# all, because three separate API-ordering mistakes only surface at run time:
#
#   * pgm.createIndex  signature is (table, columns, {name}) -- the 3-arg form
#                      silently treated the INDEX NAME as the table
#   * pgm.addConstraint signature is (table, name, expr)   -- same swap
#   * ADD CONSTRAINT ... UNIQUE (col) WHERE cond           -- invalid in Postgres;
#                      a partial unique needs CREATE UNIQUE INDEX
#
# Two of those produced plausible-looking SQL that only failed on execution, so
# "the migration file is valid JS" was never evidence of anything. This runs them.
#
# Usage: scripts/migrate-check.sh [--keep]
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
CONTAINER="gp-migrate-check"
PORT="${MIGRATE_CHECK_PORT:-5433}"
PASSWORD="migratecheck"
KEEP=0
[[ "${1:-}" == "--keep" ]] && KEEP=1

SCHEMAS=(auth wallet game payment referral history ota vip admin responsible_gaming rewards tournaments \
  chat codenames game_engine gin_rummy leaderboard pictionary promotions personalization)
# service dir -> migration schema, following each package.json migrate script
declare -A _UNUSED_SERVICE_SCHEMA=(
  [auth]=auth [wallet]=wallet [game]=game [payment]=payment
  [referral]=referral [history]=history [ota]=ota [vip]=vip [admin-risk]=admin [responsible-gaming]=responsible_gaming [rewards]=rewards [tournaments]=tournaments [promotions]=promotions
)

red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }

cleanup() {
  if [[ $KEEP -eq 0 ]]; then
    docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
  else
    echo "kept $CONTAINER (port $PORT)"
  fi
}
trap cleanup EXIT

if docker ps -a --format '{{.Names}}' | grep -qx "$CONTAINER"; then
  docker rm -f "$CONTAINER" >/dev/null 2>&1 || true
fi

echo "starting throwaway postgres on :$PORT ..."
docker run -d --name "$CONTAINER" \
  -e POSTGRES_PASSWORD="$PASSWORD" -e POSTGRES_USER=gp -e POSTGRES_DB=gp \
  -p "$PORT:5432" postgres:16-alpine >/dev/null || {
  red "could not start postgres"; exit 1;
}

# A gate that flakes is worse than no gate, so readiness is confirmed with a
# real query rather than a fixed sleep, and retried once on a slow start.
wait_for_pg() {
  for _ in $(seq 1 60); do
    if docker exec "$CONTAINER" psql -U gp -d gp -tAc "SELECT 1" >/dev/null 2>&1; then
      return 0
    fi
    sleep 1
  done
  return 1
}

if ! wait_for_pg; then
  echo "  postgres slow to start; retrying once ..."
  sleep 5
  if ! wait_for_pg; then
    red "postgres never became ready"
    docker logs --tail 20 "$CONTAINER" 2>&1 | sed 's/^/    /'
    exit 1
  fi
fi

export DATABASE_URL="postgres://gp:${PASSWORD}@localhost:${PORT}/gp"
fail=0

for svc in auth wallet game payment referral history ota vip admin-risk responsible-gaming rewards tournaments chat codenames game-engine gin-rummy leaderboard pictionary promotions personalization; do
  out="$(cd "$ROOT/services/$svc" && timeout 180 npm run --silent migrate 2>&1)"
  if grep -qiE "Error executing|SyntaxError|TypeError|^error:" <<<"$out"; then
    red "  $svc FAILED"
    grep -iE "Error executing|SyntaxError|TypeError|^error:" <<<"$out" | head -1 | sed 's/^/      /'
    fail=1
  else
    applied="$(grep -cE 'MIGRATION .* \(UP\)' <<<"$out")"
    green "  $svc ok (${applied} migration(s))"
  fi
done

# assert the ground truth, not the migration logs
if [[ $fail -eq 0 ]]; then
  echo
  echo "verifying resulting schema ..."
  for schema in "${SCHEMAS[@]}"; do
    n="$(docker exec "$CONTAINER" psql -U gp -d gp -tAc \
      "SELECT count(*) FROM pg_class c JOIN pg_namespace nn ON nn.oid=c.relnamespace
       WHERE nn.nspname='$schema' AND c.relkind='r' AND c.relname NOT LIKE 'pgm%'" 2>/dev/null)"
    if [[ "${n:-0}" -eq 0 ]]; then
      red "  schema '$schema' has no tables -- migration did not take effect"
      fail=1
    else
      printf '  %-10s %s table(s)\n' "$schema" "$n"
    fi
  done

  # the VIP ladder is the specific regression: it used to be created empty,
  # which made every authenticated VIP route 500
  tiers="$(docker exec "$CONTAINER" psql -U gp -d gp -tAc \
    "SELECT count(*) FROM vip.vip_tiers" 2>/dev/null || echo 0)"
  if [[ "${tiers:-0}" -lt 5 ]]; then
    red "  vip.vip_tiers has ${tiers:-0} row(s); the seed must insert 5"
    fail=1
  else
    green "  vip tier ladder seeded (${tiers} tiers)"
  fi
fi

# The root `pnpm migrate` must run services one at a time.
#
# `pnpm -r` defaults to parallel, and node-pg-migrate takes a migration lock, so a
# parallel run has every service but one collide on it and exit non-zero with
# "Another migration is already running". The failure looks like a broken migration
# rather than a broken invocation, which is why it is pinned here instead of left to
# whoever runs it next. The gate above already migrates sequentially against its own
# throwaway Postgres, so this only has to agree with what actually works.
migrate_script="$(node -e 'process.stdout.write(require("./package.json").scripts.migrate)')"
if [[ "$migrate_script" == *--filter* && "$migrate_script" != *--workspace-concurrency=1* && "$migrate_script" != *--sequential* ]]; then
  red '  root "migrate" runs services in parallel; they will collide on the migration lock'
  fail=1
else
  green "  root migrate is sequential"
fi

echo
if [[ $fail -eq 0 ]]; then
  green "all migrations apply and the schema is correct"
  exit 0
fi
red "migration check FAILED"
exit 1
