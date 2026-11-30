#!/usr/bin/env bash
# backup-offsite.sh — encrypted offsite Postgres + Redis snapshots.
#
# SAFETY: dry-run by default. It prints the plan and exits without reading a
# database, writing an artifact or making a network call. Set
# BACKUP_OFFSITE_EXECUTE=1 (and supply the credentials below) to run it on the
# operator VPS. No secret value is ever printed or placed on a command line.
#
# Reuses the canonical names already validated by scripts/validate-env.mjs:
#   BACKUP_ENCRYPTION_PASSPHRASE, BACKUP_S3_BUCKET, S3_ENDPOINT, S3_KEY, S3_SECRET
# Optional non-secret settings: BACKUP_S3_PREFIX, BACKUP_OFFSITE_RETENTION_DAYS,
# S3_REGION, REDIS_PASSWORD (only when Redis AUTH is enabled).
#
# Flow (execute mode):
#   1. scripts/backup-db.sh writes a local, encrypted Postgres custom dump.
#   2. redis-cli --rdb streams a Redis RDB from the compose service; it is
#      encrypted with the same passphrase.
#   3. SHA-256 checksums + a manifest are generated locally.
#   4. aws s3 cp uploads every artifact to the configured bucket/prefix.
#   5. Objects under that prefix older than the retention window are deleted.
# See docs/BACKUPS.md; this script never restores or deletes local app data.
set -Eeuo pipefail

app_dir="${GP_APP_DIR:-}"
if [ -z "$app_dir" ]; then
  echo 'backup-offsite: GP_APP_DIR is required' >&2
  exit 2
fi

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

retention="${BACKUP_OFFSITE_RETENTION_DAYS:-30}"
if ! [[ "$retention" =~ ^[0-9]+$ ]]; then
  echo 'backup-offsite: BACKUP_OFFSITE_RETENTION_DAYS must be a whole number' >&2
  exit 2
fi
prefix="${BACKUP_S3_PREFIX:-offsite}"

case "${BACKUP_OFFSITE_EXECUTE:-0}" in
  0 | false | no)
    echo 'backup-offsite: DRY RUN (set BACKUP_OFFSITE_EXECUTE=1 to run)'
    echo '  postgres: scripts/backup-db.sh -> encrypted custom dump'
    echo '  redis:    docker compose exec -T redis redis-cli --rdb - -> encrypted RDB'
    echo '  upload:   s3://<BACKUP_S3_BUCKET>/'"$prefix"'/<timestamp>/ (endpoint from S3_ENDPOINT)'
    echo "  retention: delete objects under $prefix/ older than $retention day(s)"
    echo '  no database, file or network operation was performed'
    exit 0
    ;;
  1 | true | yes) ;;
  *)
    echo 'backup-offsite: BACKUP_OFFSITE_EXECUTE must be 0 or 1' >&2
    exit 2
    ;;
esac

required=(
  BACKUP_ENCRYPTION_PASSPHRASE BACKUP_S3_BUCKET S3_ENDPOINT S3_KEY S3_SECRET
)
missing=()
for name in "${required[@]}"; do
  if [ -z "${!name:-}" ]; then
    missing+=("$name")
  fi
done
if [ "${#missing[@]}" -gt 0 ]; then
  printf 'backup-offsite: missing required variables: %s\n' "${missing[*]}" >&2
  exit 2
fi

for tool in docker openssl sha256sum aws date awk find sort; do
  command -v "$tool" >/dev/null 2>&1 || { echo "backup-offsite: $tool is not installed" >&2; exit 2; }
done

base_compose="$app_dir/infra/docker-compose.prod.yml"
backup_script="$app_dir/scripts/backup-db.sh"
for required_file in "$base_compose" "$backup_script"; do
  if [ ! -r "$required_file" ]; then
    echo "backup-offsite: missing required file $required_file" >&2
    exit 2
  fi
done

work_dir="$(mktemp -d "${TMPDIR:-/tmp}/gp-offsite.XXXXXX")"
cleanup() { rm -rf -- "$work_dir"; }
trap cleanup EXIT

echo 'backup-offsite: creating encrypted Postgres snapshot'
GP_APP_DIR="$app_dir" GP_RELEASE_ID="${GP_RELEASE_ID:-offsite}" \
  GP_BACKUP_DIR="$work_dir" bash "$backup_script"
pg_artifact="$(find "$work_dir" -maxdepth 1 -type f -name 'gp-*.dump.enc' -printf '%T@ %p\n' \
  | sort -nr | head -n 1 | cut -d' ' -f2-)"
if [ -z "$pg_artifact" ] || [ ! -s "$pg_artifact" ]; then
  echo 'backup-offsite: backup-db.sh did not produce an encrypted Postgres dump' >&2
  exit 1
fi

echo 'backup-offsite: streaming encrypted Redis RDB snapshot'
if [ -n "${REDIS_PASSWORD:-}" ]; then
  export REDISCLI_AUTH="$REDIS_PASSWORD"
fi
compose() {
  docker compose --project-directory "$app_dir" --env-file "$env_file" \
    -f "$base_compose" "$@"
}
redis_raw="$work_dir/redis.rdb"
redis_enc="$redis_raw.enc"
if ! compose exec -T redis redis-cli --rdb - > "$redis_raw"; then
  echo 'backup-offsite: Redis RDB snapshot failed; aborting before upload' >&2
  exit 1
fi
if [ ! -s "$redis_raw" ]; then
  echo 'backup-offsite: Redis returned an empty RDB snapshot' >&2
  exit 1
fi
openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt \
  -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "$redis_raw" -out "$redis_enc"
rm -f -- "$redis_raw"

stamp="$(date -u +%Y%m%dT%H%M%SZ)"
manifest="$work_dir/manifest"
{
  printf 'created_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'postgres_artifact=%s\n' "$(basename "$pg_artifact")"
  printf 'redis_artifact=%s\n' "$(basename "$redis_enc")"
  printf 'retention_days=%s\n' "$retention"
} > "$manifest"
sha256sum "$pg_artifact" "$redis_enc" "$manifest" > "$work_dir/SHA256SUMS"

# Credentials are exposed to aws through the environment, never through argv.
export AWS_ACCESS_KEY_ID="$S3_KEY"
export AWS_SECRET_ACCESS_KEY="$S3_SECRET"
export AWS_DEFAULT_REGION="${S3_REGION:-us-east-1}"
destination="s3://$BACKUP_S3_BUCKET/$prefix/$stamp"
aws_args=(--endpoint-url "$S3_ENDPOINT")
if ! aws "${aws_args[@]}" s3 cp "$pg_artifact" "$destination/" --only-show-errors ||
   ! aws "${aws_args[@]}" s3 cp "$redis_enc" "$destination/" --only-show-errors ||
   ! aws "${aws_args[@]}" s3 cp "$manifest" "$destination/" --only-show-errors ||
   ! aws "${aws_args[@]}" s3 cp "$work_dir/SHA256SUMS" "$destination/" --only-show-errors; then
  echo 'backup-offsite: upload failed; local snapshots were removed after the run' >&2
  exit 1
fi

cutoff="$(date -u -d "-$retention days" +%s)"
aws "${aws_args[@]}" s3api list-objects-v2 \
  --bucket "$BACKUP_S3_BUCKET" --prefix "$prefix/" \
  --query 'Contents[].[Key,LastModified]' --output text |
  while IFS=$'\t' read -r key modified; do
    [ -n "$key" ] || continue
    modified_epoch="$(date -u -d "$modified" +%s)"
    if [ "$modified_epoch" -lt "$cutoff" ]; then
      aws "${aws_args[@]}" s3api delete-object \
        --bucket "$BACKUP_S3_BUCKET" --key "$key" >/dev/null
    fi
  done

echo "backup-offsite: uploaded $stamp; retention window $retention day(s)"
