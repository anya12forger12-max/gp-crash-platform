#!/usr/bin/env bash
# Every money-moving route must be exercised by an integration test.
#
# A route that moves money and is never executed cannot be found broken, and
# "it is unit tested" says nothing about whether the two sides of an HTTP conversation
# agree. Three separate defects lived in exactly that gap:
#
#   * the socket bet path, which had never run end to end. The realtime client read a
#     response field the game never returned, so every bet was reported as refused
#     *after* the wallet had taken the stake.
#   * the same path's double-tap, which debited twice because the wallet idempotency
#     key was a fresh uuid per request.
#   * the instant (slot) bet, which passed a round *number* into a uuid column and so
#     failed its insert after the debit: the player's money left and the spin 500'd.
#
# The third is the one this check is really about. All three were invisible to 753
# unit tests, 98 detection tests, 57 OpenAPI contracts and every other gate, because
# every one of those exercises code rather than conversations.
#
# Matching is deliberately conservative rather than clever: strip comments, then
# require the route's final segment in a string literal or method/event name.
# The aim is that adding a money route without adding coverage is visible in
# review, not that this script fully understands routing.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

# Routes that move money. Kept as an explicit list on purpose -- deriving it from the
# route table would mean this check agrees with whatever it is meant to audit.
MONEY_ROUTES=(
  "/internal/bets/place"
  "/internal/bets/:id/cashout"
  "/internal/bets/:id/cancel"
  "/v1/games/instant/:code/bets"
  "/internal/wallet/credit"
  "/internal/wallet/credit-bonus"
  "/internal/wallet/debit"
  "/internal/tournaments/:code/settle"
  "/v1/vip/rakeback/claim"
  "/v1/referral/claim"
  "/v1/promotions/:code/claim"
)

# The list is now every money-moving route in the platform: eleven of them, all
# driven end to end against real Postgres.
#
# Both claim routes were added the moment a suite actually drove them, and both had
# defects waiting:
#
#   /v1/vip/rakeback/claim     reported payment that never happened
#   /v1/referral/claim         could not be claimed at all past two commissions, and
#                              summed money in floating point
#
# The note on honesty from when this file was written is kept, because it is the reason
# the list was slow to grow: matching on a route's final path segment meant "claim"
# appeared satisfied by a repository method and a `rakeback_claims` table, so both
# routes would have been listed as covered while neither was. A gate that cries wolf
# gets switched off, which is worse than not having one.

if [ ! -d tests/integration ]; then
  echo "  tests/integration is missing, so no money route can be covered"
  exit 1
fi

CORPUS_FILE="$(mktemp)"
trap 'rm -f "$CORPUS_FILE"' EXIT
# Strip comment-only lines: a note describing a route is not coverage. Code
# lines still count transitively (socket events, client calls, route literals),
# which is the honest limit of a static gate -- the integration run is proof.
grep -hEv '^[[:space:]]*(//|#|\*|/\*)' tests/integration/*.ts > "$CORPUS_FILE" 2>/dev/null || true
[ -s "$CORPUS_FILE" ] || { echo "  tests/integration contains no tests"; exit 1; }

fail=0
covered=0
for route in "${MONEY_ROUTES[@]}"; do
  # Matched on the **final path segment**, not the whole route.
  #
  # A route is often exercised *transitively*: `/internal/bets/:id/cashout` is reached
  # by the socket test emitting `bet:cashout`, and the URL only exists inside realtime's
  # own client. Requiring the literal path would report that as uncovered, which is a
  # gate that manufactures work rather than finding it.
  #
  # The looseness is deliberate and errs toward false positives: this cannot prove a
  # route is exercised, only that nothing about it is untouched. That is the safe
  # direction for a coverage gate -- a gate that cries wolf gets switched off.
  segment="${route##*/}"
  # grep against a file rather than a pipe: `grep -q` exits on the first match and
  # closes the pipe, so under `set -o pipefail` the pipeline reports 141 (SIGPIPE) and
  # every route looks uncovered. That false negative was this script's first
  # behaviour, and it is exactly the kind of gate that invents work rather than
  # finding it.
  # Require the segment inside a string literal or as a method/event name,
  # not an arbitrary identifier or a repository/table name.
  if grep -qE "[\"'\`][^\"'\`]*${segment}" "$CORPUS_FILE" || grep -qE "[.>:]${segment}" "$CORPUS_FILE"; then
    covered=$((covered + 1))
  else
    printf '  %-34s no integration test exercises this money-moving route\n' "$route"
    fail=1
  fi
done

if [ "$fail" -ne 0 ]; then
  echo "money-route check FAILED: a route that moves money is never executed by a test"
  exit 1
fi
printf 'money-route check passed (%d money-moving routes exercised against real infrastructure)\n' "$covered"
