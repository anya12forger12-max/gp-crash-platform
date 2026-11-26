# 13 — Runtime workflow (prompt 3)

This spec applies prompt 3 (`Aviator-Style Crash Game Features and How the
Backend Works.pdf`) as a **runtime view** over the platform. Most of its
behaviour is already covered by `05_SERVICE_LOGIC.md`, `12_FEATURE_BACKEND.md`
and the service implementations; this document records where each runtime
responsibility lives and closes the gaps that were not yet executable.
Canonical wire contracts and `apps/aviator-crash` are unchanged.

## Runtime map

| Prompt section | Runtime responsibility | Owner / existing implementation |
|---|---|---|
| §3 Components | Gateway auth/rate limit, engine rounds, wallet ledger, social fan-out, query API, event bus, admin | `services/api-gateway`, `services/game`, `services/wallet`, `services/realtime`, `services/history`, `packages/event-bus`, `services/admin-risk`. |
| §4 Round step-by-step | Commit → BETTING → FLYING/ticks → CRASHED → SETTLING → next | `CrashRoundEngine.runOneRound`, `round.waiting/started/tick/crashed/settled` events. The five-phase guard is in `12_FEATURE_BACKEND.md`. |
| §5 Provably fair | Commit, derive, reveal, verify | `computeCrashPoint`, `serverSeedHash`, `/v1/games/fairness/verify/:roundId`. House edge remains `0.01`, not the PDF's illustrative `0.03`. |
| §6 Betting features | Bet, manual/auto cash-out, auto bet, double bet | `services/game` HTTP paths plus the opt-in v1 adapter (`12_FEATURE_BACKEND.md`). |
| §7 Money flow | Debit on bet, credit on win, rollback on void; ledger before call; idempotent replay | `services/wallet` internal ledger and `services/game`'s stable keys (`bet:`, `cashout:`, `void:`). No external operator is contacted. |
| §8 Concurrency | One writer per room, arrival order, crash-boundary rule, idempotency, atomic bet+ledger write | Redis leader lock in `engine.ts`, DB unique keys in `repo.ts`, per-bet `cashout:` key on both cash-out paths. |
| §9 Realtime | Pub/Sub ticks, snapshot on connect, slow-client isolation | `services/realtime`; `round.tick` is a non-durable channel, other events are durable streams. |
| §10 Social | Masked batched feed, authenticated chat, async leaderboards | `services/realtime` feed/chat, `services/history` aggregation. |
| §11 Demo mode | Same engine, play-money wallet, excluded from reports | The entire platform is play money; `demo=1` is a launch marker only. See `DECISIONS.md`. |
| §12 Protection | Limits before debit, immediate block signals, session reminders, audit | `checkResponsibleGaming` on every bet (including auto), `session.revoked`, v1 `reality_check` frame. |
| §13 Operator workflows | Launch, wallet, reports, limits, blocks, config | Prompt-1 signed `/v1/operator/*` routes against the internal ledger. |
| §14 Failure / recovery | Void in-flight round on engine restart, refund stakes | `CrashRoundEngine.recoverInFlightRound` (new). |
| §15 Scaling | Stateless gateways, one engine per room, fan-out, read replicas | Existing deployment topology. |
| §16 Observability | Structured logs, audit trail, RTP monitoring | pino logs with round/bet ids, append-only audit log, RTP simulation test. |
| §17 Deployment | Containers, rolling gateways, drain engines between rounds | `infra/` compose stack and predeploy gates. |
| §18 Testing | Determinism, RTP convergence, race/chaos/failover/load tests | Existing suites plus the new restart-recovery and RTP simulation tests. |

## Engine restart recovery (new)

The leader persists the live round hash on every transition. When a new engine
process acquires the leader lock it calls `recoverInFlightRound()` exactly once
before starting a new round:

1. Read the persisted round. Only `waiting`/`running` are in-flight; a
   `crashed`/`settled` round was already settled and is left alone.
2. For each still-`placed` stake, call the wallet with `type: "bet_refund"` and
   idempotency key `void:<betId>`. A replay cannot refund twice. A failed refund
   leaves the bet `placed` for reconciliation rather than silently dropping it.
3. Mark the round `settled`, publish `round.settled { voided: true }`, and emit
   one `bet.settled` with `status: "cancelled"` per successfully refunded bet.
4. The audit event is additive (`voided?`), so existing bus consumers are
   unaffected.

## Reality-check reminder (new)

`services/realtime` emits `reality_check { elapsedMs, message }` on the opt-in
`?v=1` socket every `AVIATOR_REALITY_CHECK_MS` (default 15 minutes), measured
from the server's connect time. It is an advisory server frame, never an intent,
and is covered by the v1 server-frame schema. Canonical colon-delimited clients
receive no new frame type. Tests override the interval to keep them fast.

## Deliberate deviations

- The PDF's operator-wallet and real-money workflows remain internal-ledger-only
  (see `DECISIONS.md`); the recovery refund uses the same fictional wallet.
- "Millions of rounds" in the test table is a capacity-planning exercise, not a
  CI gate. The deterministic simulation uses 50,000 reproducible seeds and
  asserts convergence to `1 - houseEdge` within a tight tolerance.
- A failed engine is recovered by voiding and refunding, matching the prompt's
  own rule of thumb ("when in doubt, void the round and refund").
