#!/usr/bin/env bash
# Win2x container entrypoint.
#
# The upstream app's canonical schema is data.sql (25 tables). The two Laravel
# migrations only create `users` and `password_resets`, so a fresh `docker
# compose up` previously left an empty database and every page returned 500
# with "Table 'win2x.settings' doesn't exist".
#
# Import the dump exactly once, on an empty database. It contains DROP TABLE
# statements, so it must never be replayed against an existing install.
set -euo pipefail

db_host="${DB_HOST:-mysql}"
db_port="${DB_PORT:-3306}"
db_name="${DB_DATABASE:-win2x}"
db_user="${DB_USERNAME:-win2x}"
db_pass="${DB_PASSWORD:-win2x}"

mysql_cmd=(mysql --host="$db_host" --port="$db_port" --user="$db_user" --password="$db_pass" "$db_name")
ping_cmd=(mysqladmin ping --host="$db_host" --port="$db_port" --user="$db_user" --password="$db_pass" --silent)

echo "[win2x] waiting for MySQL at ${db_host}:${db_port} ..."
for _ in $(seq 1 90); do
  if "${ping_cmd[@]}" >/dev/null 2>&1; then
    break
  fi
  if [ "$_" -eq 90 ]; then
    echo "[win2x] MySQL did not become ready in time" >&2
    exit 1
  fi
  sleep 1
done

if "${mysql_cmd[@]}" -e 'SELECT 1 FROM `settings` LIMIT 1' >/dev/null 2>&1; then
  echo "[win2x] schema already present; leaving existing data untouched"
else
  echo "[win2x] importing bundled schema from data.sql ..."
  "${mysql_cmd[@]}" < data.sql
  echo "[win2x] schema imported"
fi

# Compose passes APP_KEY as an empty string when WIN2X_APP_KEY is unset.
# Generate a key and write it to .env, then export it so Apache inherits it.
if [ -z "${APP_KEY:-}" ]; then
  if [ ! -f .env ]; then
    cp .env.example .env
  fi
  key="$(php artisan key:generate --show 2>/dev/null | tail -n 1)"
  if [[ "$key" == base64:* ]]; then
    if grep -q '^APP_KEY=' .env; then
      sed -i "s|^APP_KEY=.*|APP_KEY=${key}|" .env
    else
      printf 'APP_KEY=%s\n' "$key" >> .env
    fi
    export APP_KEY="$key"
    echo "[win2x] generated application key"
  else
    echo "[win2x] WARNING: could not generate APP_KEY; set WIN2X_APP_KEY" >&2
  fi
fi

# Legacy installations import data.sql instead of running Laravel migrations.
# Create the provably-fair audit table idempotently before serving requests.
if ! php artisan fair:prepare --no-interaction; then
  echo "[win2x] WARNING: could not prepare provably-fair audit table" >&2
fi

# Invalidate sessions committed by a previous build (or left in a mounted
# volume) so no deploy can restore a logged-in session from the image.
echo "[win2x] invalidating sessions from the previous deployment ..."
if ! php artisan sessions:invalidate --no-interaction; then
  echo "[win2x] WARNING: session invalidation failed; check SESSION_DRIVER" >&2
fi

exec apache2-foreground
