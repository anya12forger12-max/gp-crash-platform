# 12 — Feature backend design (prompt 2)

This spec applies prompt 2 (`Aviator-Style Crash Game Feature Backend Design.pdf`)
to the existing platform. It is a **feature-mapping addendum**, not a rewrite:
every feature is implemented by an existing service, the canonical contracts in
`00_shared_contracts.md` remain unchanged, and `apps/aviator-crash` is untouched.
The reference PDF is an illustrative design, not Spribe's proprietary code.

The governing rule is the prompt's own: **the server decides everything that
affects money or outcomes; the client only displays.** The existing engine
already pre-commits the crash point, computes multipliers from server time, and
owns wallet debits/credits. This addendum closes the gaps that were not yet
executable: the five-phase state guard, server-owned auto-bet sessions, and the
combined two-panel stake limit.

## Feature-to-service map

| # | Feature | Owning service | Implementation |
|---|---|---|---|
| 1 | Round lifecycle | `services/game` | `engine.ts` runs one five-phase round per `runOneRound`; `aviatorStateFromPlatform` maps stored status to the reference phase; `round.settled` publishes after `SETTLING`. |
| 2 | Place bet | `services/game` + `services/wallet` | `/internal/bets/place` validates phase, min/max, currency and operator limits; wallet debits before confirm; idempotency key dedupes. V1 reuses this path via `GameClient.placeBet`. |
| 3 | Manual cash-out | `services/game` | `/internal/bets/:id/cashout` pays the server multiplier at processing time, rejects late claims with `ROUND_CRASHED`, and replays a duplicate instead of paying twice. |
| 4 | Auto cash-out | `services/game` | Stored with the bet; evaluated per tick in `engine.ts` against the pre-committed crash point. Targets at or below 1.00 are rejected at bet time; a target above the crash point loses normally. |
| 5 | Auto bet | `services/realtime` (`?v=1`) | Server-owned sessions in `aviator-v1.ts`; each BETTING phase calls the same `executeBet` path a manual bet uses. Stops on rounds, disconnect, session revocation and every configured stop rule. |
| 6 | Double bet (two panels) | `services/realtime` + `services/game` | Each panel is a separate bet with its own id, stake, target and settlement. `stakedThisRound` sums both panels against `AVIATOR_MAX_BET` before any debit. |
| 7 | Provably fair | `services/game` | `computeCrashPoint(serverSeed, clientSeed, nonce, houseEdge)`, SHA-256 commitment published before betting closes, seed revealed after the crash, `/v1/games/fairness/verify/:roundId`. |
| 8 | Operator wallet | `services/wallet` + `services/api-gateway` | `aviator-wallet.ts` signs and HMAC-verifies every call, carries a unique transaction id, retries with the same id, and reconciles the internal ledger. No external provider is contacted. |
| 9 | Live feed | `services/realtime` | `bet.placed`/`bet.settled` events fan out as `feed` frames; usernames are pseudonymised; the feed is non-critical and never gates settlement. |
| 10 | Chat and moderation | `services/realtime` | Authenticated, per-socket budget, a 1–2s cadence (`AVIATOR_CHAT_MIN_INTERVAL_MS`), configured profanity/mute lists (`AVIATOR_CHAT_BLOCKED_WORDS`, `AVIATOR_CHAT_MUTED_USERS`), isolated from the engine. A chat failure cannot touch a round or a balance. |
| 11 | Leaderboards / top wins | `services/history` + `services/game` adapter | `bet.settled` events aggregate asynchronously; `GET /v1/stats/top` reads only settled, non-voided, non-reversed bets. |
| 12 | Bet / round history | `services/history` + `services/game` | Stable cursor pagination; round detail exposes seed, hash and crash point only after settlement. |
| 13 | Demo mode | `services/api-gateway` + `services/game` | All platform money is play money; there is no real wallet to call. `demo=1` is a launch marker only. See `DECISIONS.md`. |
| 14 | Responsible gaming | `packages/config` + `services/realtime` + `services/game` | `checkResponsibleGaming` is called on every bet, including auto bets, on the same route; a flagged player cannot bet through any path. |
| 15 | Back office | `services/api-gateway` + `services/admin-risk` | RBAC, MFA and hash-chained audit log already exist under `/v1/admin/*`. RTP reporting observes the same ledger that settles bets. |
| 16 | Full round flow | `services/game` + `services/realtime` | Commit → BETTING → bet/debit → FLYING/ticks → CRASHED → SETTLING/credits → bus events → next round. |
| 17 | Scaling and security | platform-wide | One engine per room, ticks fanned out over Pub/Sub, chat/feed off the critical path, signed operator calls, secrets from env, append-only audit log. |

## Enforced five-phase lifecycle

`aviatorStateSchema` lists `WAITING, BETTING, FLYING, CRASHED, SETTLING`.
`AVIATOR_PHASE_TRANSITIONS` is the single source of truth for legal advances:

```
WAITING → BETTING → FLYING → CRASHED → SETTLING → WAITING
```

`assertAviatorPhaseTransition` is called by `engine.ts` at each real transition.
A round can never skip `SETTLING`: `CRASHED → WAITING` throws before the next
round is created, and `round.settled` is published only after every bet has been
marked won or lost. The stored engine status keeps its canonical four values;
the guard is an additive overlay, so no DB migration or wire change is needed.

## Auto-bet sessions

A session is server-owned state in the `?v=1` adapter, keyed by player and panel:

- `stake`, `autoCashout`, `roundsLeft`, and `stopRules`
  (`balanceBelow`, `singleWinAbove`, `totalLossLimit`).
- Armed on `auto_start`; replaced by a second start on the same panel (never
  stacked). A stop emits `auto_stopped { panel, reason }`.
- `onRoundWaiting` calls `runAutoBets` once per BETTING phase. A session places
  at most one bet per round, via `executeBet`, which applies the same
  responsible-gaming check, phase check, stake validation, combined limit and
  `GameClient.placeBet` debit as a manual `bet` intent.
- The idempotency key is `aviator-v1:<autoSessionId>:<roundId>`: a retry cannot
  produce a second debit.
- Stops: `ROUNDS_COMPLETED`, `BALANCE_BELOW`, `SINGLE_WIN_ABOVE`,
  `TOTAL_LOSS_LIMIT`, `CLIENT_STOP`, `DISCONNECTED`, `SESSION_REVOKED`, or the
  error code if a bet was refused. Disconnect stops the session; waiting for a
  reconnect would place an unattended stake.

## Two independent panels

Panel 1 and panel 2 are separate bets with separate ids, auto-cashout targets
and settlements. They share the round and its crash point. Before any bet is
sent to Game, `stakedThisRound(userId, roundId)` sums all non-cancelled stakes
for that player in that round across both panels and rejects with
`BET_LIMIT_EXCEEDED` when adding the new stake would exceed `AVIATOR_MAX_BET`.
Cancelled stakes do not count; settled stakes still do (the round is over by
then). This is enforced in the v1 adapter; canonical `/v1/games/crash/bets`
remains governed by its existing per-request max.

## Tests

- `packages/shared-types/test/aviator.test.ts`: legal five-phase order and
  rejected `CRASHED → WAITING` / `BETTING → SETTLING` jumps.
- `services/game/test/engine.test.ts`: `round.settled` is emitted after
  `round.crashed`; existing auto-cashout and wallet-failure cases still hold.
- `services/realtime/test/aviator-v1.test.ts`: combined stake across panels,
  auto-bet through the normal path with a stop rule, and no unattended bet after
  disconnect.
- Existing game suites already cover concurrent duplicate bets/debits, cashout
  at and around the crash boundary, and idempotent payout retries. They are
  re-run unchanged rather than duplicated.

## Deliberate deviations

See `docs/DECISIONS.md` §"Prompt 2 feature backend" for the play-money-only
interpretation of demo mode and operator wallet integration, and for the choice
to keep auto-bet sessions in the adapter's in-memory state rather than adding a
new `auto_sessions` table before a persistence requirement exists.
