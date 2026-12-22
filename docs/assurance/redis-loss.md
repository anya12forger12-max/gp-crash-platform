# Drill: Redis loss (local/demo only)

**Status: NOT RUN by the assurance agent. No deploy, no production target.**

## Purpose

Confirm that losing Redis does not silently lose round coordination, event
deduplication, session liveness or rate limits, and that recovery does not
double-settle a round or replay a bet.

## Preconditions

- Throwaway local/demo stack only; no shared or staging data.
- Read access to service logs and a recorded round-id/bet-id list for the window.
- Reviewer accepts that this is a walkthrough unless a separate approval exists
  for an isolated fault injection.

## Safe demo steps / manual walkthrough

1. Record the current round and leader lock from logs/metrics (read-only):
   `docker compose -f infra/docker-compose.yml ps redis`, then inspect game logs
   for `lock:round-leader` holders. Do not alter any remote Redis.
2. On the throwaway local stack only, pause the Redis container (manual step,
   not executed here) and observe `/ready` on a service that depends on it.
3. Attempt no money-moving action during the outage; verify bet/socket requests
   fail closed with the canonical error envelope and no balance mutation.
4. Restore the local Redis service (manual step) and verify consumers resume
   from the last committed stream IDs without replaying a settled bet.
5. Replay one recorded round through
   `node tests/performance/replay-verifier.mjs --fixture tests/performance/fixtures/replay.example.json`
   to confirm fairness evidence is independent of Redis state.

## Expected behaviour

- Readiness reflects datastore loss; the process may stay alive but must not
  advertise ready for Redis-dependent paths.
- No bet is accepted without the leader lock and rate-limit state; no balance
  changes occur during the outage.
- Redis holds only temporary/live state; Postgres remains the source of truth.
- After recovery, at-least-once events are deduplicated by event/business id;
  no duplicate settlement or duplicate ledger row appears.

## Evidence to capture

- Service `/health` and `/ready` responses with timestamps.
- Leader lock log lines before/after, and the recorded round/bet ids.
- Error envelopes and HTTP status counts during the outage.
- Ledger row counts / settlement ids before and after recovery (no duplicates).
- Verifier JSON output from step 5.

## Rollback / abort

Abort immediately on any balance mutation during the outage, duplicate ledger
row, or a round that settles twice. Restore the local Redis service, do not
retry money-moving requests manually, and escalate to the incident owner. No
rollback command touches a remote environment.

## Sign-off

| Field | Value |
|---|---|
| Drill ID | REDIS-LOSS-001 |
| Prepared by / date | |
| Reviewed by / date | |
| Environment | local/demo only |
| Result | PASS / FAIL / NOT RUN |
| Evidence path(s) | |
| Exceptions / follow-ups | |
