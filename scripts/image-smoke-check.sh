#!/usr/bin/env bash
# Build a service image and prove the container reports itself healthy.
#
# Every Dockerfile in this repository passed CI without ever being built. The only
# check that touched them was `dockerfile-check.sh`, which verifies that the file
# named as the entrypoint exists -- a static assertion about text, which is
# precisely the kind that cannot see what only fails at runtime.
#
# Running the image found two defects no static check could see:
#
#   1. `HEALTHCHECK CMD wget -qO- http://localhost:<port>/health` never passes.
#      On Alpine `localhost` resolves to `::1` only, while the server binds IPv4,
#      so the probe gets connection-refused. The container serves perfectly and is
#      nevertheless marked unhealthy forever -- a restart loop in compose
#      `depends_on: service_healthy`, a Kubernetes liveness probe, or ECS.
#   2. `@gp/config` imported `@gp/shared-types` without declaring it, which only
#      surfaced under a filtered install and made the image build fail outright.
#
# The assertion is therefore the container's own HEALTHCHECK reaching `healthy`,
# not a successful build. A build that produces an image the orchestrator will kill
# is not a working image.
#
# Usage: image-smoke-check.sh [service]     (default: ota)
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

SVC="${1:-ota}"
PORT="$(grep -oE 'ENV PORT=[0-9]+' "services/${SVC}/Dockerfile" | grep -oE '[0-9]+' | head -1)"
if [ -z "$PORT" ]; then
  red_msg() { printf '  %s\n' "$*"; }
  red_msg "${SVC}: no ENV PORT in Dockerfile, cannot probe it"
  exit 1
fi

IMAGE="gp-smoke-${SVC}"
NAME="gp-smoke-${SVC}-run"
HOST_PORT="${SMOKE_HOST_PORT:-33999}"

cleanup() {
  docker rm -f "$NAME" >/dev/null 2>&1 || true
  docker rmi -f "$IMAGE" >/dev/null 2>&1 || true
}
trap cleanup EXIT

echo "building ${SVC} image ..."
if ! docker build -q -f "services/${SVC}/Dockerfile" -t "$IMAGE" . >/dev/null; then
  echo "image-smoke check FAILED: ${SVC} image did not build"
  exit 1
fi

echo "starting ${SVC} container on ${HOST_PORT} ..."
docker rm -f "$NAME" >/dev/null 2>&1 || true
# Config comes from the service's own .env.example when it has one. A service
# without valid config exits at startup by design -- the fail-closed env check is
# working, not failing -- so the probe needs a bootable config to reach /health.
ENV_ARGS=()
if [ -f "services/${SVC}/.env.example" ]; then
  ENV_ARGS=(--env-file "services/${SVC}/.env.example")
fi

# Most services need Postgres and Redis to be reachable before they will boot -- the
# wallet now says so by name rather than dying inside ioredis -- so a smoke test with
# no datastores would be asserting that a healthy service is unhealthy. Wire the
# datastores in when they are available; /health does not need migrations, so the
# point stays the image and its startup, not the schema.
HAVE_DATASTORES=0
if [ "${SMOKE_SKIP_DATASTORES:-0}" != "1" ] \
   && docker ps --format '{{.Names}}' | grep -qx gp-postgres \
   && docker ps --format '{{.Names}}' | grep -qx gp-redis; then
  DB_USER="$(grep -oE 'POSTGRES_USER: *[^ ]+' infra/docker-compose.yml | head -1 | awk '{print $2}')"
  DB_PASS="$(grep -oE 'POSTGRES_PASSWORD: *[^ ]+' infra/docker-compose.yml | head -1 | awk '{print $2}')"
  DB_NAME="$(grep -oE 'POSTGRES_DB: *[^ ]+' infra/docker-compose.yml | head -1 | awk '{print $2}')"
  SCHEMA="$(grep -oE 'schema: *"[a-z-]+"' "services/${SVC}/package.json" 2>/dev/null | head -1 | sed 's/.*"\(.*\)"/\1/' || true)"
  SCHEMA="${SCHEMA:-${SVC}}"
  ENV_ARGS+=(
    --add-host host.docker.internal:host-gateway
    -e "DATABASE_URL=postgres://${DB_USER}:${DB_PASS}@host.docker.internal:5432/${DB_NAME}?options=-csearch_path%3D${SCHEMA}"
    -e "REDIS_URL=redis://host.docker.internal:6379"
  )
  HAVE_DATASTORES=1
fi

# Apply this service's real migrations to the same database first. Without them the
# container boots, passes its dependency check, and then dies on a missing relation --
# which says nothing about the image, and would make this check flap for a reason
# that has nothing to do with packaging. Guard on the datastore flag, not on ENV_ARGS
# length: `--env-file path` is already two elements, so length alone is always true
# when .env.example exists and would run migrations with DB_USER unset under set -u.
if [ "$HAVE_DATASTORES" = "1" ] && [ -d "services/${SVC}/migrations" ]; then
  (
    cd "services/${SVC}" \
    && DATABASE_URL="postgres://${DB_USER}:${DB_PASS}@localhost:5432/${DB_NAME}?options=-csearch_path%3D${SCHEMA}" \
       SERVICE_TOKEN="smoke-migrate-token-0123456789" \
       npm run --silent migrate >"${TMPDIR:-/tmp}/smoke-migrate.log" 2>&1
  ) || {
    echo "image-smoke check FAILED: ${SVC} migrations did not apply"
    tail -5 "${TMPDIR:-/tmp}/smoke-migrate.log" | sed 's/^/    /'
    exit 1
  }
fi

docker run -d --name "$NAME" -p "${HOST_PORT}:${PORT}" "${ENV_ARGS[@]}" "$IMAGE" >/dev/null

# wait for the HEALTHCHECK to reach a terminal verdict
deadline=$(( $(date +%s) + 90 ))
verdict=""
while [ "$(date +%s)" -lt "$deadline" ]; do
  verdict="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$NAME" 2>/dev/null || echo none)"
  case "$verdict" in
    healthy) break ;;
    unhealthy|none)
      echo "image-smoke check FAILED: ${SVC} container reported '${verdict}'"
      docker inspect --format '{{range .State.Health.Log}}{{.Output}}{{end}}' "$NAME" 2>/dev/null | tail -3 | sed 's/^/    /'
      exit 1
      ;;
  esac
  sleep 3
done

if [ "$verdict" != "healthy" ]; then
  echo "image-smoke check FAILED: ${SVC} healthcheck never settled (last: '${verdict}')"
  exit 1
fi

echo "image-smoke check passed: ${SVC} image built and reported healthy on port ${PORT}"
