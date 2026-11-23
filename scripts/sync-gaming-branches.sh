#!/usr/bin/env bash
# Mirror the standalone gaming repos into gp-crash-platform branches and replay
# any commits that were made directly on those branches.
#
# Usage:
#   GP_REMOTE=origin PUSH=1 bash scripts/sync-gaming-branches.sh
#
# Set PUSH=0 (default) for a dry run. Each target branch has a companion
# sync/gaming/<name> branch that records the last mirrored source commit, so
# subsequent runs only replay commits added on top of that mirror.
set -euo pipefail

GP_REMOTE="${GP_REMOTE:-origin}"
PUSH="${PUSH:-0}"
SYNC_NAMESPACE="sync/gaming"
REMOTE_REF="refs/remotes/gp-sync/remote"
SOURCE_REF="refs/gp-sync/source"

# name|source URL|source branch|target branch
MAPPINGS=(
  "aviator-crash|https://github.com/anya12forger12-max/aviator-crash.git|main|gaming/aviator-crash"
  "betika-bot|https://github.com/anya12forger12-max/Aviator-Automated-Betika-Bot.git|main|gaming/betika-bot"
  "win2x|https://github.com/anya12forger12-max/Win2x.git|main|gaming/win2x"
)

git fetch --no-tags -q "$GP_REMOTE" "+refs/heads/*:$REMOTE_REF/*"

push_plan=()

for mapping in "${MAPPINGS[@]}"; do
  IFS='|' read -r name url source_branch target_branch <<<"$mapping"
  target_ref="$REMOTE_REF/$target_branch"
  sync_ref="$REMOTE_REF/$SYNC_NAMESPACE/$name"
  src_ref="$SOURCE_REF/$name"

  echo "== $target_branch"
  git fetch --no-tags -q "$url" "+refs/heads/$source_branch:$src_ref"
  source_sha="$(git rev-parse "$src_ref")"
  echo "   source ${source_sha:0:12} $(git show -s --format=%s "$source_sha")"

  if ! git rev-parse -q --verify "$target_ref" >/dev/null; then
    echo "   target missing -> create from source"
    push_plan+=("$source_sha:refs/heads/$target_branch")
    push_plan+=("$source_sha:refs/heads/$SYNC_NAMESPACE/$name")
    continue
  fi
  target_sha="$(git rev-parse "$target_ref")"

  if git rev-parse -q --verify "$sync_ref" >/dev/null; then
    base="$(git rev-parse "$sync_ref")"
    echo "   base    ${base:0:12} (last mirror)"
  else
    base="$(git rev-list --max-parents=0 "$target_sha" | head -1)"
    echo "   base    ${base:0:12} (import commit, bootstrap)"
  fi

  if [ "$source_sha" = "$base" ]; then
    echo "   already up to date"
    continue
  fi

  local_commits="$(git rev-list --reverse "$base..$target_sha")"
  count="$(printf '%s\n' "$local_commits" | grep -c . || true)"
  echo "   replaying $count local commit(s)"

  worktree="$(mktemp -d "${TMPDIR:-/tmp}/gp-sync-worktree.XXXXXX")"
  git worktree add -q --detach "$worktree" "$source_sha"

  ok=1
  for commit in $local_commits; do
    subject="$(git show -s --format=%s "$commit")"
    if git -C "$worktree" cherry-pick --empty=drop "$commit" >/dev/null 2>&1; then
      echo "   + ${commit:0:12} $subject"
    else
      echo "   CONFLICT replaying ${commit:0:12} ($subject)" >&2
      git -C "$worktree" cherry-pick --abort >/dev/null 2>&1 || true
      ok=0
      break
    fi
  done

  if [ "$ok" -eq 0 ]; then
    git worktree remove --force "$worktree"
    echo "   left $target_branch unchanged; resolve manually" >&2
    exit 1
  fi

  result="$(git -C "$worktree" rev-parse HEAD)"
  git worktree remove --force "$worktree"

  if [ "$result" = "$target_sha" ]; then
    echo "   no branch changes"
  else
    push_plan+=("$result:refs/heads/$target_branch")
    echo "   result  ${result:0:12}"
  fi
  push_plan+=("$source_sha:refs/heads/$SYNC_NAMESPACE/$name")
done

if [ "${#push_plan[@]}" -eq 0 ]; then
  echo "Nothing to push."
  exit 0
fi

if [ "$PUSH" = "1" ]; then
  echo "Pushing ${#push_plan[@]} ref update(s)..."
  git push --atomic --force "$GP_REMOTE" "${push_plan[@]}"
else
  echo "Dry run; planned ref updates:"
  printf '   %s\n' "${push_plan[@]}"
fi
