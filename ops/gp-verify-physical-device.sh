#!/usr/bin/env bash
# Verify the published signed APK on a real Android device when one is attached.
# The emulator is ignored so a shared emulator cannot satisfy this check.
set -euo pipefail

ADB=/home/anya/.android-sdk/platform-tools/adb
APK=${GP_APK:-/tmp/opencode/gp-final2/gp-aviator-release.apk}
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

/home/anya/.android-sdk/build-tools/35.0.0/apksigner verify --print-certs "$APK" >/dev/null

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
