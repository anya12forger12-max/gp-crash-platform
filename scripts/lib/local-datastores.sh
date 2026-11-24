#!/usr/bin/env bash
# Shared datastore bootstrap for gates that need real Postgres and/or Redis.
#
# The Docker path remains the default in CI and on developer machines with a
# daemon. This helper only takes over when Docker is unavailable, so the same
# gate can still run against local services that are already installed. In that
# mode it uses a uniquely named throwaway database and a dedicated Redis logical
# database, never the caller's default schema or DB 0.

# Connection to a local Postgres instance with CREATEDB rights. Override these
# when the local installation differs; the defaults match the documented local
# development setup used by this repository.
LOCAL_PG_ADMIN_URL="${GP_LOCAL_PG_ADMIN_URL:-postgres://gaming@127.0.0.1:5432/gaming}"
LOCAL_REDIS_URL="${GP_LOCAL_REDIS_URL:-redis://127.0.0.1:6379}"
LOCAL_REDIS_DB="${GP_LOCAL_REDIS_DB:-15}"

red()   { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }

# Node is installed outside the default PATH in some sandboxes. Prefer the
# normal PATH, then the common user-local install, without hard-coding a home
# directory into the repository.
ensure_node_toolchain() {
  local search_root="${1:-$PWD}"

  if command -v node >/dev/null 2>&1 \
     && command -v npm >/dev/null 2>&1 \
     && command -v npx >/dev/null 2>&1; then
    return 0
  fi

  local bin dir
  # A user-local toolchain may live anywhere above the checkout (this sandbox
  # keeps it a few directories up), so walk ancestors before the usual system
  # locations instead of hard-coding one developer's home directory.
  dir="$search_root"
  for _ in $(seq 1 8); do
    for bin in "$dir/node/bin" "$dir/bin"; do
      if [[ -x "$bin/node" && -x "$bin/npm" && -x "$bin/npx" ]]; then
        export PATH="$bin:$PATH"
        return 0
      fi
    done
    [[ "$dir" == "/" ]] && break
    dir="$(dirname "$dir")"
  done

  for bin in "${HOME:-}/node/bin" /usr/local/bin /usr/bin; do
    if [[ -x "$bin/node" && -x "$bin/npm" && -x "$bin/npx" ]]; then
      export PATH="$bin:$PATH"
      return 0
    fi
  done

  red "node, npm and npx are required for the integration gates"
  return 1
}

# A Docker client without a reachable daemon is not usable. Check both so the
# fallback does not fire only to fail on the first `docker run`.
docker_usable() {
  command -v docker >/dev/null 2>&1 && docker info >/dev/null 2>&1
}

require_local_pg_tools() {
  if ! command -v psql >/dev/null 2>&1; then
    red "local fallback requires psql on PATH (or install Docker)"
    return 1
  fi
  return 0
}

require_local_datastore_tools() {
  local missing=0
  require_local_pg_tools || missing=1
  if ! command -v redis-cli >/dev/null 2>&1; then
    red "local fallback requires redis-cli on PATH (or install Docker)"
    missing=1
  fi
  return "$missing"
}

local_pg_ready() {
  command -v psql >/dev/null 2>&1 \
    && psql "$LOCAL_PG_ADMIN_URL" -v ON_ERROR_STOP=1 -tAc "SELECT 1" >/dev/null 2>&1
}

local_redis_ready() {
  command -v redis-cli >/dev/null 2>&1 \
    && redis-cli -u "$LOCAL_REDIS_URL" ping 2>/dev/null | grep -q PONG
}

new_database_name() {
  local prefix="$1"
  printf '%s_%s_%s' "$prefix" "$(date +%s)" "$$" | tr -cd '[:alnum:]_'
}

# Strip any search_path option from the admin URL: the throwaway database is
# addressed directly, and each service migration selects its own schema.
database_url_for() {
  local base="${LOCAL_PG_ADMIN_URL%%\?*}"
  printf '%s/%s' "${base%/*}" "$1"
}

redis_url_for_db() {
  local base="${LOCAL_REDIS_URL%%\?*}"
  printf '%s/%s' "${base%/}" "${1:-$LOCAL_REDIS_DB}"
}

create_local_database() {
  local name="$1"
  psql "$LOCAL_PG_ADMIN_URL" -v ON_ERROR_STOP=1 -q \
    -c "DROP DATABASE IF EXISTS \"$name\"" >/dev/null 2>&1 || true
  psql "$LOCAL_PG_ADMIN_URL" -v ON_ERROR_STOP=1 -q \
    -c "CREATE DATABASE \"$name\"" >/dev/null
}

drop_local_database() {
  local name="$1"
  psql "$LOCAL_PG_ADMIN_URL" -v ON_ERROR_STOP=1 -q \
    -c "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE datname = '$name' AND pid <> pg_backend_pid()" \
    >/dev/null 2>&1 || true
  psql "$LOCAL_PG_ADMIN_URL" -v ON_ERROR_STOP=1 -q \
    -c "DROP DATABASE IF EXISTS \"$name\"" >/dev/null 2>&1 || true
}

require_empty_local_redis_db() {
  local db="${1:-$LOCAL_REDIS_DB}"
  local size
  size="$(redis-cli -u "$LOCAL_REDIS_URL" -n "$db" dbsize 2>/dev/null | tr -d '[:space:]')"
  if [[ "${size:-1}" != "0" ]]; then
    red "Redis DB $db is not empty; set GP_LOCAL_REDIS_DB to an unused logical database"
    return 1
  fi
  return 0
}

flush_local_redis_db() {
  redis-cli -u "$LOCAL_REDIS_URL" -n "${1:-$LOCAL_REDIS_DB}" FLUSHDB >/dev/null
}

# Run SQL against whichever Postgres the active mode uses.
pg_query() {
  local sql="$1"
  if [[ "${DATASTORE_MODE:-docker}" == "docker" ]]; then
    docker exec "${PG_CONTAINER:-gp-migrate-check}" psql -U gp -d gp -tAc "$sql"
  else
    psql "${DATABASE_URL:-$LOCAL_PG_ADMIN_URL}" -v ON_ERROR_STOP=1 -tAc "$sql"
  fi
}
