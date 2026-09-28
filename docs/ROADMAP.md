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

**Current state:** one game. The crash engine is hardcoded to the `crash` code.

**Engineering impact — larger than it looks.** The data model already carries a
`game` column on bets and feed entries, but almost everything else assumes one
game:

- `services/game` engine: the multiplier curve, round lifecycle, and settlement
  are crash-specific.
- Provably-fair: seeds are committed per round; slots need a different
  fairness proof (RTP verification, not a crash-point commitment).
- Sports betting additionally needs an **odds feed** with its own data licence,
  plus line/void/ postponed-event handling. That is a data-rights problem before
  it is a code problem.
- Settlement: a slot spin is a single outcome; sports is a multi-leg
  accumulator. The ledger and idempotency model assumes one stake, one payout.

**Suggested order:** refactor the engine behind a `GameEngine` interface with
crash as the first implementation, *then* add a deterministic second game
(a simple slot) to prove the abstraction. Sports betting last, and only with a
feed and a licence in hand.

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
