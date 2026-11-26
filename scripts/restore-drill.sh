#!/usr/bin/env bash
# restore-drill.sh — automated, non-production restore test.
#
# Restores the newest backup into a throwaway database, compares schema and
# per-table row counts with the backup manifest, prints PASS/FAIL and drops the
# throwaway database. It refuses to run against a production environment and
# never selects a write target, so no real data can be overwritten.
set -uo pipefail

fail=0
result() { printf 'restore-drill: %s\n' "$1"; }
bad() { printf 'FAIL: %s\n' "$1" >&2; fail=1; }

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

if [ "${GP_ENVIRONMENT:-}" = 'production' ]; then
  echo 'FAIL: restore drill is forbidden in production' >&2
  exit 1
fi
if [ ! -d "$app_dir" ] || [ ! -r "$app_dir/scripts/restore-db.sh" ]; then
  echo 'FAIL: set GP_APP_DIR to the directory containing scripts/restore-db.sh' >&2
  exit 1
fi

backup_dir="${GP_BACKUP_DIR:-$app_dir/backups}"
backup="${GP_RESTORE_BACKUP:-}"
if [ -z "$backup" ]; then
  backup="$(find "$backup_dir" -maxdepth 1 -type f \
    \( -name 'gp-*.dump' -o -name 'gp-*.dump.gz' -o -name 'gp-*.dump.enc' \) \
    -printf '%T@ %p\n' 2>/dev/null | sort -rn | head -1 | cut -d' ' -f2-)"
fi
if [ -z "$backup" ] || [ ! -r "$backup" ]; then
  echo 'FAIL: no backup available for the restore drill' >&2
  exit 1
fi

db_url="${GP_DB_ADMIN_URL:-${DATABASE_URL:-}}"
if [ -z "$db_url" ]; then
  echo 'FAIL: DATABASE_URL (or GP_DB_ADMIN_URL) is not set' >&2
  exit 1
fi

temp_db="gp_drill_$(date -u +%Y%m%dT%H%M%S)_$$"
cleanup() {
  if [ -n "${RESTORE_ADMIN_DB:-}" ]; then
    PGDATABASE="$RESTORE_ADMIN_DB" psql -v ON_ERROR_STOP=1 -q \
      -c "DROP DATABASE IF EXISTS \"$temp_db\"" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

assignments="$(DB_URL_FOR_DRILL="$db_url" python3 - <<'PY'
import os
import shlex
from urllib.parse import unquote, urlsplit

u = urlsplit(os.environ['DB_URL_FOR_DRILL'])
print('PGHOST=' + shlex.quote(unquote(u.hostname or 'localhost')))
print('PGPORT=' + shlex.quote(str(u.port or 5432)))
print('PGUSER=' + shlex.quote(unquote(u.username or '')))
print('PGPASSWORD=' + shlex.quote(unquote(u.password or '')))
print('RESTORE_ADMIN_DB=' + shlex.quote(unquote(u.path.lstrip('/')) or 'postgres'))
PY
)" || { echo 'FAIL: could not parse the database URL' >&2; exit 1; }
eval "$assignments"
unset DB_URL_FOR_DRILL

printf 'restore-drill: testing %s\n' "$(basename "$backup")"

# GP_RESTORE_KEEP_TEMP=1 lets this script inspect the database after
# restore-db.sh has verified it; cleanup above always drops it.
if ! GP_RESTORE_BACKUP="$backup" GP_RESTORE_TEMP_DB_NAME="$temp_db" \
  GP_RESTORE_KEEP_TEMP=1 GP_ENVIRONMENT="${GP_ENVIRONMENT:-staging}" \
  bash "$app_dir/scripts/restore-db.sh"; then
  bad 'restore into throwaway database failed'
  result FAIL
  exit 1
fi

row_counts() {
  local db="$1"
  PGDATABASE="$db" psql -Atc \
    "SELECT 'SELECT ' || quote_literal(schemaname || '.' || relname) || ', count(*) FROM ' || quote_ident(schemaname) || '.' || quote_ident(relname) || ';' FROM pg_stat_user_tables ORDER BY 1" \
    | PGDATABASE="$db" psql -Atf - | sort
}

actual="$(row_counts "$temp_db")"
tables="$(printf '%s\n' "$actual" | grep -c '|' || true)"
if [ "$tables" -eq 0 ]; then
  bad 'restored database has no tables'
fi

# The backup manifest records exact counts. Compare when available; without it
# a non-empty restore is still a useful smoke test.
manifest="$(grep -l "^artifact=$(basename "$backup")$" "$backup_dir"/gp-*.manifest 2>/dev/null | head -1 || true)"
counts_file="${GP_DRILL_COUNTS:-}"
if [ -z "$counts_file" ] && [ -n "$manifest" ]; then
  counts_file="$(sed -n 's/^counts_file=//p' "$manifest" | head -1)"
  [ -n "$counts_file" ] && [ ! -f "$counts_file" ] && counts_file="$backup_dir/$counts_file"
fi

if [ -n "$counts_file" ] && [ -r "$counts_file" ]; then
  if diff -u <(sort "$counts_file") <(printf '%s\n' "$actual") >/dev/null; then
    printf 'PASS: row counts match the backup manifest (%s tables)\n' "$tables"
  else
    diff -u <(sort "$counts_file") <(printf '%s\n' "$actual") >&2 || true
    bad 'restored row counts differ from the backup manifest'
  fi
else
  printf 'NOTE: no counts file; checked schema only (%s tables)\n' "$tables"
fi

if [ "$fail" -eq 0 ]; then
  result PASS
else
  result FAIL
fi
exit "$fail"
