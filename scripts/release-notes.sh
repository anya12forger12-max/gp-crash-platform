#!/usr/bin/env bash
# Structured release notes from conventional commits.
#
# OPENCODE_VERSION_CONTROL_PROMPT.md §6 requires Features / Bug Fixes /
# Performance / Security & Refactoring sections and a SHA-256 table for the APK
# and the OTA bundle. A flat `git log` dump (what release.yml used to publish)
# makes a release impossible to skim and omits the hashes users need to verify
# a sideloaded APK.
#
# Usage: RELEASE_APK=<path> RELEASE_BUNDLE=<path> bash scripts/release-notes.sh <tag> [out.md]
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

TAG="${1:?usage: release-notes.sh <tag> [out.md]}"
OUT="${2:-}"

PREV="$(git describe --tags --abbrev=0 "${TAG}^" 2>/dev/null || true)"
if [ -n "$PREV" ]; then
  RANGE="${PREV}..${TAG}"
else
  RANGE="$TAG"
fi

features=()
fixes=()
perf=()
other=()
while IFS= read -r subject; do
  [ -n "$subject" ] || continue
  # `feat(scope): ...`, `fix!: ...`, `chore: ...` — unknown formats stay in
  # "other" rather than being dropped from the release notes.
  type=""
  if [[ "$subject" == *:* ]]; then
    prefix="${subject%%:*}"
    if [[ "$prefix" =~ ^([a-z]+) ]]; then
      type="${BASH_REMATCH[1]}"
    fi
  fi
  case "$type" in
    feat) features+=("- $subject") ;;
    fix) fixes+=("- $subject") ;;
    perf) perf+=("- $subject") ;;
    *) other+=("- $subject") ;;
  esac
done < <(git log "$RANGE" --pretty=format:%s --no-merges)

emit() {
  local title="$1"
  shift
  if [ "$#" -gt 0 ]; then
    printf '%s\n\n' "$title"
    printf '%s\n' "$@"
    printf '\n'
  fi
}

{
  echo "## ${TAG}"
  echo ""
  echo "Commits since ${PREV:-initial}."
  echo ""
  emit '### 🚀 Features' "${features[@]}"
  emit '### 🐛 Bug Fixes' "${fixes[@]}"
  emit '### ⚡ Performance Improvements' "${perf[@]}"
  emit '### 🔒 Security & Refactoring' "${other[@]}"

  if [ -n "${RELEASE_APK:-}" ] || [ -n "${RELEASE_BUNDLE:-}" ]; then
    echo '### SHA-256 checksums'
    echo ""
    echo '| File | Format | SHA-256 Checksum |'
    echo '|---|---|---|'
    if [ -n "${RELEASE_APK:-}" ] && [ -f "$RELEASE_APK" ]; then
      printf '| %s | Standalone Android APK | `%s` |\n' \
        "$(basename "$RELEASE_APK")" "$(sha256sum "$RELEASE_APK" | awk '{print $1}')"
    fi
    if [ -n "${RELEASE_BUNDLE:-}" ] && [ -f "$RELEASE_BUNDLE" ]; then
      printf '| %s | OTA Hot Update | `%s` |\n' \
        "$(basename "$RELEASE_BUNDLE")" "$(sha256sum "$RELEASE_BUNDLE" | awk '{print $1}')"
    fi
    echo ""
  fi
} > "${OUT:-/dev/stdout}"
