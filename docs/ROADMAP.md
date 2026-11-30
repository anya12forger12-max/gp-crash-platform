# Roadmap: requested capabilities

The six requested features, with the dependency that actually gates each one.
Recorded here so the sequencing is explicit rather than implied.

**Read this first.** Three of these six (payment rails, bonuses, a wider game
catalogue) push the product *further* from Apple App Store and Google Play
eligibility, and none of them addresses the responsible-gambling controls that
a real-money operation is required to have. The compliance work in
`README.md#licensing-and-compliance` is the critical path; this list is
engineering on top of a foundation that is not yet legally deployable.

---

## 1. Additional games (slots, table games, sports betting)

**Current state:** the `GameEngine` seam is built and has three implementations —
crash (`timed`), reel slot (`instant`) and roulette (`instant`). The slot and
roulette settle in the placing request; crash keeps its round lifecycle.
Blackjack is built too, but as a third shape: stateful hand routes (deal → hit/
stand → settle) with its own persisted hand state, because a hand is not one
request. Poker is built as a fourth shape: a shared table row committed by
compare-and-swap, with five routes (`GET /table`, `join`, `leave`, `hands`,
`acts`), a fixed-installment fold-or-post ruleset, settlement from a single
idempotent winner credit, and a `poker:table` / `poker:hand` room pair on the
realtime transport (hole cards only ever to their owner's room).

**What the seam settled.** The only axis that mattered is `timed` vs `instant`:
a timed game has a bank window, a ticker and a cash-out; an instant game decides
at placement and has none. `assertEngineShape` enforces it, so a "reel spin" that
reported a ticking multiplier cannot type-check. Provable fairness is inherited
rather than re-implemented: every engine draws from the same per-bet HMAC
commitment (`serverSeed` + `clientSeed:nonce`). Blackjack reuses that commitment
for a deterministic Fisher-Yates shoe; it sits outside the registry because
`resolveBet` cannot express multiple player decisions.

**Still open beyond the seam:** poker's server side is complete; the player
table screen (`/poker`) is the remaining poker piece. Sports betting
additionally needs an **odds feed** with its own data licence, plus line/void/
postponed-event handling; that is a data-rights problem before it is a code
problem, and it replaces per-round provably-fair settlement with feed-driven
multi-leg settlement.

**Suggested order for what remains:** the poker table screen (rooms/shared
state already ride the existing realtime transport), then sports — and sports
only with a feed and a licence in hand.

**Blocked on:** nothing in the code. Blocked in practice by licensing (§1) and by
store policy, which gets worse with every addition.

---

## 2. Player accounts

**Current state: substantially complete.** Registration, login, TOTP, password
reset, device management, session binding, and the wallet ledger with balances
already exist and are tested.

**Genuinely missing** (and these are the compliance items, not the features):
- **Age verification** — a real, tested path. Currently absent.
- **Self-exclusion** — a player must be able to exclude themselves, and the
  exclusion must be honoured by every service, not just login.
- **Account closure and data deletion** across all schemas, with an audit record.
- **Dormancy handling** and re-activation.

**Suggested order:** self-exclusion first. It is the control regulators check
first, and it currently has no implementation anywhere.

---

## 3. Deposit and withdrawal methods (cards, e-wallets, bank transfers)

**Current state:** `payment` implements a crypto rail and a fiat *adapter shape*.
Webhooks are HMAC-verified and deduplicated, confirmations are enforced, and
withdrawals above a threshold are held for review. **No card, e-wallet, or bank
transfer integration exists.**

**Engineering impact:** each rail is a separate integration with its own
card-data handling obligations. Three things dominate:

- **PCI DSS scope.** Card data must never touch this platform. That means
  tokenisation at the processor and hosting the payment UI with the processor —
  it cannot be a field in this app's own form. Not negotiable.
- **3DS / SCA** and its challenge flow, which is stateful across three parties.
- **Chargeback and dispute handling**, which the current model has no concept of.
  A chargeback is a ledger reversal that arrives weeks later from a system that
  did not place the original bet.

**Blocked on:** a payment-processor account, a PCI-DSS posture, and a
licence. Also the single largest driver of the store-policy problem in the
README.

---

## 4. Real-time results

**Current state: complete and verified.** The realtime gateway streams round
lifecycle, bet settlement, wallet balance, and the live feed; the web client
consumes it; the gateway proxies `/ws` with pre-upgrade authentication and rate
limiting. Proven end-to-end with real socket.io clients through the gateway.

**Gaps:** not yet exercised from a browser or the Capacitor shell, and no
integration test runs the whole path with the game service.

---

## 5. Bonuses, promotions, loyalty

**Current state:** the VIP tier ladder (rakeback, loyalty coin accrual on claim)
exists and is fully migrated and tested. **No bonus, promotion, or campaign
engine exists.**

**This one needs a caveat, not just a spec.** Tiered rakeback and escalating
bonuses are, directionally, the opposite of what a responsible-gambling regime
asks for: they increase both stake size and play duration for the players most at
risk. Whatever else gets built here, the promotional layer must be bounded by the
limits in item 2 — deposit caps, loss caps, and session limits — and that
interaction has to be designed, not retrofitted.

**Engineering impact:** a promotion engine is comparatively contained (a
`promotions` service, eligibility predicates, and a wallet credit path reusing the
existing idempotency). The design questions that matter: whether a bonus is
withdrawable, wagering requirements, expiry, one-per-account, and interaction with
self-exclusion.

**Suggested order:** only after self-exclusion and limits exist. Otherwise you are
building the incentive layer with no ceiling on it.

---

## 6. Customer support

**Current state: nothing.** No tickets, no escalation, no record of who accessed a
player account.

**Engineering impact:** mostly unglamorous, and the most security-relevant item
on this list. A support surface that can read a player's balance, bets, and
identity is an access-control problem before it is a UI problem. It needs:

- Support agents as a **separate, least-privilege role** — not `player`, and not
  the same authority as an operator admin. Today the admin role is broad.
- **Every support action audited**: who viewed what, when, and under what
  justification. `admin-risk` already hash-chains an audit log, so the plumbing
  exists and should be reused rather than reinvented.
- **Step-up authentication** for any action that moves money or reveals KYC data.
- Impersonation, if the support team needs it, which requires a hard session
  boundary — support must never be able to place a bet as a player.

**Suggested order:** worth doing early, because it is where the platform touches
real people under pressure, and because the audit requirements make it cheap to
build correctly the first time.

---

## Recommended sequencing

1. **Self-exclusion, deposit/loss/session limits, age verification** — regulatory
   prerequisites, and they constrain everything above.
2. **Support surface with scoped roles and audit** — independent of the above.
3. **Promotions**, bounded by the limits from step 1.
4. **Game engine abstraction + a second deterministic game** — proves the
   abstraction; adds catalogue depth.
5. **Payment rails** — only with a processor account and a PCI posture.
6. **Sports betting** — last; needs a data licence and multi-leg settlement.

Nothing on this list is blocked by a missing engineer-hours estimate alone. Items
5 and 6 are blocked by licences, and every item is constrained by the
store-distribution position in the README.

---

# Addendum: security posture, and tournaments

## Security measures — what is already done

Requested as item 1 of the follow-up list. A full pass was completed and shipped
(`e0cb088`), so this is a status record rather than new work. The audit checked
the service boundary before changing anything, and most of it held up: all SQL
was already parameterised, no error path leaked a stack or internal message,
money-mutation idempotency keys were real, and admin-risk already bound sessions
to `SHA256(ip || user-agent)`.

**Done, with tests:**

| Control | Where |
|---|---|
| Single authenticated entry point | `api-gateway` verifies HS256 with an algorithm allowlist before anything else |
| Short-lived tokens, session binding | `SHA256(ip \|\| user-agent)`; a replayed token from another address is rejected |
| Constant-time service-token comparison | shared `safeEqual` / `serviceTokenOk`; the seven `===` comparisons are gone |
| All internal routes authenticated | including `realtime`'s `/internal/feed`, which shipped open |
| Money validation at ingress | `checkMoney` + `moneySchema`: finite, positive, bounded, canonical 8dp, string-only |
| Ledger integrity | append-only, idempotent credits and debits |
| Tamper-evident audit log | `admin-risk`, hash-chained, every admin action attributed |
| Rate limiting on HTTP **and** `/ws` | upgrades authenticated and throttled *before* dialling upstream |
| Security headers | `helmet` at the gateway, which fronts every service |
| Secret hygiene | gitleaks over full history in CI, verified to fire on planted keys |
| Abuse detection | `tools/detection` — rules, ML bake-off, real-time alerting |

**Not done, and these are the ones that matter for protecting players:**

- **Self-exclusion** — a player cannot currently exclude themselves. This is the
  single most-checked control in a responsible-gambling regime and it does not
  exist. It must be enforced by *every* service, not only at login.
- **Deposit, loss and session limits** — none implemented.
- **Age verification** — absent.
- **KYC/AML** — no customer identification, sanctions/PEP screening, or
  suspicious-activity reporting. `tools/detection` supplies signals; it is not a
  reporting system.
- **Account closure and data deletion** across all schemas, with an audit record.
- **Support access control** — no support role exists, and the admin role is
  broader than a least-privilege model would want. Anyone with admin can read
  player identity and balances with no separation of duty.
- **Penetration test** — none performed by anyone independent.
- **RNG certification** — the crash engine's fairness is asserted by our own
  tests, which is not the same as an external certification.

**The uncomfortable finding.** The fraud controls are in better shape than the
player-protection controls. We have tamper-evident audit logging and evasion
detection, and no way for a player to protect themselves. For a
real-money platform that is the wrong way round, and the two lists should be
sequenced together rather than treating security as one undifferentiated bucket.

## Game variety

Already covered in the roadmap above. Status: **not started.** The crash engine is
hardcoded to one game code. The recommendation stands — refactor behind a
`GameEngine` interface with crash as the first implementation, then add one
deterministic second game to prove the abstraction. Sports betting additionally
requires an odds-feed data licence before it is an engineering problem.

## Tournaments and events

New, and it is a smaller build than it looks — but it inherits every limit
dependency above, and building it first would be building it wrong.

**What exists to build on:**
- `vip` already has a full, migrated, tested tier ladder and rakeback accrual.
- `wallet` has idempotent credits, so a prize payout is safe to retry.
- The `realtime` gateway already has rooms, so a live leaderboard is a room
  subscription rather than new infrastructure.
- `history` already computes masked daily leaderboards.

**What a tournament service needs:** entries with a stake and a prize pool,
bracket or ranking logic, a settlement that is idempotent under concurrent
end-of-tournament triggers, a leaderboard projection, and prize payouts through
`wallet` with an idempotency key per prize. That is roughly one new service and
is the natural companion to the promotions work already scoped.

**The dependency that governs it, stated once and plainly:** a tournament
increases stake size and play duration for a chosen subset of players. That is
directionally opposite to what a responsible-gambling regime requires, and it is
*worse* for a tournament than a plain bonus, because it is socially competitive
and time-boxed — the two things that most reliably produce chasing behaviour in
the players most at risk.

So the sequencing is not a preference:

1. Self-exclusion, then deposit/loss/session limits, then age verification.
2. Only then: promotions, bounded by those limits by construction.
3. Only then: tournaments, bounded by them, and with an explicit entry-cost cap
   and a published prize-to-stake ratio.

Building tournaments first produces a working feature that a regulator would
require you to dismantle, and which you would have to defend having shipped. The
engineering for it is a week; getting it re-architected after limits arrive is a
month, and it will have taken player losses in between.

---

# Aviator conformance remediation plan (2026-11-28)

**Status: plan only. Nothing here authorises a deploy, and the Phase 50 / root
README verdict remains NOT DEPLOYED / NO-GO.** This section sequences the
Priority 1 and Priority 2 gaps in [AVIATOR_GAP_ANALYSIS.md](AVIATOR_GAP_ANALYSIS.md)
without erasing the earlier roadmap, whose compliance dependencies still govern
everything below. Sources of constraint:
[shared contracts](specs/00_shared_contracts.md),
[deployment spec](specs/09_DEPLOYMENT.md),
[deployment report](../DEPLOYMENT_REPORT.md),
[provisioning inputs](PROVISIONING.md), the version-control and admin-financial
governing prompts, and the 2026-11-28 scope override in
[DECISIONS.md](DECISIONS.md).

Work already being written by concurrent agents is labelled
**in progress / pending integration**. Such items are not complete and must not
be described as complete until their acceptance tests pass on an integrated
tree. The canonical workspace contracts (wallet-only balance writes, decimal
money, server-authoritative engine, colon-event socket dialect) remain the
baseline; PDF-only behaviour is additive.

## Sequence at a glance

| Wave | Items | State | Dependency / exit evidence |
|---|---|---|---|
| 1 | P1.1 dual panels + auto-bet, P1.2 protocol adapter, P1.4 seed lifecycle | **in progress / pending integration** (concurrent agents) | Shared types land first; protocol frame and seed-reveal changes must be integrated together; gates in the table below |
| 2 | P2 instrumentation and assurance evidence (this section) | Candidate rules and offline scripts delivered; instrumentation and drills pending | Metrics must exist before alerts are promoted; signed drill evidence required |
| 3 | P2 race/property, state-machine, retention/sharding work | Not started | Depends on waves 1–2 and an agreed canonical state model |
| 4 | P1.3 operator/B2B custody and signed wallet contract | **Out of scope** | Requires licence, custody model and payment-rail decisions |
| 5 | P1.5 compliance sign-off and launch | **Out of scope for code; launch blocker** | External licensing, KYC/AML, RG, RNG certification, fund segregation |

## Priority 1 — blocking conformance gaps

### P1.1 Auto-betting and two independently settled panels (`BT-20`–`BT-28`, `API-23`)

**State: in progress / pending integration.** Concurrent agents own
`services/game`, so no completion claim is made here.

- **Files/components:** `packages/shared-types/src/api.ts` and `ws.ts`
  (session + panel request/response types); `services/game/src/app.ts`,
  `engine.ts`, `repo.ts`; `services/game/migrations/` (session/panel columns and
  indexes); wallet call boundary in `services/game/src/wallet.ts`; player UI in
  `apps/web` (owned by another agent).
- **Acceptance tests:** server-side session create/list/stop at a waiting-round
  boundary; stop rules (rounds left, target, stop-on-loss) evaluated on the
  server; two panel IDs (`f`, `s`) settled independently; combined per-player
  stake cap enforced atomically with wallet debit; idempotent replay of session
  and bet requests. Cover in `packages/shared-types/test/`, `services/game/test/`
  and `scripts/integration-test.sh`. No client-only auto-bet may satisfy this.
- **Dependencies:** P1.2 frame/ack contract for `auto_start`/`auto_stop`; wallet
  idempotency; migration naming and backward-compatibility gate.

### P1.2 Versioned socket envelope and compatibility (`BT-05/07/14`, `RT-01`–`RT-10`, `API-05`–`API-09`)

**State: in progress / pending integration.** Concurrent agents own
`services/realtime/api-gateway` and `apps/web`.

- **Files/components:** `packages/shared-types/src/ws.ts` (named frames,
  envelope, snapshot type); `services/realtime/src/realtime.ts` (additive
  `t`/`reqId` envelope, replay dedupe, full connect snapshot, crash frame with
  seed and final multiplier); `services/api-gateway/src/ws-proxy.ts` (Origin
  allowlist); web consumer in `apps/web`.
- **Acceptance tests:** compatibility test proving canonical colon events keep
  working while the named frames (`bet`, `cancel_bet`, `cashout`,
  `round_start`, `betting_closed`, `tick`, `crash`, `bet_ok`/`bet_err`,
  `cashout_ok`/`cashout_err`, `balance`, `feed`, `pong`, `snapshot`) carry the
  specified fields; echoed `reqId` deduped per connection; snapshot on connect
  and reconnect; rejected disallowed Origin; no seed in the crash frame before
  reveal. The outcome-only `crash` frame is followed by a post-settlement
  `round.revealed` event that emits the authoritative seed-bearing `crash`
  frame.
- **Dependencies:** P1.4 seed reveal timing; shared types version bump under
  the OTA compatibility matrix; gateway auth/rate-limit contracts unchanged.

### P1.3 Operator/B2B launch, custody and signed wallet contract

**Explicitly out of scope for this plan.** `POST /v1/operator/launch`, operator
callbacks, API-key + HMAC + IP allowlist, operator-side custody, wallet
`rollback` with unknown-debit tombstone, signed balance/debit/credit calls and
cross-service reconciliation are not scheduled. No operator funds are held or
moved in any acceptance test here. This requires a licence and a custody model
before engineering begins; see `RG-06` and the provisioning blockers.

### P1.4 Fairness seed lifecycle and round audit (`PF-01/04/08`, `GM-08/13/16`)

**State: core implementation landed; integration and hardening still pending.**
Fresh per-round seed, hash-before-betting, post-settlement reveal, the legal
transition guard with append-only round audit, verification masking and active-
round rotation refusal are implemented and unit-tested. Outstanding: durable
reconciliation of `round.revealed` publication, seed-lifecycle audit rows and
secret storage outside the application DB (human/KMS decision). Do not touch
the canonical state names without a recorded decision.

- **Files/components:** `packages/shared-types/src/fairness.ts` (single formula
  source); `services/game/src/engine.ts` (fresh per-round seed tuple, hash before
  betting, reveal after crash and settlement); `services/game/src/app.ts`
  (verification/round-detail endpoints and rotation gate);
  `services/game/src/repo.ts` and `services/game/migrations/` (seed metadata,
  legal transitions, append-only audit); `apps/web/src/features/fairness/` and
  the verifier in `tests/performance/replay-verifier.mjs`.
- **Acceptance tests:** seed non-leak test (round detail exposes plaintext seed
  only after crash + settle; only `SHA256(serverSeed)` is visible during
  betting); legal transition guard rejects `WAITING → CRASHED`-style jumps and
  audits every accepted transition; replay of a recorded round recomputes the
  same crash point; rotation refused while a round is active; no secret seed in
  logs or public frames before reveal.
- **Dependencies:** P1.2 crash-frame and snapshot fields; key storage decision
  for seeds outside the application DB (human decision, not an invented
  feature).

### P1.5 Compliance sign-off (`RG-15`)

**Out of scope for code and still a launch blocker.** Licensing, KYC/AML,
responsible-gambling controls, RNG certification, segregation of player funds,
tax/audit treatment and store policy are external. Evidence generators in this
plan do not substitute for certification. See
[PROVISIONING.md](PROVISIONING.md) §5.

## Priority 2 — assurance and operations

### Delivered in this plan (evidence generators only)

- `tests/performance/rtp-simulation.mjs` — deterministic 10k/100k/1M observed
  RTP, signed house-edge deviation and convergence; documented tolerances
  (0.03 / 0.015 / 0.006); uses the shared fairness source when importable with
  a clearly marked local BigInt fallback. **Not a production RTP certificate.**
- `tests/performance/replay-verifier.mjs` and
  `tests/performance/fixtures/replay.example.json` — offline commitment/reveal
  replay; no wallet, no network.
- [docs/assurance/](assurance/README.md) — seven read-only failover/compliance
  drill runbooks with evidence and sign-off templates. **No drill was executed
  by the assurance agent.**
- `infra/prometheus/alerts.yml` — clearly marked **candidate** RTP drift,
  rounds/min collapse, tick latency and connection-surge expressions. Game
  (`/metrics` on :3003) and realtime (`/metrics` on :3010) now emit the named
  series and Prometheus scrapes both; thresholds are still uncalibrated, so
  these rules remain non-live, carry `candidate="true"`, and must not be routed
  to a pager.

### Still pending

- `AD-05`/`AD-14`/`GM-18`: instrumentation is delivered; validate thresholds
  against a real demo baseline, then remove the candidate label. No alert is
  claimed live until then.
- `GM-17`/`GM-21`/`RT-15`/`AD-15`: execute a thousands-of-bettors load run and
  the signed drills only in an approved environment; capture output from
  [tests/performance](../tests/performance/README.md) and the runbooks.
  The conservative `load-check.mjs` run is not a 10k-socket proof.
- `BT-16`/`WL-14`: race/property tests at the crash boundary (manual cash-out
  versus tick/crash) and wallet chaos/duplicate-response tests. No real money.
- `GM-03/09`/`BT-15`/`RT-17`: legal state model (`PREPARE/BETTING/FLYING/
  CRASHED/SETTLING`), transition guard, arrival-ordered per-tick cash-out queue
  and per-room leader lock. Depends on a recorded decision; do not silently
  rename the canonical states.
- `HI-08/09`/`ARC-05/08/10`: retention policy, read replicas, room/operator
  sharding and rolling engine drain between rounds. Deployment topology only;
  no live infrastructure changes in this plan.

## Validation gates (all must be recorded before any promotion)

| Gate | Command / evidence | Pass condition |
|---|---|---|
| Lint | `pnpm -r lint` | No errors |
| Typecheck | `pnpm -r typecheck` | No errors |
| Unit tests | `pnpm -r test` | All passing |
| Combined checks | `pnpm check:all` | Static gates and integration suite passing |
| Audit | `pnpm audit --audit-level=high` | No high/critical findings. **PASS on the current tree** (0 advisories); the historical post-revert failure with 112 findings is recorded in [DEPLOYMENT_REPORT.md](../DEPLOYMENT_REPORT.md) |
| Migration check | `pnpm migrate:check` plus `bash scripts/migration-naming-check.sh` | Backward-compatible, timestamp-named, down steps present |
| Protocol compatibility | `pnpm --filter @gp/shared-types test` and the socket compatibility test in `scripts/integration-test.sh` | Both dialects pass; `reqId`/snapshot/Origin assertions included |
| Seed non-leak | Fairness tests plus `node tests/performance/replay-verifier.mjs --fixture tests/performance/fixtures/replay.example.json` | Hash visible before reveal; plaintext only after crash/settle; replay matches |
| Dual-panel settlement | Integration tests for `f`/`s` panels and combined cap in `scripts/integration-test.sh` | Independent settlement, no cap bypass, idempotent replay |
| RTP simulation | `node tests/performance/rtp-simulation.mjs` | `pass: true` at 1M rounds, stage tolerances met, formula cross-check matched |
| Load/drill evidence | Local `node tests/performance/load-check.mjs` plus signed runbooks in [docs/assurance/](assurance/README.md) | Approved run recorded; no production target without written approval |

Every gate is a record, not a deployment instruction. The dependency audit now
passes on the current tree, but the manual provisioning inputs, missing load/drill
evidence and external compliance blockers are unchanged by this plan.
