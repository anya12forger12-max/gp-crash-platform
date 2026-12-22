#!/usr/bin/env bash
# Generate a VAPID key pair for browser Web Push.
# Requires backend dependencies (web-push) to be installed.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT/backend"

if ! node -e "require.resolve('web-push')" >/dev/null 2>&1; then
  echo "error: web-push is not installed - run 'npm ci' in $ROOT/backend first" >&2
  exit 1
fi

node --input-type=module -e '
import webpush from "web-push";
const keys = webpush.generateVAPIDKeys();
console.log("VAPID_PUBLIC_KEY=" + keys.publicKey);
console.log("VAPID_PRIVATE_KEY=" + keys.privateKey);
console.log("# Keep the private key secret; the public key is served to browsers.");
'
