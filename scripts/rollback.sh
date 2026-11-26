#!/usr/bin/env bash
# rollback.sh — redeploy the previous immutable image tag. Runs on the VPS.
#
# A rollback only reapplies code. It does NOT reset, downgrade, drop or
# overwrite any database: migrations are deliberately backward compatible, so
# the old code can run against the new schema. Callers may override the target
# with GP_TARGET_IMAGE_TAG / GP_TARGET_RELEASE_ID; otherwise the previous
# release recorded by deploy.sh is used.
set -Eeuo pipefail

app_dir="${GP_APP_DIR:-}"
if [ -z "$app_dir" ]; then
  echo 'rollback: GP_APP_DIR is required' >&2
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

state_dir="$app_dir/state"
target_tag="${GP_TARGET_IMAGE_TAG:-$(cat "$state_dir/previous-tag" 2>/dev/null || true)}"
target_release="${GP_TARGET_RELEASE_ID:-$(cat "$state_dir/previous-release" 2>/dev/null || true)}"
current_tag="$(cat "$state_dir/current-tag" 2>/dev/null || true)"

if [ -z "$target_tag" ]; then
  echo 'rollback: no previous release recorded; nothing to roll back to' >&2
  exit 1
fi
if ! [[ "$target_tag" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$ ]] || [ "$target_tag" = 'latest' ]; then
  echo 'rollback: target tag is not an immutable image tag' >&2
  exit 2
fi
if [ "$target_tag" = "$current_tag" ]; then
  echo 'rollback: target tag is already deployed' >&2
  exit 1
fi

base_compose="$app_dir/infra/docker-compose.prod.yml"
monitoring_compose="$app_dir/infra/docker-compose.monitoring.yml"
if [ ! -r "$base_compose" ]; then
  echo 'rollback: production compose file is missing' >&2
  exit 1
fi

registry="${GP_IMAGE_REGISTRY:-${GP_REGISTRY:-ghcr.io/gp}}"
if ! [[ "$registry" =~ ^[A-Za-z0-9._/-]+$ ]]; then
  echo 'rollback: GP_IMAGE_REGISTRY contains unsupported characters' >&2
  exit 2
fi
environment="${GP_ENVIRONMENT:-staging}"
mkdir -p "$state_dir"

# The compose file reads the image tag from the environment: rolling back code
# never needs to edit a file or run a database downgrade.
export GP_IMAGE_REGISTRY="$registry"
export GP_IMAGE_TAG="$target_tag"
compose_files=(-f "$base_compose")
if [ -r "$monitoring_compose" ]; then
  compose_files+=(-f "$monitoring_compose")
fi

compose() {
  docker compose --project-directory "$app_dir" --env-file "$env_file" \
    "${compose_files[@]}" "$@"
}

record_history() {
  printf '%s\t%s\t%s\t%s\t%s\n' \
    "$(date -u +%Y-%m-%dT%H:%M:%SZ)" "$environment" "$target_tag" \
    "${target_release:-unknown}" "$1" >> "$state_dir/deploy-history.log"
}

on_failure() {
  trap - ERR
  record_history rollback-failed
  echo "rollback: failed at line $1" >&2
  exit 1
}
trap 'on_failure $LINENO' ERR

compose config --quiet

if [ -n "${GP_REGISTRY_USER:-}" ] && [ -n "${GP_REGISTRY_TOKEN:-}" ]; then
  printf '%s' "$GP_REGISTRY_TOKEN" | docker login "$registry" \
    --username "$GP_REGISTRY_USER" --password-stdin >/dev/null
fi

echo 'rollback: pulling previous images'
compose pull
echo 'rollback: reapplying previous code'
compose up -d --remove-orphans

attempt=1
attempts="${GP_HEALTH_ATTEMPTS:-30}"
until curl -fsS --max-time 5 "${GP_HEALTH_URL:-http://127.0.0.1/health}" >/dev/null 2>&1; do
  if [ "$attempt" -ge "$attempts" ]; then
    echo 'rollback: gateway health endpoint did not recover' >&2
    exit 1
  fi
  sleep "${GP_HEALTH_INTERVAL:-5}"
  attempt=$((attempt + 1))
done

for id in $(compose ps -q); do
  status="$(docker inspect --format '{{if .State.Health}}{{.State.Health.Status}}{{else}}none{{end}}' "$id" 2>/dev/null || echo unknown)"
  case "$status" in
    healthy | none) ;;
    *)
      echo "rollback: container $id is $status" >&2
      exit 1
      ;;
  esac
done

printf '%s\n' "$target_tag" > "$state_dir/current-tag"
if [ -n "$target_release" ]; then
  printf '%s\n' "$target_release" > "$state_dir/current-release"
fi
record_history rollback
echo "rollback: release ${target_release:-unknown} ($target_tag) is live"
