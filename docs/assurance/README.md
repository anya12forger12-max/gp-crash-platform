# Assurance runbooks

Read-only, demo/offline-safe drill checklists supporting the
[Aviator conformance remediation plan](../ROADMAP.md#aviator-conformance-remediation-plan-2026-11-28).
**No drill in this directory has been executed by the assurance agent, and none
authorises or performs a deployment.** Each runbook captures expected behaviour
and evidence for a separately approved exercise. No real money, wallet balances
or production services are involved.

| Runbook | Focus |
|---|---|
| [Redis loss](redis-loss.md) | Streams, sessions, locks and rate limits lose their backing store |
| [Postgres failover](postgres-failover.md) | Primary database unavailable during settlement |
| [Leader change mid-round](leader-change-mid-round.md) | Round runner lock transfers between game nodes |
| [Wallet outage](wallet-outage.md) | Credits/debits cannot reach the wallet service |
| [Manual cash-out at crash boundary](manual-cashout-boundary.md) | Claim racing the tick/crash boundary |
| [RNG seed compromise](rng-seed-compromise.md) | Commitment/reveal discipline under a leaked seed |
| [Rate-limit / connection surge](rate-limit-connection-surge.md) | Handshake flood and 429 behaviour |

Evidence generators: [tests/performance](../../tests/performance/README.md)
(`load-check.mjs`, `rtp-simulation.mjs`, `replay-verifier.mjs`). These are
evidence generators, not proof of production readiness.
