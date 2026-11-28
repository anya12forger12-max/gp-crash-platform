#!/usr/bin/env bash
# Publish the backend-free static demo to a dedicated public repo, giving the
# demo a stable HTTPS URL that does not rotate with free tunnels.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO="${GP_STATIC_DEMO_REPO:-anya12forger12-max/gp-city-of-lights-demo}"
BRANCH="${GP_STATIC_DEMO_BRANCH:-main}"
BUILD="$ROOT/apps/web/dist-static"
TMP="$(mktemp -d /tmp/opencode/gp-static-demo-XXXXXX)"
trap 'rm -rf "$TMP"' EXIT

SITE_PATH="/$(echo "$REPO" | cut -d/ -f2)/"
cd "$ROOT"
GP_STATIC_BASE="$SITE_PATH" pnpm --filter @gp/web build:static-demo
cp "$BUILD/static-demo.html" "$BUILD/index.html"

git init -q -b "$BRANCH" "$TMP"
cp -R "$BUILD/." "$TMP/"
cd "$TMP"
git add -A
git -c user.name='GP Demo Bot' -c user.email='demo@users.noreply.github.com' commit -q -m "static demo $(date -u +%Y%m%dT%H%M%SZ)"
git remote add origin "https://github.com/${REPO}.git"
git push -q -f origin "$BRANCH"

# Idempotent: Pages stays enabled even when the repo already has a site.
echo '{"source":{"branch":"'"$BRANCH"'","path":"/"},"build_type":"legacy"}' |
  gh api -X POST "repos/${REPO}/pages" --input - >/dev/null 2>&1 || true

echo "https://$(echo "$REPO" | cut -d/ -f1).github.io/$(echo "$REPO" | cut -d/ -f2)/"
