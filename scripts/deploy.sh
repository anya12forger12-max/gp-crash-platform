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
# below and never printed. Required production names are checked before any
# remote state is changed: scripts/validate-env.mjs is used when the operator
# has installed it on the VPS, and an explicit list of the names the production
# compose and backup need is always checked as the fallback (deploy.yml does
# not ship the validator). No new secret names are introduced here.
#
# SSH host-key pinning is fail-closed: before any deploy command, a pinned key
# must be present in GP_SSH_KNOWN_HOSTS, in the file named by
# GP_SSH_KNOWN_HOSTS_FILE, or in GP_APP_DIR/.ssh/known_hosts, and it must match
# a local /etc/ssh/ssh_host_*_key.pub. A missing or mismatched pin aborts the
# deploy. Deploy callers that connect by SSH must supply the same pin (see
# GP_SSH_KNOWN_HOSTS in .github/workflows/deploy.yml).
#
# Admin UI is opt-in: GP_ADMIN_UI_ENABLED=1 selects the compose `admin-ui`
# profile explicitly. The dashboard has no host port and is only served by the
# allowlisted admin vhost; the public /v1/admin 403 deny is never weakened.
#
# If anything fails after the stack has been touched, the previous recorded
# tag is redeployed automatically. Migrations are additive; this script never
# rolls the database back.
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
command -v grep >/dev/null 2>&1 || { echo 'deploy: grep is not installed' >&2; exit 2; }
command -v awk >/dev/null 2>&1 || { echo 'deploy: awk is not installed' >&2; exit 2; }

# Fail fast on the production names the compose file interpolates and the
# pre-deploy backup needs. This deliberately prints names only, never values.
# The full validator is an extra gate when it is available on the host; its
# absence is not an excuse to skip the explicit required-name check below.
if [ -r "$app_dir/scripts/validate-env.mjs" ] && command -v node >/dev/null 2>&1; then
  echo 'deploy: validating production environment with scripts/validate-env.mjs'
  if ! node "$app_dir/scripts/validate-env.mjs" production "$env_file"; then
    echo 'deploy: production environment validation failed; refusing to deploy' >&2
    exit 2
  fi
fi

required_env=(
  DOMAIN DATABASE_URL POSTGRES_PASSWORD SERVICE_TOKEN WALLET_SERVICE_TOKEN
  JWT_ACCESS_SECRET JWT_REFRESH_SECRET ADMIN_JWT_SECRET CORS_ORIGIN
  CDN_BASE_URL CRYPTO_PROVIDER_BASE_URL FIAT_PROVIDER_BASE_URL
  CRYPTO_WEBHOOK_SECRET FIAT_WEBHOOK_SECRET PAYOUT_API_URL PAYOUT_API_TOKEN
  APK_DOWNLOAD_URL SEED_ADMIN_EMAIL SEED_ADMIN_PASSWORD
)
missing_env=()
for name in "${required_env[@]}"; do
  if [ -z "${!name:-}" ]; then
    missing_env+=("$name")
  fi
done
if [ "${#missing_env[@]}" -gt 0 ]; then
  printf 'deploy: missing required production variables: %s\n' "${missing_env[*]}" >&2
  exit 2
fi

verify_ssh_host_key() {
  local pin_source pin_data pin_blobs local_blobs pub blob found_pub=0 matched=0
  if [ -n "${GP_SSH_KNOWN_HOSTS:-}" ]; then
    pin_source='GP_SSH_KNOWN_HOSTS'
    pin_data="$GP_SSH_KNOWN_HOSTS"
  elif [ -n "${GP_SSH_KNOWN_HOSTS_FILE:-}" ]; then
    if [ ! -r "$GP_SSH_KNOWN_HOSTS_FILE" ]; then
      echo 'deploy: GP_SSH_KNOWN_HOSTS_FILE is not readable' >&2
      return 1
    fi
    pin_source='GP_SSH_KNOWN_HOSTS_FILE'
    pin_data="$(cat -- "$GP_SSH_KNOWN_HOSTS_FILE")"
  elif [ -r "$app_dir/.ssh/known_hosts" ]; then
    pin_source="$app_dir/.ssh/known_hosts"
    pin_data="$(cat -- "$app_dir/.ssh/known_hosts")"
  else
    echo 'deploy: no pinned SSH host key (GP_SSH_KNOWN_HOSTS, GP_SSH_KNOWN_HOSTS_FILE or .ssh/known_hosts)' >&2
    return 1
  fi

  # Only public key material is handled here; no pin value is ever printed.
  pin_blobs="$(printf '%s\n' "$pin_data" | awk 'NF >= 3 && $1 !~ /^@/ { print $3 }')"
  if [ -z "$pin_blobs" ]; then
    echo "deploy: pinned host key is empty or malformed in $pin_source" >&2
    return 1
  fi

  local_blobs=''
  for pub in /etc/ssh/ssh_host_*_key.pub; do
    if [ -r "$pub" ]; then
      found_pub=1
      read -r _ blob _ < "$pub" || true
      if [ -n "${blob:-}" ]; then
        local_blobs+="$blob"$'\n'
      fi
    fi
  done
  if [ "$found_pub" -eq 0 ]; then
    echo 'deploy: cannot read local SSH host public keys; refusing to deploy' >&2
    return 1
  fi
  while IFS= read -r blob; do
    [ -n "$blob" ] || continue
    if printf '%s\n' "$pin_blobs" | grep -Fqx -- "$blob"; then
      matched=1
      break
    fi
  done <<< "$local_blobs"
  if [ "$matched" -ne 1 ]; then
    echo 'deploy: pinned SSH host key does not match this host; refusing to deploy' >&2
    return 1
  fi
  echo 'deploy: SSH host-key pin verified'
}

verify_ssh_host_key || exit 2

# Admin UI is opt-in; select the profile explicitly on every compose call.
case "${GP_ADMIN_UI_ENABLED:-0}" in
  0 | false | no | '') profile_args=() ;;
  1 | true | yes) profile_args=(--profile admin-ui) ;;
  *)
    echo 'deploy: GP_ADMIN_UI_ENABLED must be 0 or 1' >&2
    exit 2
    ;;
esac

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
    "${profile_args[@]}" "${compose_files[@]}" "$@"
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
if ! compose pull; then
  echo 'deploy: image pull failed; stopping before any containers were changed' >&2
  exit 1
fi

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
