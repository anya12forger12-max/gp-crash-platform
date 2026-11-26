#!/usr/bin/env bash
# deploy.sh — runs on the VPS over SSH. Never run this from a developer tree.
#
# The only inputs are the immutable GP_IMAGE_TAG and GP_RELEASE_ID supplied by
# CI, plus GP_APP_DIR (the operator-managed directory holding .env.production,
# the compose files and these scripts). No checkout, no branch, no `git`:
# rebuilding the release on the server would make the deployed artefact
# unreproducible. GP_IMAGE_REGISTRY selects the registry namespace.
#
# Server-side secrets live in GP_APP_DIR/.env.production (chmod 600), sourced
# below and never printed. If anything fails after the stack has been touched,
# the previous recorded tag is redeployed automatically. Migrations are
# additive; this script never rolls the database back.
set -Eeuo pipefail

app_dir="${GP_APP_DIR:-}"
image_tag="${GP_IMAGE_TAG:-}"
release_id="${GP_RELEASE_ID:-}"
if [ -z "$app_dir" ] || [ -z "$image_tag" ] || [ -z "$release_id" ]; then
  echo 'deploy: GP_APP_DIR, GP_IMAGE_TAG and GP_RELEASE_ID are required' >&2
  exit 2
fi
if ! [[ "$image_tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || [ "$image_tag" = 'latest' ]; then
  echo 'deploy: GP_IMAGE_TAG must be an immutable tag (not latest)' >&2
  exit 2
fi
if ! [[ "$release_id" =~ ^[0-9a-f]{12}-[0-9]{8}T[0-9]{6}Z$ ]]; then
  echo 'deploy: GP_RELEASE_ID has an invalid format' >&2
  exit 2
fi

cd "$app_dir"
env_file="$app_dir/.env.production"
if [ ! -r "$env_file" ]; then
  env_file="$app_dir/.env"
fi
if [ -r "$env_file" ]; then
  set -a
  # shellcheck disable=SC1090,SC1091
  . "$env_file"
  set +a
fi

registry="${GP_IMAGE_REGISTRY:-${GP_REGISTRY:-ghcr.io/gp}}"
if ! [[ "$registry" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  echo 'deploy: GP_IMAGE_REGISTRY contains unsupported characters' >&2
  exit 2
fi
environment="${GP_ENVIRONMENT:-staging}"
backup_dir="${GP_BACKUP_DIR:-$app_dir/backups}"
state_dir="$app_dir/state"
release_dir="$app_dir/releases/$release_id"
base_compose="$app_dir/infra/docker-compose.prod.yml"
monitoring_compose="$app_dir/infra/docker-compose.monitoring.yml"

for required in "$base_compose" "$app_dir/scripts/backup-db.sh" "$app_dir/scripts/rollback.sh"; do
  if [ ! -r "$required" ]; then
    echo "deploy: missing required file $required" >&2
    exit 2
  fi
done
command -v docker >/dev/null 2>&1 || { echo 'deploy: docker is not installed' >&2; exit 2; }
command -v curl >/dev/null 2>&1 || { echo 'deploy: curl is not installed' >&2; exit 2; }

mkdir -p "$state_dir" "$release_dir" "$backup_dir"

# The production compose file already parameterises the image tag. Injecting
# it here keeps the reviewed compose file byte-for-byte unchanged.
export GP_IMAGE_REGISTRY="$registry"
export GP_IMAGE_TAG="$image_tag"
compose_files=(-f "$base_compose")
if [ -r "$monitoring_compose" ]; then
  compose_files+=(-f "$monitoring_compose")
fi

compose() {
  docker compose --project-directory "$app_dir" --env-file "$env_file" \
    "${compose_files[@]}" "$@"
}

record_history() {
  local status="$1"
  printf '%s\t%s\t%s\t%s\t%s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$environment" "$image_tag" "$release_id" "$status" \
    >> "$state_dir/deploy-history.log"
}

wait_for_url() {
  local url="$1" attempt=1
  local attempts="${GP_HEALTH_ATTEMPTS:-30}"
  local interval="${GP_HEALTH_INTERVAL:-5}"
  while [ "$attempt" -le "$attempts" ]; do
    if curl -fsS --max-time 5 "$url" >/dev/null 2>&1; then
      return 0
    fi
    sleep "$interval"
    attempt=$((attempt + 1))
  done
  return 1
}

check_containers() {
  local id status unhealthy=0
  for id in $(compose ps -q); do
    status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null || echo unknown)"
    case "$status" in
      healthy | none) ;;
      *)
        echo "deploy: container $id is $status" >&2
        unhealthy=1
        ;;
    esac
  done
  return "$unhealthy"
}

on_failure() {
  local line="$1"
  trap - ERR
  echo "deploy: failed at line $line" >&2
  if [ "$deployed" -eq 1 ] && [ -n "$previous_tag" ]; then
    echo 'deploy: rolling back to the previous release' >&2
    GP_APP_DIR="$app_dir" GP_TARGET_IMAGE_TAG="$previous_tag" \
      GP_TARGET_RELEASE_ID="${previous_release:-}" GP_ENVIRONMENT="$environment" \
      bash "$app_dir/scripts/rollback.sh" || echo 'deploy: automatic rollback failed; intervene manually' >&2
    record_history failed-rolled-back
  else
    record_history failed
  fi
  exit 1
}
trap 'on_failure $LINENO' ERR

previous_release="$(cat "$state_dir/current-release" 2>/dev/null || true)"
previous_tag="$(cat "$state_dir/current-tag" 2>/dev/null || true)"
deployed=0

# Every service owns its schema; this ordered list mirrors the migrate scripts
# in services/*/package.json. Keep it in sync when adding a service (deploy-
# readiness.sh checks that each migrating service is listed here).
migration_services=(
  admin-risk auth chat codenames game-engine game gin-rummy history
  leaderboard ota payment pictionary promotions referral responsible-gaming
  rewards tournaments vip wallet
)
declare -A service_schemas=(
  [admin-risk]=admin [auth]=auth [chat]=chat [codenames]=codenames
  [game-engine]=game_engine [game]=game [gin-rummy]=gin_rummy [history]=history
  [leaderboard]=leaderboard [ota]=ota [payment]=payment [pictionary]=pictionary
  [promotions]=promotions [referral]=referral [responsible-gaming]=responsible_gaming
  [rewards]=rewards [tournaments]=tournaments [vip]=vip [wallet]=wallet
)

echo 'deploy: taking a pre-deploy database backup'
GP_APP_DIR="$app_dir" GP_RELEASE_ID="$release_id" GP_BACKUP_DIR="$backup_dir" \
  bash "$app_dir/scripts/backup-db.sh"

compose config --quiet

if [ -n "${GP_REGISTRY_USER:-}" ] && [ -n "${GP_REGISTRY_TOKEN:-}" ]; then
  printf '%s' "$GP_REGISTRY_TOKEN" | docker login "$registry" \
    --username "$GP_REGISTRY_USER" --password-stdin >/dev/null
fi

echo 'deploy: pulling images'
compose pull

# Databases must be available for migrations; bring up only the dependencies
# first so a bad migration cannot leave a half-updated application stack.
compose up -d --no-recreate postgres redis

echo 'deploy: applying migrations serially'
for service in "${migration_services[@]}"; do
  schema="${service_schemas[$service]}"
  compose run --rm --no-deps "$service" \
    sh -c "cd /app && ./node_modules/.bin/node-pg-migrate -m services/$service/migrations -t pgm_migrations --schema $schema --create-schema up"
done

# Publish the release state before changing containers so a failed `up` knows
# which release to revert to.
printf '%s\n' "$previous_release" > "$state_dir/previous-release"
printf '%s\n' "$previous_tag" > "$state_dir/previous-tag"
printf '%s\n' "$release_id" > "$state_dir/current-release"
printf '%s\n' "$image_tag" > "$state_dir/current-tag"

echo 'deploy: bringing up the stack'
# Compose recreates one container at a time; depends_on health conditions and
# the per-service HEALTHCHECKs provide the rolling behaviour. The monitoring
# overlay ships with the stack, and nginx is the only published port.
compose up -d --remove-orphans
deployed=1

if ! wait_for_url "${GP_HEALTH_URL:-http://127.0.0.1/health}"; then
  echo 'deploy: gateway health endpoint did not become healthy' >&2
  exit 1
fi
if ! compose exec -T api-gateway wget -qO- "${GP_GATEWAY_HEALTH_PATH:-http://127.0.0.1:8080/v1/health}" >/dev/null 2>&1; then
  echo 'deploy: api-gateway /v1/health did not respond' >&2
  exit 1
fi
if ! compose exec -T api-gateway wget -qO- "${GP_GATEWAY_READY_PATH:-http://127.0.0.1:8080/ready}" >/dev/null 2>&1; then
  echo 'deploy: api-gateway /ready did not respond' >&2
  exit 1
fi
check_containers

record_history success
echo "deploy: release $release_id ($image_tag) is live"
