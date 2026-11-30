#!/usr/bin/env bash
# Verify the published signed APK on a real Android device when one is attached.
# The emulator is ignored so a shared emulator cannot satisfy this check.
set -euo pipefail

ADB=/home/anya/.android-sdk/platform-tools/adb
APK=${GP_APK:-/home/anya/rudra/gp-aviator-release.apk}
# Published artifact pin (ops/PUBLIC-APK-LINK.md). Override only when verifying
# a deliberately different build with GP_EXPECTED_SHA256 and GP_EXPECTED_CERT.
EXPECTED_SHA256=${GP_EXPECTED_SHA256:-d588536aff04d0aad4be44539dae57630265a7629c0953becf9119b57c929677}
EXPECTED_CERT=${GP_EXPECTED_CERT:-a8b758c357110b3e6b72634f41ccf7c204f6b13914494a5f0d36d8688cb01bc0}
CDP_PORT=${GP_DEVICE_CDP_PORT:-9224}
WAIT=${GP_DEVICE_WAIT_SECONDS:-0}
VERIFY_DIR=/home/anya/gp-device-verify
SERIAL=${GP_DEVICE_SERIAL:-}

if [ ! -f "$APK" ]; then
  echo "error: APK not found: $APK" >&2
  exit 1
fi

if [ -z "$SERIAL" ]; then
  attempts=$((WAIT + 1))
  for _ in $(seq 1 "$attempts"); do
    SERIAL=$($ADB devices | awk '$2 == "device" && $1 !~ /^emulator-/ { print $1; exit }')
    [ -n "$SERIAL" ] && break
    [ "$WAIT" -eq 0 ] && break
    sleep 1
  done
fi
if [ -z "$SERIAL" ]; then
  echo "error: no physical device attached; $ADB devices shows only emulators" >&2
  echo "hint: set GP_DEVICE_SERIAL or run with GP_DEVICE_WAIT_SECONDS=<seconds>" >&2
  exit 1
fi

actual_sha256=$(sha256sum "$APK" | awk '{print $1}')
if [ "$actual_sha256" != "$EXPECTED_SHA256" ]; then
  echo "error: APK checksum mismatch: expected $EXPECTED_SHA256, got $actual_sha256" >&2
  exit 1
fi

certs=$(/home/anya/.android-sdk/build-tools/35.0.0/apksigner verify --print-certs "$APK" 2>/dev/null)
if ! grep -q "Signer #1 certificate SHA-256 digest: $EXPECTED_CERT" <<<"$certs"; then
  echo "error: APK signer certificate does not match the published identity" >&2
  exit 1
fi
printf 'apk_sha256=%s\n' "$actual_sha256"

$ADB -s "$SERIAL" wait-for-device
$ADB forward --remove "tcp:$CDP_PORT" >/dev/null 2>&1 || true
$ADB -s "$SERIAL" forward --remove "tcp:$CDP_PORT" >/dev/null 2>&1 || true
$ADB -s "$SERIAL" uninstall com.gp.crash >/dev/null 2>&1 || true
$ADB -s "$SERIAL" install -r "$APK" >/dev/null
$ADB -s "$SERIAL" shell am start -n com.gp.crash/.MainActivity >/dev/null

socket=""
for _ in $(seq 1 30); do
  socket=$($ADB -s "$SERIAL" shell cat /proc/net/unix 2>/dev/null | \
    grep -o '@webview_devtools_remote_[0-9]*' | head -1 | tr -d '@' || true)
  [ -n "$socket" ] && break
  sleep 1
done
if [ -z "$socket" ]; then
  echo "error: WebView DevTools socket did not appear on $SERIAL" >&2
  exit 1
fi

$ADB -s "$SERIAL" forward "tcp:$CDP_PORT" "localabstract:$socket" >/dev/null

export PATH=/home/anya/rudra/node/bin:$PATH
export GP_CDP_PORT="$CDP_PORT"
printf 'device=%s\n' "$SERIAL"

# A page reload can leave the CDP frame mid-navigation; retry once before
# treating a transient evaluation failure as a device problem.
run_verify() {
  local n=1
  until "$@"; do
    [ "$n" -ge 3 ] && return 1
    n=$((n + 1))
    sleep 4
  done
}
run_verify node "$VERIFY_DIR/pointer-verify.mjs"
sleep 3
run_verify node "$VERIFY_DIR/runtime-verify.mjs"
printf 'version=%s\n' "$($ADB -s "$SERIAL" shell dumpsys package com.gp.crash | grep -m1 versionCode | tr -d '\r')"
