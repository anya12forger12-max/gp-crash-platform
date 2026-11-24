#!/usr/bin/env bash
# assets-check.sh — checklist 2.5a/2.5c: shipped artifact version equals tag.
# Verifies the published release APK's versionName (aapt) against the git tag.
# Opt-in (downloads ~50-150MB). Run: bash scripts/predeploy/assets-check.sh <tag> <apk-url>
set -euo pipefail
TAG="${1:?usage: assets-check.sh <tag e.g. v1.0.0> <apk-url>}"
APK_URL="${2:?usage: assets-check.sh <tag> <apk-url>}"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
APK="$TMP/app.apk"

echo "Downloading $APK_URL …"
curl -fsSL -o "$APK" "$APK_URL"

VERSION="$(aapt dump badging "$APK" 2>/dev/null | grep -o "versionName='[^']*'" | head -1 | cut -d"'" -f2 || true)"
if [ -z "$VERSION" ]; then
  echo "FAIL: could not read versionName from shipped APK"
  exit 1
fi
NORMALIZED="${TAG#apk-v}"
NORMALIZED="${NORMALIZED#v}"
echo "tag=$TAG shipped versionName=$VERSION"
if [ "$NORMALIZED" = "$VERSION" ]; then
  echo "PASS: shipped artifact matches tag"
  exit 0
fi
echo "FAIL: shipped artifact version ($VERSION) != tag ($TAG) — stale-asset release"
exit 1
