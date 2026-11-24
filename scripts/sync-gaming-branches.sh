#!/usr/bin/env bash
# Review gate for the standalone gaming repositories.
#
# This script NO LONGER mirrors external code into target branches. Unattended
# force-pushes replaced reviewed history with whatever an external repository
# happened to contain at 03:00, and a compromised upstream could ship code
# straight into a protected branch. It now only fetches, verifies and reports:
#
#   * each source is pinned to a reviewed commit SHA (update the pin in a PR)
#   * every new upstream commit must carry a verifiable signature
#   * branch-local commits are replayed in a throwaway worktree as a dry run
#   * no refs are pushed, no branch is rewritten, no worktree is left behind
#
# Exit status is non-zero when a pin drifts, a signature is missing/bad, or a
# replay conflicts. CI turns that into an alert; a human reviews and opens a PR.
#
# Usage:
#   GP_REMOTE=origin bash scripts/sync-gaming-branches.sh
#   SYNC_REPORT=sync-gaming-report.md bash scripts/sync-gaming-branches.sh
set -euo pipefail

if [[ "${PUSH:-0}" = "1" ]]; then
  echo "PUSH=1 is no longer supported: this gate never writes to branches." >&2
  echo "Review the report, then open a PR with the upstream commits yourself." >&2
  exit 2
fi

GP_REMOTE="${GP_REMOTE:-origin}"
SYNC_NAMESPACE="sync/gaming"
# A fresh namespace: older runs left a `refs/gp-sync/source` ref that collides
# with `refs/gp-sync/source/<name>` on some checkouts.
REMOTE_REF="refs/remotes/gp-review/remote"
SOURCE_REF="refs/gp-review/source"

# name|source URL|source branch|target branch|reviewed source SHA (pin)
# The SHA is the last commit a human reviewed. Update it only in a reviewed PR.
# Observed with `git ls-remote <url> refs/heads/main` when these pins were set.
MAPPINGS=(
  "aviator-crash|https://github.com/anya12forger12-max/aviator-crash.git|main|gaming/aviator-crash|e170ea057b9db179972da4ef7c5a929d472c19a9"
  "betika-bot|https://github.com/anya12forger12-max/Aviator-Automated-Betika-Bot.git|main|gaming/betika-bot|9ca93db4bd2e806bced10c1fb57d1732f04a9c6b"
  "win2x|https://github.com/anya12forger12-max/Win2x.git|main|gaming/win2x|f3c56ec04081ea4cbb44dbafe52bc208e7ecbc08"
)

report=("# Gaming branch sync report (review only, no refs changed)")
add() { report+=("$*"); printf '%s\n' "$*"; }
fail=0
worktree=""

cleanup() {
  if [[ -n "$worktree" && -d "$worktree" ]]; then
    git worktree remove --force "$worktree" >/dev/null 2>&1 || true
  fi
}
trap cleanup EXIT

if ! git fetch --no-tags -q "$GP_REMOTE" "+refs/heads/*:$REMOTE_REF/*"; then
  add "**FETCH ERROR**: could not refresh local refs from $GP_REMOTE"
  fail=1
fi

for mapping in "${MAPPINGS[@]}"; do
  IFS='|' read -r name url source_branch target_branch pinned <<<"$mapping"
  target_ref="$REMOTE_REF/$target_branch"
  sync_ref="$REMOTE_REF/$SYNC_NAMESPACE/$name"
  src_ref="$SOURCE_REF/$name"

  echo "== $target_branch"
  if ! git fetch --no-tags -q "$url" "+refs/heads/$source_branch:$src_ref"; then
    add "- ${target_branch}: **FETCH ERROR** from ${url}"
    fail=1
    continue
  fi
  source_sha="$(git rev-parse "$src_ref")"
  add "- ${target_branch}: upstream ${source_sha:0:12} $(git show -s --format=%s "$source_sha")"

  if [[ "$source_sha" != "$pinned" ]]; then
    add "  **PIN DRIFT**: expected reviewed ${pinned:0:12}, got ${source_sha:0:12}. Do not import until a PR reviews and updates the pin."
    fail=1
  fi

  if ! git rev-parse -q --verify "$target_ref" >/dev/null; then
    add "  target branch is missing: bootstrap requires an explicit reviewed PR, not this gate."
    fail=1
    continue
  fi
  target_sha="$(git rev-parse "$target_ref")"

  if git rev-parse -q --verify "$sync_ref" >/dev/null; then
    base="$(git rev-parse "$sync_ref")"
  else
    base="$(git rev-list --max-parents=0 "$target_sha" | head -1)"
  fi

  # A commit with no signature, a bad signature, or an unknown signer cannot be
  # imported by an unattended job. `%G?` is G (good), B (bad), U (unknown key),
  # N (none), X (expired key), Y/X/R/E for other failures. Only G passes.
  if [[ "$source_sha" = "$base" ]]; then
    add "  already at reviewed source; no commits to verify"
    continue
  fi
  while read -r sha status; do
    [[ -n "$sha" ]] || continue
    if [[ "$status" != "G" ]]; then
      add "  **UNSIGNED/UNVERIFIED COMMIT** ${sha:0:12} (status $status): $(git show -s --format=%s "$sha")"
      fail=1
    fi
  done < <(git log --format='%H %G?' "$base..$source_sha")

  local_commits="$(git rev-list --reverse "$base..$target_sha")"
  count="$(printf '%s\n' "$local_commits" | grep -c . || true)"
  add "  ${count} local commit(s) would be replayed in a reviewed PR"

  if [[ -n "$local_commits" ]]; then
    worktree="$(mktemp -d "${TMPDIR:-/tmp}/gp-sync-worktree.XXXXXX")"
    git worktree add -q --detach "$worktree" "$source_sha"
    conflict=0
    for commit in $local_commits; do
      subject="$(git show -s --format=%s "$commit")"
      if git -C "$worktree" cherry-pick --empty=drop "$commit" >/dev/null 2>&1; then
        add "  + would replay ${commit:0:12} $subject"
      else
        add "  **REPLAY CONFLICT** ${commit:0:12} ($subject); resolve manually in a PR"
        git -C "$worktree" cherry-pick --abort >/dev/null 2>&1 || true
        conflict=1
        break
      fi
    done
    git worktree remove --force "$worktree"
    worktree=""
    [[ "$conflict" -eq 0 ]] || fail=1
  fi
done

if [[ "$fail" -ne 0 ]]; then
  add "FAIL: upstream changes require human review. No refs were pushed."
else
  add "PASS: source pins and signatures verified; no changes to import."
fi

if [[ -n "${SYNC_REPORT:-}" ]]; then
  printf '%s\n' "${report[@]}" > "$SYNC_REPORT"
  echo "report written to $SYNC_REPORT"
fi
if [[ -n "${GITHUB_STEP_SUMMARY:-}" ]]; then
  printf '%s\n' "${report[@]}" >> "$GITHUB_STEP_SUMMARY"
fi
exit "$fail"
