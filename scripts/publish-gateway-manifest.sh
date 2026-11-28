#!/usr/bin/env bash
# Publish the current demo gateway origin to the stable endpoint manifest.
#
# Free localhost.run hostnames rotate, so the APK reads this manifest at boot
# and follows rotations without a rebuild. The manifest is a public gist; `gh`
# must be authenticated with the `gist` scope. A value saved in Settings on a
# device always wins over the manifest.
set -euo pipefail

BASE="${1:-}"
GIST_ID="${GP_GIST_ID:-c1ca08d2f22fd99d521693cb48974b4f}"
OWNER="${GP_GIST_OWNER:-anya12forger12-max}"
FILE=gateway-manifest.json

case "$BASE" in
  https://*) ;;
  *) echo "usage: $0 https://<current-gateway-host>" >&2; exit 2 ;;
esac

if [[ -n "${GP_SKIP_HEALTH:-}" ]]; then
  echo "skipping health check (GP_SKIP_HEALTH set)"
else
  code=$(curl -s -o /dev/null -w '%{http_code}' --max-time 15 "${BASE%/}/v1/health" || true)
  if [[ "$code" != "200" ]]; then
    echo "refusing to publish: ${BASE}/v1/health returned ${code:-no-response}" >&2
    exit 1
  fi
fi

manifest=$(mktemp)
trap 'rm -f "$manifest"' EXIT
printf '{"version":1,"apiBase":"%s","realtimePath":"/ws"}\n' "${BASE%/}" > "$manifest"

gh gist edit "$GIST_ID" --filename "$FILE" "$manifest" > /dev/null

echo "published ${BASE%/}"
echo "https://gist.githubusercontent.com/${OWNER}/${GIST_ID}/raw/${FILE}"
