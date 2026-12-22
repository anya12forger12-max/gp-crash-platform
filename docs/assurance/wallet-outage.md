# Drill: wallet outage (local/demo only)

**Status: NOT RUN by the assurance agent. No deploy, no production target.**

## Purpose

Verify that a wallet-service outage fails bets and cash-outs closed, preserves
idempotency on retry, and never credits a stake or payout without a wallet
confirmation.

## Preconditions

- Throwaway local/demo services only; no real balances or provider keys.
- A recorded list of demo bet ids and idempotency keys for the test window.
- Reviewer accepts a manual walkthrough unless isolated fault injection is
  separately approved.

## Safe demo steps / manual walkthrough

1. Record the demo wallet balance and ledger tail (read-only, no PII).
2. Walk the request path manually: game → wallet debit → bet insert; wallet →
   ledger → `wallet.updated`. Mark the exact point where an outage is injected.
3. In the throwaway local stack only, make the wallet URL unreachable (manual
   step, not executed here) and attempt a demo bet and a demo cash-out.
4. Verify both fail with the canonical error envelope, no ledger row is
   written, and the round is not marked settled.
5. Restore local wallet reachability and replay the same idempotency key once;
   confirm exactly one debit and one settlement occur.
6. Confirm history/VIP/referral degradation does not block core bet placement
   once the wallet is healthy again.

## Expected behaviour

- No balance mutation without a successful wallet call; no optimistic credit.
- Idempotency keys prevent double debit/credit on retry.
- A failed settlement leaves the round unfinished rather than forcing a legal
  transition.
- Secondary-service outages degrade gracefully; wallet remains the only writer.

## Evidence to capture

- Demo bet ids, idempotency keys and response codes during the outage.
- Ledger row counts and wallet balance before/after retry.
- Round status before/after, including the failed-settlement path.
- Logs proving no direct balance write from game/realtime/history.

## Rollback / abort

Abort on any unsolicited credit, double debit, or settled round with a missing
ledger row. Stop the drill, preserve logs, and escalate to the financial-security
owner. Do not hand-edit balances; use the documented dual-control adjustment
process if a real discrepancy is ever found.

## Sign-off

| Field | Value |
|---|---|
| Drill ID | WALLET-OUTAGE-001 |
| Prepared by / date | |
| Reviewed by / date | |
| Environment | local/demo only |
| Result | PASS / FAIL / NOT RUN |
| Evidence path(s) | |
| Exceptions / follow-ups | |
