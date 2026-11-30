# Drill: manual cash-out at the crash boundary (local/demo only)

**Status: NOT RUN by the assurance agent. No deploy, no production target.**

## Purpose

Check that a cash-out arriving at the same server tick as the crash resolves
once, in a deterministic order, using the server clock — not the client's — and
that the claim is idempotent.

## Preconditions

- Demo round with a known crash point; no real stake.
- The crash-point fixture and the canonical error envelope are available.
- Reviewer accepts a paper/manual boundary walkthrough; no clock manipulation
  on a shared environment.

## Safe demo steps / manual walkthrough

1. Recompute the demo crash point offline:
   `node tests/performance/replay-verifier.mjs --fixture tests/performance/fixtures/replay.example.json`.
2. Identify the tick boundary in the engine code and note the server timestamp
   used for the claim cutoff. Do **not** alter server time.
3. Walk two cases on paper (or in a throwaway local stack):
   cash-out just before the cutoff, and cash-out at/after the cutoff.
4. In each case, replay the same claim id twice and confirm one settlement and
   the same response on the second attempt.
5. Confirm the payout multiplier is strictly the crash-point-derived value and
   never exceeds the revealed crash point.

## Expected behaviour

- Claims are evaluated against the server clock; client clock skew changes
  nothing.
- A claim before the boundary wins at the current multiplier; a claim at/after
  it loses or is rejected according to the documented rule, never both.
- Duplicate claim ids are idempotent and produce one ledger row.
- No payout above the revealed crash point, no partial settlement.

## Evidence to capture

- Fixture verifier JSON with the crash point and hash.
- Server timestamps for the boundary cases and the two claim outcomes.
- Claim id, settlement id and ledger row id for each case.
- Duplicate-claim response comparison.

## Rollback / abort

Abort on double settlement, a payout above the crash point, or a client clock
changing the outcome. Do not reverse real balances manually; preserve the demo
round evidence and escalate to the game owner.

## Sign-off

| Field | Value |
|---|---|
| Drill ID | CASHOUT-BOUNDARY-001 |
| Prepared by / date | |
| Reviewed by / date | |
| Environment | local/demo only |
| Result | PASS / FAIL / NOT RUN |
| Evidence path(s) | |
| Exceptions / follow-ups | |
