#!/usr/bin/env bash
# The bet path's latency budget must fit inside the client's acknowledgement budget.
#
# Why this exists, and why it is a *sum* rather than a comparison:
#
# The client stops waiting for a bet answer after `ACK_BUDGET_MS` and then tells the
# player "the server did not answer in time; nothing was confirmed". That message is
# the worst thing that can happen to a player with real money: the bet may well have
# succeeded, so they are left unable to tell whether to bet again.
#
# The server, meanwhile, can spend time in more than one place before it answers:
#
#   * the responsible-gaming check, which fails closed after its own timeout
#   * the call to the game service, which has its own client timeout
#   * on a duplicate idempotency key, the wait for the winner's bet row
#
# Each of those was within budget on its own. Adding them in series is what broke it:
# the game client alone was allowed to take exactly the whole client budget, so adding
# any control in front of it put the composed worst case past the point where the
# client is still listening. A per-hop limit that is individually sensible can sum to
# an answer nobody receives.
#
# So the invariant is arithmetic: the client must outlast the worst composed path, with
# room to spare. If a timeout is raised anywhere on that chain, this fails.
#
# Every number below is read out of the source rather than repeated here, so this check
# cannot drift from the code it is checking. A value that cannot be found is a FAILURE,
# not a skip: a guard that quietly passes when it cannot read its inputs is worse than
# no guard, because it reads as evidence.

set -uo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

red()  { printf '\033[31m%s\033[0m\n' "$*"; }
green() { printf '\033[32m%s\033[0m\n' "$*"; }

fail=0

# read_ms <file> <regex-with-one-capture> <label>
# Prints the captured number, or nothing if the pattern no longer matches.
read_ms() {
  local file="$1" pattern="$2" label="$3" value=""
  if [[ -f "$file" ]]; then
    value="$(grep -oE "$pattern" "$file" | head -1 | grep -oE '[0-9_]+' | tr -d '_' || true)"
  fi
  if [[ -z "$value" ]]; then
    # NOT setting a flag here: this function is called inside a command substitution,
    # so it runs in a subshell and any variable it set would be discarded. The caller
    # detects MISSING instead. A guard that cannot report that it failed to read its
    # own inputs is worse than no guard, because it reads as evidence.
    printf 'MISSING(%s)' "$label"
    return 0
  fi
  printf '%s' "$value"
}

# require <value> <label>: abort if a constant could not be read
require() {
  if [[ "$1" == MISSING* ]]; then
    red "  could not read ${2} -- the budget check cannot verify itself"
    fail=1
    echo 0
    return 1
  fi
}

client_budget="$(read_ms \
  apps/web/src/realtime/RealtimeProvider.tsx \
  'ms = [0-9_]+' \
  'the client acknowledgement budget')"

game_timeout="$(read_ms \
  services/realtime/src/game-client.ts \
  'timeoutMs = [0-9_]+' \
  'the game-service client timeout')"

rg_timeout="$(read_ms \
  packages/config/src/responsible-gaming.ts \
  'AbortSignal\.timeout\([0-9_]+\)' \
  'the responsible-gaming check timeout')"

replay_attempts="$(read_ms \
  services/game/src/app.ts \
  'opts\.attempts \?\? [0-9_]+' \
  'the duplicate-bet replay attempt count')"

replay_delay="$(read_ms \
  services/game/src/app.ts \
  'opts\.delayMs \?\? [0-9_]+' \
  'the duplicate-bet replay interval')"

for v in "$client_budget" "$game_timeout" "$rg_timeout" "$replay_attempts" "$replay_delay"; do
  if [[ "$v" == MISSING* ]]; then
    red "  ${v#MISSING(} could not be read from source -- refusing to report a budget it cannot verify"
    red "latency budget check FAILED"
    exit 1
  fi
done

replay_wait=$(( replay_attempts * replay_delay ))

echo "latency budget on the bet path:"
echo "  client stops waiting after      ${client_budget}ms"
echo "  game-service client timeout     ${game_timeout}ms"
echo "  responsible-gaming timeout      ${rg_timeout}ms"
echo "  duplicate replay wait           ${replay_wait}ms  (${replay_attempts} x ${replay_delay})"
echo

# The direct request: control, then game service.
direct=$(( rg_timeout + game_timeout ))
echo "  worst case, new bet             ${direct}ms"
if (( direct >= client_budget )); then
  red "  FAIL: a new bet can take ${direct}ms but the client gives up after ${client_budget}ms"
  red "        the player would see \"nothing was confirmed\" for a bet that may have gone through"
  fail=1
else
  green "  fits inside the client budget with $(( client_budget - direct ))ms to spare"
fi
echo

# A duplicate: control, then the wait for the winner's row.
duplicate=$(( rg_timeout + replay_wait ))
echo "  worst case, duplicate key       ${duplicate}ms"
if (( duplicate >= client_budget )); then
  red "  FAIL: a duplicate bet can take ${duplicate}ms but the client gives up after ${client_budget}ms"
  fail=1
else
  green "  fits inside the client budget with $(( client_budget - duplicate ))ms to spare"
fi
echo

if (( fail != 0 )); then
  red "latency budget check FAILED"
  exit 1
fi
green "the client outlasts every path the server can take"
exit 0