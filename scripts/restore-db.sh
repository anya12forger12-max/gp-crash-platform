#!/usr/bin/env bash
# restore-db.sh — verify a backup in a throwaway database before any restore.
#
# With no GP_RESTORE_TARGET_DB this is verification-only: the backup is
# restored into a temporary database, its schema and row counts are checked,
# and the temporary database is dropped. Writing to a target database requires
# BOTH GP_RESTORE_TARGET_DB and GP_RESTORE_CONFIRM=1; a production-looking
# target additionally requires GP_RESTORE_PRODUCTION_CONFIRM=1. No credential
# or row content is ever printed.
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

backup="${GP_RESTORE_BACKUP:-}"
if [ -z "$backup" ] || [ ! -r "$backup" ]; then
  echo 'restore: set GP_RESTORE_BACKUP to a readable backup file' >&2
  exit 2
fi

target_db="${GP_RESTORE_TARGET_DB:-}"
if [ -n "$target_db" ]; then
  if ! [[ "$target_db" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
    echo 'restore: GP_RESTORE_TARGET_DB is not a valid database name' >&2
    exit 2
  fi
  if [ "${GP_RESTORE_CONFIRM:-0}" != '1' ]; then
    echo 'restore: refusing to write to a target database without GP_RESTORE_CONFIRM=1' >&2
    exit 2
  fi
  if [ "${GP_ENVIRONMENT:-}" = 'production' ] || [[ "$target_db" == *prod* ]]; then
    if [ "${GP_RESTORE_PRODUCTION_CONFIRM:-0}" != '1' ]; then
      echo 'restore: production data needs GP_RESTORE_PRODUCTION_CONFIRM=1 as well' >&2
      exit 2
    fi
  fi
fi

command -v psql >/dev/null 2>&1 || { echo 'restore: psql is not installed' >&2; exit 2; }
command -v pg_restore >/dev/null 2>&1 || { echo 'restore: pg_restore is not installed' >&2; exit 2; }

db_url="${GP_DB_ADMIN_URL:-${DATABASE_URL:-}}"
if [ -z "$db_url" ]; then
  echo 'restore: DATABASE_URL (or GP_DB_ADMIN_URL) is not set' >&2
  exit 2
fi

temp_db="${GP_RESTORE_TEMP_DB_NAME:-gp_restore_verify_$(date -u +%Y%m%dT%H%M%S)_$$}"
if ! [[ "$temp_db" =~ ^[A-Za-z_][A-Za-z0-9_]*$ ]]; then
  echo 'restore: GP_RESTORE_TEMP_DB_NAME is not a valid database name' >&2
  exit 2
fi
if [ "$temp_db" = "$target_db" ]; then
  echo 'restore: the verification database cannot be the target database' >&2
  exit 2
fi

assignments="$(DB_URL_FOR_RESTORE="$db_url" python3 - <<'PY'
import os
import shlex
from urllib.parse import unquote, urlsplit

u = urlsplit(os.environ['DB_URL_FOR_RESTORE'])
host = unquote(u.hostname or 'localhost')
port = u.port or 5432
user = unquote(u.username or '')
password = unquote(u.password or '')
admin_db = unquote(u.path.lstrip('/')) or 'postgres'
print('PGHOST=' + shlex.quote(host))
print('PGPORT=' + shlex.quote(str(port)))
print('PGUSER=' + shlex.quote(user))
print('PGPASSWORD=' + shlex.quote(password))
print('RESTORE_ADMIN_DB=' + shlex.quote(admin_db))
PY
)" || { echo 'restore: could not parse the database URL' >&2; exit 2; }
eval "$assignments"
unset DB_URL_FOR_RESTORE

scratch=()
cleanup() {
  if [ "${GP_RESTORE_KEEP_TEMP:-0}" != '1' ]; then
    PGDATABASE="$RESTORE_ADMIN_DB" psql -v ON_ERROR_STOP=1 -q \
      -c "DROP DATABASE IF EXISTS \"$temp_db\"" >/dev/null 2>&1 || true
  fi
  for f in "${scratch[@]:-}"; do
    [ -n "$f" ] && rm -f -- "$f"
  done
}
trap cleanup EXIT

# Verify the checksum before touching any database. A mismatched backup is a
# corrupted backup, not one to "try anyway".
checksum_file="$backup.sha256"
if [ -r "$checksum_file" ]; then
  (cd "$(dirname "$backup")" && sha256sum -c "$(basename "$checksum_file")" >/dev/null 2>&1) || {
    echo 'restore: backup checksum does not match' >&2
    exit 1
  }
else
  echo 'restore: NOTE no checksum file found for this backup'
fi

work="$backup"
if [[ "$work" == *.enc ]]; then
  command -v openssl >/dev/null 2>&1 || { echo 'restore: openssl is not installed' >&2; exit 2; }
  if [ -z "${BACKUP_ENCRYPTION_PASSPHRASE:-}" ]; then
    echo 'restore: encrypted backup needs BACKUP_ENCRYPTION_PASSPHRASE' >&2
    exit 2
  fi
  decrypted="$(mktemp "${TMPDIR:-/tmp}/gp-restore.XXXXXX")"
  openssl enc -d -aes-256-cbc -pbkdf2 -iter 100000 \
    -pass env:BACKUP_ENCRYPTION_PASSPHRASE -in "$work" -out "$decrypted"
  scratch+=("$decrypted")
  work="$decrypted"
fi
if [[ "$work" == *.gz ]]; then
  decompressed="$(mktemp "${TMPDIR:-/tmp}/gp-restore.XXXXXX")"
  gzip -dc "$work" > "$decompressed"
  scratch+=("$decompressed")
  work="$decompressed"
fi

create_db() {
  local name="$1"
  PGDATABASE="$RESTORE_ADMIN_DB" psql -v ON_ERROR_STOP=1 -q \
    -c "CREATE DATABASE \"$name\"" >/dev/null
}

# backup-db.sh writes a custom-format archive. Reject a plain-text or gzipped
# file that survived decompression with a clear error instead of a cryptic
# pg_restore failure after the scratch database has been created.
if ! pg_restore -l "$work" >/dev/null 2>&1; then
  echo 'restore: backup is not a PostgreSQL custom-format archive' >&2
  exit 2
fi

create_db "$temp_db"
echo "restore: verifying in temporary database $temp_db"
PGDATABASE="$temp_db" pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error -d "$temp_db" "$work"

tables="$(PGDATABASE="$temp_db" psql -Atc \
  "SELECT count(*) FROM information_schema.tables WHERE table_schema NOT IN ('pg_catalog','information_schema')" | tr -d ' ')"
if [ -z "$tables" ] || [ "$tables" = '0' ]; then
  echo 'restore: verification failed; the restored database has no tables' >&2
  exit 1
fi
echo "restore: verified $tables tables"
echo 'restore: per-table row counts (estimate):'
PGDATABASE="$temp_db" psql -Atc \
  "SELECT schemaname || '.' || relname || ' = ' || n_live_tup FROM pg_stat_user_tables ORDER BY 1"

if [ -z "$target_db" ]; then
  echo 'restore: verification only; no target database was written'
  exit 0
fi

echo "restore: restoring into explicitly confirmed target database"
PGDATABASE="$target_db" pg_restore --clean --if-exists --no-owner --no-privileges --exit-on-error \
  -d "$target_db" "$work"
echo 'restore: target restore complete'
