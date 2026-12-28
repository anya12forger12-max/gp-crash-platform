#!/usr/bin/env bash
# Generate a self-signed certificate for local HTTPS testing.
# For production, use a publicly trusted certificate instead.
#
# Usage: ./scripts/gen-self-signed-cert.sh [output-dir]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT="${1:-$ROOT/certs}"

if ! command -v openssl >/dev/null 2>&1; then
  echo "error: openssl is required" >&2
  exit 1
fi

mkdir -p "$OUT"
chmod 700 "$OUT"

openssl req -x509 -newkey rsa:2048 -nodes -sha256 -days 365 \
  -keyout "$OUT/privkey.pem" \
  -out "$OUT/fullchain.pem" \
  -subj "/CN=localhost" \
  -addext "subjectAltName=DNS:localhost,IP:127.0.0.1" 2>/dev/null

chmod 600 "$OUT/privkey.pem"
chmod 644 "$OUT/fullchain.pem"

echo "Self-signed certificate written to $OUT"
echo "Browsers will warn until you trust it - local testing only."
