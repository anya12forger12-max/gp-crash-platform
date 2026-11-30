# Drill: rate-limit / connection surge (local/demo only)

**Status: NOT RUN by the assurance agent. No deploy, no production target.**

## Purpose

Observe 429 behaviour, WebSocket handshake rejection and graceful degradation
under a modest local connection surge without affecting a shared environment.
This drill does **not** satisfy the 10,000-socket load requirement.

## Preconditions

- Local or explicitly approved staging target only. Any non-local target needs
  written coordination with the on-call owner, which this document does not
  grant.
- A conservative latency/error-rate baseline captured by an approved harness.
  No HTTP load-probe script is bundled with these evidence generators.

## Safe demo steps / manual walkthrough

1. Establish the conservative baseline with an approved external harness against
   a throwaway local stack; record the target, rate, duration and status counts.
2. Walk through the rate-limit matrix on paper: login 10/min per IP, gameplay
   60/min per user, admin 120/min per IP (see the admin-financial security
   prompt).
3. In a throwaway local stack only, raise connection attempts gradually and
   observe `429 RATE_LIMITED` responses with retry intervals and rejected
   WebSocket upgrades. Do not point at production.
4. Verify authenticated sockets remain bound to the verified user id and that
   disconnect/reconnect receives a full snapshot.
5. Stop the surge and confirm metrics/return to baseline. Attach the JSON
   output; do not extrapolate it to 10k sockets.

## Expected behaviour

- Limits are enforced per IP / per user with canonical error envelopes.
- WebSocket upgrades are authenticated and throttled before dialling upstream;
  429 includes the retry interval.
- No socket is bound to a caller-supplied user id; Origin/CORS allowlists hold.
- Core bet/wallet paths remain available when secondary services degrade.

## Evidence to capture

- Approved harness output with target, RPS, duration and status counts.
- 429 response samples with retry headers (redacted of tokens).
- Socket handshake success/rejection counts and reconnect snapshot evidence.
- On-call approval record for any non-local run (none here).

## Rollback / abort

Abort on error rate above the configured threshold, any unauthenticated socket,
any cross-user data leak, or an alert from a shared environment. Stop the probe,
return to baseline, and escalate. Never raise RPS/duration against production
without separate written approval.

## Sign-off

| Field | Value |
|---|---|
| Drill ID | SURGE-RATELIMIT-001 |
| Prepared by / date | |
| Reviewed by / date | |
| Environment | local/demo only (staging only with written approval) |
| Result | PASS / FAIL / NOT RUN |
| Evidence path(s) | |
| Exceptions / follow-ups | |
