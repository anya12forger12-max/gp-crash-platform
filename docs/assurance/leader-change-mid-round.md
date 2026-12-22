# Drill: leader change mid-round (local/demo only)

**Status: NOT RUN by the assurance agent. No deploy, no production target.**

## Purpose

Confirm that transferring the round-runner lock during an active round does not
create two simultaneous tick streams, two crash points for one round, or a
settlement before the crash reveal.

## Preconditions

- Throwaway local/demo game service with at least two nodes, or a paper
  walkthrough against the recorded topology.
- Read-only view of logs for `lock:round-leader`, current round id and seed hash.
- No real bets; stakes are simulated or the round is a demo round.

## Safe demo steps / manual walkthrough

1. Record current round id, leader node, published seed hash and betting-window
   state from logs (read-only).
2. On the throwaway local stack only, stop the leader node at a mid-round
   boundary (manual step, not executed here). Do not stop any shared service.
3. Observe lock expiry/renewal and the next leader resuming from
   `round:current:{game}` rather than starting a fresh round.
4. Verify the new leader uses the same committed seed tuple and crash point;
   replay it with
   `node tests/performance/replay-verifier.mjs --fixture tests/performance/fixtures/replay.example.json`.
5. Check that only one `crash` frame and one settlement batch exist for the
   round, and that the reveal happens only after crash and settlement.

## Expected behaviour

- The leader releases the lock only after the current round settles; a new
  leader adopts the in-progress round, never restarts it.
- One authoritative tick stream and one crash point per round.
- No plaintext seed appears before the reveal; the pre-crash hash remains stable.
- Bets placed during the transition are either accepted once or rejected
  cleanly; none are settled twice.

## Evidence to capture

- Lock acquisition/renewal/loss log lines with node ids and timestamps.
- Round id, seed hash and revealed seed tuple for the affected round.
- Tick/crash frame counts and settlement ids.
- Replay verifier JSON output and any duplicate-settlement query result.

## Rollback / abort

Abort on two leaders emitting ticks, a changed seed hash mid-round, or a second
crash/settlement for the same round. Restore the local leader only after the
round is reconciled; do not manually credit or reverse player balances.

## Sign-off

| Field | Value |
|---|---|
| Drill ID | LEADER-SWAP-001 |
| Prepared by / date | |
| Reviewed by / date | |
| Environment | local/demo only |
| Result | PASS / FAIL / NOT RUN |
| Evidence path(s) | |
| Exceptions / follow-ups | |
