#!/usr/bin/env bash
# backup-db.sh — a custom-format PostgreSQL backup with checksum + manifest.
#
# Reads DATABASE_URL (or GP_DB_ADMIN_URL) from the operator-owned .env on the
# VPS. Credentials are moved into PG* variables in-process and are never
# printed, embedded in a command line, or written to the manifest. Encryption
# is enabled by setting BACKUP_ENCRYPTION_PASSPHRASE (the same validated name
# used by validate-env.mjs); replace this openssl placeholder with a KMS
# integration when one is available.
set -euo pipefail

app_dir="${GP_APP_DIR:-}"
env_file="$app_dir/.env.production"
if [ ! -r "$env_file" ]; then
  env_file="$app_dir/.env"
fi
if [ -n "$app_dir" ] && [ -r "$env_file" ]; then
  set -a
  # shellcheck disable=SC1090,SC1091
  . "$env_file"
  set +a
fi

backup_dir="${GP_BACKUP_DIR:-${app_dir:+$app_dir/backups}}"
if [ -z "$backup_dir" ]; then
  echo 'backup: set GP_APP_DIR or GP_BACKUP_DIR' >&2
  exit 2
fi
command -v pg_dump >/dev/null 2>&1 || { echo 'backup: pg_dump is not installed' >&2; exit 2; }
command -v sha256sum >/dev/null 2>&1 || { echo 'backup: sha256sum is not installed' >&2; exit 2; }

db_url="${GP_DB_ADMIN_URL:-${DATABASE_URL:-}}"
if [ -z "$db_url" ]; then
  echo 'backup: DATABASE_URL (or GP_DB_ADMIN_URL) is not set' >&2
  exit 2
fi

# Parse the URL into libpq variables without echoing it. Passing it through the
# environment rather than argv keeps a password out of `ps` output.
assignments="$(DB_URL_FOR_BACKUP="$db_url" python3 - <<'PY'
import os
import shlex
from urllib.parse import unquote, urlsplit

u = urlsplit(os.environ['DB_URL_FOR_BACKUP'])
host = unquote(u.hostname or 'localhost')
port = u.port or 5432
user = unquote(u.username or '')
password = unquote(u.password or '')
database = unquote(u.path.lstrip('/')) or 'postgres'
print('PGHOST=' + shlex.quote(host))
print('PGPORT=' + shlex.quote(str(port)))
print('PGUSER=' + shlex.quote(user))
print('PGPASSWORD=' + shlex.quote(password))
print('BACKUP_DATABASE=' + shlex.quote(database))
PY
)" || { echo 'backup: could not parse the database URL' >&2; exit 2; }
eval "$assignments"
unset DB_URL_FOR_BACKUP

mkdir -p "$backup_dir"
stamp="$(date -u +%Y%m%dT%H%M%SZ)"
release="${GP_RELEASE_ID:-unknown}"
base="gp-$stamp-$release.dump"
tmp_dump="$(mktemp "$backup_dir/.$base.XXXXXX")"
cleanup() {
  for f in "${scratch_files[@]:-}"; do
    [ -n "$f" ] && rm -f -- "$f"
  done
}
scratch_files=("$tmp_dump")
trap cleanup EXIT

pg_args=(--format=custom --no-owner --no-privileges --file="$tmp_dump")
if [ -n "${GP_BACKUP_SCHEMAS:-}" ]; then
  IFS=',' read -r -a schemas <<< "$GP_BACKUP_SCHEMAS"
  for schema in "${schemas[@]}"; do
    if ! [[ "$schema" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
      echo 'backup: GP_BACKUP_SCHEMAS contains an invalid schema name' >&2
      exit 2
    fi
    pg_args+=(-n "$schema")
  done
fi

echo "backup: dumping database $BACKUP_DATABASE" # name only, never the URL
pg_dump "${pg_args[@]}"

artifact="$backup_dir/$base"
compressed=0
encrypted=0
if [ "${GP_BACKUP_GZIP:-0}" = '1' ]; then
  command -v gzip >/dev/null 2>&1 || { echo 'backup: gzip is not installed' >&2; exit 2; }
  gzip -c "$tmp_dump" > "$artifact"
  compressed=1
else
  mv "$tmp_dump" "$artifact"
  scratch_files=()
fi

if [ -n "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]; then
  command -v openssl >/dev/null 2>&1 || { echo 'backup: openssl is not installed' >&2; exit 2; }
  encrypted=1
  openssl enc -aes-256-cbc -pbkdf2 -iter 100000 -salt \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "$artifact" -out "$artifact.enc"
  rm -f -- "$artifact"
  artifact="$artifact.enc"
fi

checksum_file="$artifact.sha256"
sha256sum "$artifact" > "$checksum_file"
bytes="$(wc -c < "$artifact" | tr -d ' ')"

# Snapshot exact per-table row counts for the restore drill. Only counts are
# recorded, never row contents.
counts_file="$backup_dir/gp-$stamp-$release.counts"
if command -v psql >/dev/null 2>&1; then
  PGDATABASE="$BACKUP_DATABASE" psql -Atc \
    "SELECT 'SELECT ' || quote_literal(schemaname || '.' || relname) || ', count(*) FROM ' || quote_ident(schemaname) || '.' || quote_ident(relname) || ';' FROM pg_stat_user_tables ORDER BY 1" \
    | PGDATABASE="$BACKUP_DATABASE" psql -Atf - | sort > "$counts_file" || true
else
  echo 'backup: NOTE psql unavailable; restore drill will use schema-only checks' >&2
fi

manifest="$backup_dir/gp-$stamp-$release.manifest"
{
  printf 'created_at=%s\n' "$(date -u +%Y-%m-%dT%H:%M:%SZ)"
  printf 'release_id=%s\n' "$release"
  printf 'database=%s\n' "$BACKUP_DATABASE"
  printf 'artifact=%s\n' "$(basename "$artifact")"
  printf 'sha256_file=%s\n' "$(basename "$checksum_file")"
  printf 'counts_file=%s\n' "$(basename "$counts_file")"
  printf 'bytes=%s\n' "$bytes"
  printf 'compressed=%s\n' "$compressed"
  printf 'encrypted=%s\n' "$encrypted"
} > "$manifest"

# Retention applies only to this tool's own files, never to the app directory.
retention="${GP_BACKUP_RETENTION_DAYS:-30}"
if ! [[ "$retention" =~ ^[0-9]+$ ]]; then
  echo 'backup: GP_BACKUP_RETENTION_DAYS must be a whole number' >&2
  exit 2
fi
find "$backup_dir" -maxdepth 1 -type f \
  \( -name 'gp-*.dump' -o -name 'gp-*.dump.gz' -o -name 'gp-*.dump.enc' \
     -o -name 'gp-*.sha256' -o -name 'gp-*.manifest' -o -name 'gp-*.counts' \) \
  -mtime "+$retention" -print -delete

echo "backup: wrote $(basename "$artifact") and $(basename "$manifest")"
