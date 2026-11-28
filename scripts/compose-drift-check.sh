#!/usr/bin/env bash
# Fail when the committed Compose files differ from what compose-generate.sh
# produces. PR #31 added a personalization block by hand to the generated stack
# file: it baked a dev database password and real secrets into the file, while
# the production compose and K8s manifests had no equivalent service.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT

for file in infra/docker-compose.stack.yml infra/docker-compose.prod.yml; do
  cp "$file" "$tmp/committed-$(basename "$file")"
done

# Generate in a temporary worktree of the current commit, so this check cannot
# dirty the tracked files even if generation fails partway through. Uncommitted
# changes to the generator itself are copied over explicitly.
scratch="$tmp/repo"
git worktree add --detach -q "$scratch" HEAD
trap 'git -C "$ROOT" worktree remove --force "$scratch" >/dev/null 2>&1 || true; rm -rf "$tmp"' EXIT
mkdir -p "$scratch/scripts"
cp scripts/compose-generate.sh "$scratch/scripts/"
(
  cd "$scratch"
  bash scripts/compose-generate.sh >/dev/null
)

status=0
for file in infra/docker-compose.stack.yml infra/docker-compose.prod.yml; do
  if ! diff -u "$tmp/committed-$(basename "$file")" "$scratch/$file"; then
    echo "compose drift FAILED: $file is not generated from the service schemas" >&2
    status=1
  fi
done
if [ "$status" -ne 0 ]; then
  exit 1
fi
echo "compose drift passed: committed Compose files match the generator"
