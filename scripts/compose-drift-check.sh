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

# Generate in a throwaway copy of the WORKING TREE, not a worktree of HEAD.
# The generator reads service Dockerfiles, package.json, shared config and each
# service's env.ts; generating from HEAD made an uncommitted change to any of
# those inputs invisible, so the gate could pass on a stale Compose file.
scratch="$tmp/repo"
mkdir -p "$scratch"
tar --exclude=.git --exclude=node_modules --exclude=dist -cf - . | tar -xf - -C "$scratch"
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
