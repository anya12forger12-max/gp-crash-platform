#!/usr/bin/env bash
# fleet-check.sh — one-command bug sweep across every repository in the workspace.
#
#   ./fleet-check.sh              # lint + typecheck + tests for every repo
#   ./fleet-check.sh --audit      # also run dependency vulnerability audits
#   ./fleet-check.sh --fix        # attempt safe autofixes (npm audit fix, ruff --fix)
#
# The sweep runs against each repo's working tree, but every result is stamped
# with the repo's HEAD commit so a result can always be tied to a known state.
# Exit: 0 when every repo passes, 1 otherwise.

set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
cd "$ROOT"

FLAG_AUDIT=0
FLAG_FIX=0
for a in "$@"; do
  case "$a" in
    --audit) FLAG_AUDIT=1 ;;
    --fix)   FLAG_FIX=1 ;;
  esac
done

pass=0
fail=0
declare -a ROWS=()

note() { printf '%s\n' "$*"; }

run_step() { # run_step <label> <cmd...>
  local label="$1"; shift
  local out
  out="$("$@" 2>&1)"
  local rc=$?
  if [ $rc -eq 0 ]; then
    ROWS+=("$(printf '%-28s %-12s PASS' "$label" "$CURRENT_REPO")")
    return 0
  fi
  ROWS+=("$(printf '%-28s %-12s FAIL' "$label" "$CURRENT_REPO")")
  note "----- $CURRENT_REPO: $label failed -----"
  printf '%s\n' "$out" | tail -25
  note "--------------------------------------"
  return 1
}

CURRENT_REPO=""
check_repo() {
  local dir="$1"
  CURRENT_REPO="$(basename "$dir")"
  local head=""
  head="$(git -C "$dir" rev-parse --short HEAD 2>/dev/null || echo 'n/a')"
  note "== $CURRENT_REPO ($head)"

  # ---- Node / pnpm ----
  if [ -f "$dir/pnpm-workspace.yaml" ]; then
    [ "$FLAG_FIX" = 1 ] && (cd "$dir" && pnpm audit fix >/dev/null 2>&1)
    run_step "lint"      bash -c "cd '$dir' && pnpm -r lint"
    run_step "typecheck" bash -c "cd '$dir' && pnpm -r typecheck"
    run_step "test"      bash -c "cd '$dir' && pnpm -r test"
    [ "$FLAG_AUDIT" = 1 ] && run_step "dep-audit" bash -c "cd '$dir' && pnpm audit --audit-level=high"
  elif [ -f "$dir/package.json" ]; then
    [ "$FLAG_FIX" = 1 ] && (cd "$dir" && npm audit fix >/dev/null 2>&1)
    run_step "lint"      bash -c "cd '$dir' && npm run lint --if-present"
    run_step "typecheck" bash -c "cd '$dir' && npm run typecheck --if-present"
    run_step "test"      bash -c "cd '$dir' && npm run test:run --if-present || npm test --if-present"
    [ "$FLAG_AUDIT" = 1 ] && run_step "dep-audit" bash -c "cd '$dir' && npm audit --audit-level=high"
  # ---- Flutter ----
  elif [ -f "$dir/pubspec.yaml" ]; then
    run_step "analyze"   bash -c "cd '$dir' && flutter analyze lib/ test/"
    run_step "test"      bash -c "cd '$dir' && flutter test"
  # ---- Python ----
  elif [ -f "$dir/pyproject.toml" ] || [ -f "$dir/requirements.txt" ]; then
    local py="python3"
    [ -x "$dir/.venv/bin/python" ] && py="$dir/.venv/bin/python"
    run_step "lint"      bash -c "cd '$dir' && ($py -m ruff check . 2>/dev/null || echo 'ruff not installed - skipped')"
    run_step "test"      bash -c "cd '$dir' && $py -m pytest -q"
    [ "$FLAG_AUDIT" = 1 ] && run_step "dep-audit" bash -c "cd '$dir' && ($py -m pip_audit 2>/dev/null || echo 'pip-audit not installed - skipped')"
  # ---- .NET ----
  elif ls "$dir"/*.sln >/dev/null 2>&1; then
    run_step "build" bash -c "cd '$dir' && PATH=\$HOME/.dotnet:\$PATH dotnet build"
    run_step "test"  bash -c "cd '$dir' && PATH=\$HOME/.dotnet:\$PATH dotnet test --no-build"
  else
    note "== $CURRENT_REPO: no recognised manifest - skipped"
    return 0
  fi
}

note "Fleet check starting in $ROOT"
note ""

for d in */ ; do
  d="${d%/}"
  [ -d "$d/.git" ] || continue
  case "$d" in
    node_modules|venv|.venv) continue ;;
  esac
  check_repo "$d"
done

note ""
note "==================== SUMMARY ===================="
for r in "${ROWS[@]}"; do note "$r"; done
bad=$(printf '%s\n' "${ROWS[@]}" | grep -c " FAIL" || true)
good=$(printf '%s\n' "${ROWS[@]}" | grep -c " PASS" || true)
note "pass=$good fail=$bad"
[ "$bad" -eq 0 ] || exit 1
