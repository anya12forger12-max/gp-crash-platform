# Drill: Postgres failover (local/demo only)

**Status: NOT RUN by the assurance agent. No deploy, no production target.**

## Purpose

Verify that a database primary failure cannot produce double credits, lost
idempotency keys or a round settled against stale state, and that wallet row
locks remain the correctness boundary after failover.

## Preconditions

- Throwaway local/demo Postgres only; no live ledger data.
- A known-good snapshot of ledger sums and round settlement ids for the window.
- Reviewer accepts a manual walkthrough unless a separate isolated failover
  window has been approved.

## Safe demo steps / manual walkthrough

1. Capture a read-only baseline: settled round ids, wallet ledger last id, and
   the sum of journal lines by currency. Do not print secrets or raw PII.
2. Walk through the failover timeline on paper: primary unavailable → new
   primary promoted → services reconnect → in-flight transaction aborts.
   Do **not** run a promotion against any shared database.
3. Replay one in-flight bet scenario manually: the transaction that had not
   committed must be retried with the same idempotency key and produce exactly
   one ledger row.
4. Confirm that any round whose settlement could not be proven remains
   unfinished and follows the interrupted-round refund path, not a forced
   `SETTLED` transition.
5. If an isolated local cluster is explicitly approved, perform the promotion
   there and repeat steps 1–4 with real local containers.

## Expected behaviour

- Aborted transactions never leave a partial balance change or ledger row.
- Idempotency keys return the original result on replay; reuse with a different
  payload or owner remains `409 IDEMPOTENCY_CONFLICT`.
- Only Wallet writes balances; reads from replicas are never used to authorise a
  credit.
- No admin or game action bypasses the row lock or the transition guard.

## Evidence to capture

- Baseline and post-check ledger sums/counts and last settlement id.
- Connection error logs and reconnect timestamps (redacted).
- Idempotent replay response and the single ledger row id.
- Evidence that no down migration or destructive SQL was run.

## Rollback / abort

Abort on any variance in ledger sums, duplicate ledger row, or a settlement
that commits after an aborted response. Freeze further drill activity, retain
logs, and escalate to the financial-security owner. Do not "repair" balances
manually outside the dual-control process.

## Sign-off

| Field | Value |
|---|---|
| Drill ID | PG-FAILOVER-001 |
| Prepared by / date | |
| Reviewed by / date | |
| Environment | local/demo only |
| Result | PASS / FAIL / NOT RUN |
| Evidence path(s) | |
| Exceptions / follow-ups | |
