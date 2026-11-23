#!/usr/bin/env bash
# Enforce the version-control prompt's migration naming for new migrations:
#
#   services/<service>/migrations/YYYYMMDDHHMMSS_description.sql
#
# Why legacy files are grandfathered: node-pg-migrate records the migration NAME
# (filename without extension) in pgm_migrations. Renaming an already-applied
# migration makes every deployed database try to apply it again, which fails on
# "relation already exists" or, worse, silently re-seeds data. The historical
# NNN_name.cjs files therefore keep their names; every migration added from now
# on must use a timestamp-prefixed .sql file.
#
# .sql (rather than .cjs) is required by the prompt and is fully supported by
# node-pg-migrate 7: it reads "-- up migration" / "-- down migration" markers
# and refuses to register a down migration when the marker is missing. That
# gives us the prompt's rollback requirement without hand-written JS.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
red() { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }

fail=0
checked=0
legacy=0
declare -A seen=()

while IFS= read -r file; do
  rel="${file#"$ROOT/"}"
  base="$(basename "$file")"
  service="$(basename "$(dirname "$(dirname "$file")")")"

  # Grandfathered: NNN_description.cjs. Must still have an up and a down.
  if [[ "$base" =~ ^[0-9]{3}_[a-z0-9_]+\.cjs$ ]]; then
    legacy=$((legacy + 1))
    if ! grep -qE 'module\.exports[[:space:]]*=[[:space:]]*\{[^}]*\b(up|down)\b|exports\.(up|down)' "$file"; then
      red "legacy migration missing an up/down export: $rel"
      fail=1
    fi
    continue
  fi

  checked=$((checked + 1))
  if [[ ! "$base" =~ ^[0-9]{14}_[a-z0-9_]+\.sql$ ]]; then
    red "migration must be YYYYMMDDHHMMSS_description.sql: $rel"
    fail=1
    continue
  fi

  key="$service:${base:0:14}"
  if [[ -n "${seen[$key]:-}" ]]; then
    red "duplicate timestamp in $service: ${seen[$key]} and $base"
    fail=1
  fi
  seen[$key]="$base"

  if ! grep -qiE '^[[:space:]]*--[[:space:]-]*up[[:space:]]+migration' "$file"; then
    red "missing '-- up migration' marker: $rel"
    fail=1
  fi
  if ! grep -qiE '^[[:space:]]*--[[:space:]-]*down[[:space:]]+migration' "$file"; then
    red "missing '-- down migration' marker (rollback is mandatory): $rel"
    fail=1
  fi
done < <(find "$ROOT/services" -type f -path '*/migrations/*' \( -name '*.cjs' -o -name '*.sql' -o -name '*.js' -o -name '*.mjs' \) | sort)

if [[ $fail -ne 0 ]]; then
  exit 1
fi
green "migration naming OK ($checked new-format, $legacy grandfathered legacy)"
