# 15 — Reference architecture and codebase layout (prompt 5)

This file applies the fifth PDF (`Aviator-Style Crash Game Reference
Architecture and Codebase Layout.pdf`, SHA-256 `2396430…`) to the platform. The
PDF is an original, illustrative architecture for a crash game *like* Aviator;
it is not Spribe's proprietary source. It is a **system view**, so most of its
boxes already have owners in this monorepo. This spec records that mapping and
the few places where the platform deliberately keeps a stronger contract.

The governing rules from `00_shared_contracts.md` still apply: money is an
8-decimal string, only Wallet writes balances, the server decides every outcome,
canonical colon-separated socket events are unchanged, and `apps/aviator-crash`
is untouched. No real-money rail is introduced.

## §2–§3 System responsibilities → owners

| Reference box | Platform owner | Boundary |
|---|---|---|
| HTML5 client | `apps/web` (`features/crash`, `realtime/RealtimeProvider.tsx`) | Renders server frames; never computes a payout or owns the socket. See `14_FRONTEND_DESIGN.md`. |
| Edge (CDN/WAF/LB) | `infra/nginx`, `services/api-gateway` | TLS termination, body size/rate limits, fail-closed admin CIDRs. |
| Gateway / Session | `services/api-gateway` + `services/auth` | Validates JWT + live `session:{sid}`, rate limits, forwards trusted headers, upgrades `/ws` and `/v1/ws`. |
| Game engine | `services/game` (`engine.ts`) | One leader per crash room via `lock:round-leader`; owns the round loop. `services/game-engine` is an unrelated product's engine and is not used by this adapter. |
| Fairness / RNG | `services/game` + `packages/shared-types` (`fairness.ts`) | `computeCrashPoint`, `serverSeedHash`, seed table, rotation, verification route. No separate `services/fairness` fork. |
| Bet & Wallet | `services/game` → `services/wallet` | Internal ledger is authoritative; prompt-1 signed `/v1/operator/wallet/*` is a fictional sandbox, never an external operator. |
| Chat / social | `services/realtime`, `services/history` | Chat, feed and leaderboards are non-durable/off-critical-path; a failure cannot settle or block a round. |
| Database | Postgres migrations per service | Rounds, bets, ledger rows, append-only audit log. |
| Live state | Redis | `round:current:crash`, per-round bet hashes, exposure, leader lock, sockets. |
| Message bus | `packages/event-bus` (Redis Streams + Pub/Sub) | Durable audit events; `round.tick` is a non-durable channel. |

The PDF's `aviator-reference/` tree is **not** created a second time. It maps
onto the existing monorepo as: `apps/web` + `apps/admin` for clients,
`services/{api-gateway,game,wallet,realtime,history,admin-risk}` for services,
`packages/{shared-types,event-bus,config,ui}` for protocol/common/tokens,
`infra/` for containers, `tests/` for integration tests and `docs/specs/` for
architecture. Two new top-level folders (`web-client`, `services/social`) or a
second protocol package would split authority and let the canonical and
reference contracts drift.

## §4 Round state machine

```
WAITING → BETTING → FLYING → CRASHED → SETTLING → WAITING
```

`AVIATOR_PHASE_TRANSITIONS` in `packages/shared-types/src/aviator.ts` is the
single source of truth; `CrashRoundEngine.runOneRound` calls
`assertAviatorPhaseTransition` on every advance. Stored statuses remain
`waiting/running/crashed/settled` (`waiting` *is* the betting window), so no
migration or wire break is needed. The transition log and the `round.waiting`,
`round.started`, `round.crashed` and `round.settled` events are the audit trail;
`round.settled` is emitted only after every bet is won or lost. See
`12_FEATURE_BACKEND.md` for the enforced guard.

Two rules are load-bearing:

1. The crash point is computed from the seed tuple at round **creation**, before
   `BETTING` opens. Nothing during flight can change it.
2. The server is the clock: `multiplierAtElapsedMs` is computed from the
   engine's time, and the cash-out route orders the request against the crash
   boundary before calling Wallet. Clients interpolate only for display.

The crash point is deliberately absent from `/v1/games/crash/current` and from
recent rounds while a round is live: publishing it would turn the API into a
sure-win oracle. The raw server seed is disclosed only when rotation opens it
on an idle round (`POST /v1/games/fairness/rotate`), which is stronger than the
PDF's per-round reveal and keeps one commitment chain verifiable.

## §5 Provably fair

`computeCrashPoint(serverSeed, clientSeed, nonce, houseEdge)` and
`serverSeedHash(serverSeed)` in `packages/shared-types/src/fairness.ts` mirror the
PDF's public HMAC/SHA-256 pattern with the platform's exact 52-bit BigInt math
and 2dp floor. The PDF's illustrative `house_edge = 0.03` is not adopted; the
platform's config-driven default is `0.01`. Browser verification is implemented
with Web Crypto in `apps/web/src/features/fairness/verify.ts` because the shared
module uses `node:crypto`; `fairness-verify.test.ts` and `prompt4-ui.test.tsx`
cross-check both implementations. `GET /v1/games/fairness/verify/:roundId`
returns the seed only after it has been revealed.

## §6 Realtime protocol

Two dialects share one socket transport:

- **Canonical** colon events (`round:start`, `round:tick`, `round:crash`,
  `bet:accepted`, …) in `packages/shared-types/src/ws.ts`.
- **Opt-in v1** `t`-typed frames (`round_start`, `tick`, `crash`, `bet`,
  `cashout`, …) in `packages/shared-types/src/aviator.ts`, enabled by `?v=1`.
  It also carries `panel`, `autoCashout`, `reqId` and the `betting_closed` frame
  the PDF implies.

`RealtimeProvider` owns the connection once per app; the crash screen may not
call `connectRealtime`. Request ids are echoed in acks and repeated ids replay
the cached frame. Cash-outs are keyed by bet id (`cashout:<betId>`) on both the
manual and server auto-cashout paths. Auto cash-out is evaluated by the engine
per tick against the pre-committed crash point, never trusted from a client.

## §7 Money flow and wallet integration

The platform is play-money only. On bet, Game calls Wallet's internal debit with
`bet:<betId>`; on win, credit uses `cashout:<betId>`; voids use `void:<betId>`;
cancellations use `cancel:<betId>`. Wallet's UNIQUE idempotency key makes a
retry return the original movement instead of moving money twice, and the
ledger — not the live Redis round — is the reconciliation source. The signed
operator adapter (`11_AVIATOR_REFERENCE_API.md`) models the PDF's external
operator API with exact raw-byte HMAC verification and 5-minute tolerance, but
it settles only this internal ledger. No deposit, withdrawal, provider or
personal financial data is contacted.

## §8 Data model

| PDF table | Platform equivalent |
|---|---|
| `rounds(id, seed_hash, server_seed, crash_mult, …)` | `game.rounds` with UUID id, `server_seed_id`, `seed_hash`, `crash_point NUMERIC(10,2)`, per-round `client_seed`/`nonce`, timestamps. |
| `bets(id, round_id, player_id, operator_id, panel, stake, auto_cashout, cashed_at, payout, status)` | `game.bets` with UUID ids, `user_id`, `amount NUMERIC(20,8)`, `auto_cashout`, `multiplier`, `payout`, status and idempotency key; panel is a v1 intent field, not a DB column. |
| `ledger(id, bet_id, tx_id UNIQUE, kind, amount, …)` | `wallet.wallet_transactions` with globally unique `idempotency_key`, signed amount and `balance_after`; movement types include `bet`, `payout`, `bet_refund`, `void`. |

The PDF's 2-decimal `stake`/`amount` columns are presentation projections.
Changing them to 2dp would lose sub-paisa precision already present in every
wire contract, so the platform keeps `NUMERIC(20,8)` and unpadded 8dp strings.
`status` values `placed/won/lost/void` map to the engine's
`placed/cashed_out/lost/cancelled` plus wallet movement type.

## §9 Suggested repository layout

See the mapping in §3 above. `docs/AVIATOR-PROMPT-AUDIT.md` tracks the five PDF
prompts in filename order; `docs/specs/11`–`14` hold the earlier adapters. This
document is `15_REFERENCE_ARCHITECTURE.md` in the same numbered spec directory.

## §10 Quality, compliance and security

- **RTP / determinism**: `packages/shared-types/test/index.test.ts` runs 50,000
  seeded rounds with a deterministic target-2x strategy and asserts convergence
  to `1 - houseEdge` in `[0.97, 1.01]`; `computeCrashPoint` is pure and
  cross-checked in browser and Node tests. "Millions" is capacity planning, not
  a CI gate.
- **Chaos / failure**: engine restart voids and refunds the in-flight round with
  `void:<betId>` keys (`13_RUNTIME_WORKFLOW.md`); Wallet replay-after-restart,
  duplicate debits, cash-out-at-crash and provider timeout paths have dedicated
  tests; dropped sockets stop v1 auto-bets.
- **Secrets / transport**: TLS at the edge, signed operator calls, Redis rate
  limits, secrets from env only, tracked-file secret scan in `predeploy.sh`.
  The engine logs seed *ids* and the revealed crash point, never the raw seed
  before reveal.
- **Compliance**: responsible-gaming checks run on every bet (including auto),
  limits and self-exclusion refuse before a debit, the admin surface has
  RBAC/MFA and a hash-chained audit log, and every visible screen states that
  this is fictional play money. Jurisdictional licensing remains a human gate
  in `docs/TODO_HUMAN.md`; no real-money path exists to license.

## §11 Scaling

Gateways are stateless and horizontally scalable; one Redis leader owns round
state per room; ticks fan out over Pub/Sub so one calculation serves all
sockets; chat, feed and statistics sit off the settlement path; live state is in
Redis with authoritative rows persisted to Postgres at each transition. The
reference shard-by-operator model is not instantiated because there is one
fictional operator in this build.

## Verification

`packages/shared-types/test/prompt5-architecture.test.ts` guards the layout and
the non-negotiable boundaries (no duplicate client/fairness/social fork, exact
phase cycle, deterministic crash point, seed-hash commitment, 8dp money, v1 `t`
dialect plus canonical events). Engine, wallet and realtime suites supply the
behavioural evidence named above. All gates and `predeploy.sh` are run before
this prompt is marked complete.
