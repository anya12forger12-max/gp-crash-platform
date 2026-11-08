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
