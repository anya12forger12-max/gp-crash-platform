# Drill: RNG seed compromise (local/demo only)

**Status: NOT RUN by the assurance agent. No deploy, no production target.**

## Purpose

Verify that a leaked seed for one round cannot be used to predict or alter any
other round, and that the commitment/reveal discipline and rotation gate hold
under an incident.

## Preconditions

- Demo seed tuple only; no production secrets, no real bets.
- Access to the fairness verifier and to round-detail responses in a local/demo
  environment.
- Reviewer agrees that assumed compromise is a tabletop exercise unless an
  isolated rotation window is separately approved.

## Safe demo steps / manual walkthrough

1. Take the demo fixture:
   `node tests/performance/replay-verifier.mjs --fixture tests/performance/fixtures/replay.example.json`.
2. Record that only `SHA256(serverSeed)` was visible before betting; confirm the
   recomputed hash matches the commitment in the verifier output.
3. Assume the plaintext seed for that round is leaked after reveal. Walk through
   the rotation gate: rotation must be refused while any round is waiting or
   running, and must not change an active round's seed tuple.
4. Verify the next round has a fresh seed and fresh hash; replay its tuple only
   after its own reveal, never with the leaked seed.
5. Check logs and public frames for premature plaintext seed disclosure, and
   confirm round-detail access is gated on crash + settlement.

## Expected behaviour

- One unique server seed per round; knowledge of round N's seed does not derive
  round N+1.
- Commitment is visible before betting; plaintext is revealed only after crash
  and settlement.
- Rotation during an active round returns the documented conflict error and
  leaves the active tuple unchanged.
- No seed value appears in public pre-crash frames, logs or error messages.

## Evidence to capture

- Verifier JSON showing hash match and crash-point replay.
- Seed/hash pairs for two consecutive demo rounds.
- Rotation attempt response and active-round state.
- Grep/log evidence that plaintext seeds were absent before reveal.

## Rollback / abort

Abort on a reused seed, a premature plaintext seed, or a rotation that changes
an active round. Freeze the affected demo rounds, preserve evidence, and
escalate to the security owner. Do not attempt recovery in a live environment
under this runbook.

## Sign-off

| Field | Value |
|---|---|
| Drill ID | SEED-COMPROMISE-001 |
| Prepared by / date | |
| Reviewed by / date | |
| Environment | local/demo only |
| Result | PASS / FAIL / NOT RUN |
| Evidence path(s) | |
| Exceptions / follow-ups | |
