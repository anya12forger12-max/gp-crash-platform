#!/usr/bin/env bash
# release-id.sh — a single, human-readable id for one immutable release.
#
# Format: <12-char commit sha>-<UTC timestamp>, e.g. 1a2b3c4d5e6f-20261126T120000Z.
# It is derived only from the checked-out commit and the clock, so it contains
# no secrets and the same inputs always produce the same id. Set
# GP_RELEASE_TIMESTAMP (ISO-8601 basic UTC) to make the output reproducible in
# tests, and GP_GIT_SHA when running outside a checkout.
set -euo pipefail

sha="${GP_GIT_SHA:-}"
if [ -z "$sha" ]; then
  if ! sha="$(git rev-parse --verify HEAD 2>/dev/null)"; then
    echo "release-id: cannot resolve HEAD; set GP_GIT_SHA" >&2
    exit 1
  fi
fi

# Accept a full sha or a sha already shortened by the caller, but nothing else:
# a release id must never inherit a branch name or an arbitrary user string.
if ! [[ "$sha" =~ ^[0-9a-fA-F]{7,40}$ ]]; then
  echo "release-id: GP_GIT_SHA must be 7-40 hex characters" >&2
  exit 1
fi
sha="${sha:0:12}"

if [ -n "${GP_RELEASE_TIMESTAMP:-}" ]; then
  stamp="$GP_RELEASE_TIMESTAMP"
  if ! [[ "$stamp" =~ ^[0-9]{8}T[0-9]{6}Z$ ]]; then
    echo "release-id: GP_RELEASE_TIMESTAMP must look like 20261126T120000Z" >&2
    exit 1
  fi
else
  stamp="$(date -u +%Y%m%dT%H%M%SZ)"
fi

printf '%s-%s\n' "$(printf '%s' "$sha" | tr 'A-F' 'a-f')" "$stamp"
