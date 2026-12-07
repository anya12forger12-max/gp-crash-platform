# Aviator PDF requirement gap analysis

**Verdict: the app does not implement all Aviator requirements.** The core crash
engine and fairness math are real, but the full product described in the PDFs is
not built. **47 of 242 requirements are implemented, 150 are partial, 42 are
missing and 3 are demo-only stubs.** Nothing was deployed and no code was
changed by this audit.

> **Update (2026-11-30):** the counts and line evidence below are the original
> read-only audit at `5c47b18`. Subsequent conformance work added the additive
> JSON-envelope protocol with origin/reqId/session guards, two independently
> keyed bet panels, a staged post-settlement seed reveal, server-side auto-bet
> sessions with two panels, a legal transition guard with append-only audit,
> and candidate gameplay/connection metrics. Those changes narrow several
> findings but do **not** complete licensing, KYC/AML, operator custody,
> payment rails, or full PDF field-level conformance. See `docs/ROADMAP.md`
> P1.2–P1.4 and `docs/DECISIONS.md` for the current state.
>
> **Update (2026-12-03):** the additive JSON-envelope protocol now mirrors PDF
> key fields at the top level of every frame *and* keeps the canonical nested
> `data`, for `snapshot` (`serverTime`, `round.id/state/seedHash/bettingEndsAt/
> flightStart`, PDF `balance {amount,currency}`, history strings, `limits
> .maxWin`), `round_start` (`seedHash`, `bettingEndsAt`, emitted when betting
> opens), `betting_closed` (`flightStart`), `tick` (`mult`), `crash` (`mult`,
> `seed`, fairness tuple on reveal), `bet_ok`/`bet_err`, `cashout_ok`/
> `cashout_err`, `cancel_ok`/`cancel_err`, `balance` (`amount`, `currency`),
> `feed` (`events`), `pong` (`ts`, `serverTime`), and rejection `message`. The
> web crash panel also has PDF quick-stake amounts. This narrows `RT-*`/`API-*`
> field conformance; it does not add real-money, operator/B2B custody,
> KYC/AML, licensing, payouts or production capability.

## Scope and method

- Requirements source: all nine Aviator PDFs at `/home/anya/rudra/`:
  `Aviator-Style Crash Game Frontend Design Specification.pdf`,
  `Aviator-Style Crash Game Reference Architecture and Codebase Layout.pdf`,
  `Aviator-Style Crash Game Features and How the Backend Works.pdf`,
  `Aviator-Style Crash Game Feature Backend Design.pdf`,
  `Aviator-Style Crash Game API Design.pdf`,
  `Aviator-Style Crash Game Database Design.pdf`,
  `Aviator-Style Crash Game Database Design-1.pdf`,
  `Aviator-Style Crash Game Legal and Compliance Phasing.pdf`, and
  `Aviator-Style Crash Game Project Structure and Build Guide.pdf`.
  The original 242-ID table was produced from the first five; the remaining
  four were reviewed separately for database, legal-phasing and build-guide
  gaps and are reflected in `docs/ROADMAP.md` and `docs/DECISIONS.md`.
- Text was extracted with `pdftotext -layout` and decomposed into 242 IDs
  (`GM` game mechanics, `BT` betting, `PF` fairness, `WL` wallet, `RT` realtime,
  `UI` frontend, `AD` admin, `NOT` notifications, `HI` history, `RG`
  responsible gaming/security, `API`, `ARC` architecture).
- Implementation evidence was gathered read-only from
  `gp-crash-platform` at `5c47b18`; the audit was confirmed against
  `0fbad86` (the intervening commits touch only ops/docs). Source line
  evidence is unchanged for the original table.
- `IMPLEMENTED` means the requirement is substantively satisfied;
  `PARTIAL` means some implementation exists but does not conform to the
  specified contract, state model or scope; `MISSING` means no matching
  implementation was found; `DEMO-ONLY-STUB` means backend-free static demo
  or fully stubbed browser tests, not production capability.

## Status by area

| Area                            | Implemented | Partial | Missing | Demo-only stub |
| ------------------------------- | ----------: | ------: | ------: | -------------: |
| Game mechanics (`GM`)           |           7 |      11 |       3 |              0 |
| Betting and cash-out (`BT`)     |          11 |      12 |      11 |              1 |
| Provably fair (`PF`)            |           8 |       8 |       0 |              0 |
| Wallet and ledger (`WL`)        |           4 |       9 |       5 |              1 |
| Realtime and sockets (`RT`)     |           2 |      17 |       3 |              0 |
| Frontend/UI (`UI`)              |           5 |      22 |       2 |              0 |
| Admin/ops (`AD`)                |           3 |      10 |       3 |              0 |
| Notifications (`NOT`)           |           1 |       4 |       3 |              0 |
| History/stats (`HI`)            |           2 |      10 |       3 |              0 |
| RG/security/compliance (`RG`)   |           0 |      16 |       2 |              0 |
| API and data models (`API`)     |           3 |      16 |       4 |              1 |
| Architecture/deployment (`ARC`) |           1 |      15 |       3 |              0 |
| **Total**                       |      **47** | **150** |  **42** |          **3** |

## What is genuinely implemented

| Requirement                                                                                    | Evidence                                                                                                                                                 |
| ---------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Continuous round cycle, betting window, 100 ms ticks, short inter-round gap (`GM-01/02/06/20`) | `services/game/src/engine.ts:247-352`; `services/game/src/config-sync.ts:57-59`                                                                          |
| Crash point fixed before betting closes and hidden until reveal (`GM-04`, `PF-02/03/07`)       | `services/game/src/engine.ts:254-277`; `services/game/src/app.ts:913-936`; `packages/shared-types/src/fairness.ts:21-94`                                 |
| Server-authoritative manual cash-out, server clock boundary, idempotent claims (`BT-11/12/13`) | `services/game/src/app.ts:2235-2279`; `services/game/src/repo.ts:616-625`                                                                                |
| Auto cash-out evaluated server-side every tick, target strictly above `1.00x` (`BT-17/18`)     | `services/game/src/engine.ts:483-530`; `services/game/src/app.ts:2090-2099`                                                                              |
| Bet idempotency by client key and wallet debit before bet confirmation (`BT-03/04/09`)         | `services/game/src/app.ts:2121-2145`; `services/game/src/repo.ts:568-601`                                                                                |
| Provably fair hash commitment, verification endpoint and browser verifier (`PF-05/09/10/11`)   | `services/game/src/app.ts:2028-2066`; `apps/web/src/features/fairness/{verify.ts,fairness-screen.tsx}`; `packages/shared-types/test/index.test.ts:30-53` |
| Interrupted-round reconciliation with refunds (`GM-10`)                                        | `services/game/src/engine.ts:395-481`; `services/game/src/repo.ts:655-669`                                                                               |
| Decimal-string money, ledger idempotency and double-entry postings (`WL-05/07/15/19`)          | `packages/shared-types/src/money.ts:1-29`; `services/wallet/src/ledger.ts:127-323`; `docs/DECISIONS.md:30-31`                                            |
| Admin RBAC, internal-only admin API and hash-chained admin audit (`AD-02/09/16`)               | `services/admin-risk/src/app.ts:242-621`; `services/admin-risk/migrations/001_admin_risk.cjs:47,67-69`                                                   |
| Canvas flight curve, server-synced clock, DPR cap and reduced motion (`UI-06/08/09`)           | `apps/web/src/features/crash/canvas.ts:1-13,105-144,331-353`; `apps/web/src/styles.css:69-82`                                                            |
| Shared protocol package and error envelope (`API-10/15/24`)                                    | `packages/shared-types/src/{api.ts,ws.ts,events.ts,errors.ts}`                                                                                           |
| In-memory live round state plus durable transitions (`ARC-06`)                                 | `services/game/src/engine.ts:292-341`; `services/game/src/repo.ts:486-494,533-543`                                                                       |

## Priority 1 — blocking gaps

These are the differences that prevent the app from being the product in the
PDFs, not just cosmetic deviations. None is fixed by deployment.

### P1.1 Auto-betting and dual bet panels are absent (`BT-20`–`BT-28`, `API-23`)

The PDFs specify server-side auto-bet sessions with stake, target, rounds left
and stop rules, plus two independently settled panels with a combined
per-player stake cap. `auto_sessions` has no matches in the tree; the bet
schema and `game_rounds`/`bets` tables have no `operator_id` or `panel` field
(`packages/shared-types/src/api.ts:167-170`,
`services/game/migrations/001_game.cjs:52-67`). Only a legacy client-side
auto-bet exists (`apps/aviator-crash/src/components/Main/bet.tsx:148-178`).

**Acceptance:** persistence plus socket `auto_start`/`auto_stop`, server-side
round-boundary placement and stop-rule evaluation, two panel IDs per player,
combined limit enforcement, and settlement tests covering both panels.

### P1.2 Socket protocol does not match the specified contract

`BT-05/07/14`, `RT-01`–`RT-10`, `API-05`–`API-09` assume a JSON envelope with
`t`, echoed `reqId`, and named frames `bet`, `cancel_bet`, `cashout`,
`round_start`, `betting_closed`, `tick`, `crash` (carrying seed and final
multiplier), `bet_ok`/`bet_err`, `cashout_ok`/`cashout_err`, `balance`, `feed`,
`pong`, and a full connect snapshot (`serverTime`, round, balance, `myBets`,
history, limits). The implementation uses colon-delimited events and ack
callbacks (`packages/shared-types/src/ws.ts:3-32`,
`services/realtime/src/realtime.ts:37-76,541-551`), with no `reqId` envelope,
no `betting_closed` frame, no `balance`/`pong`, no seed in `round.crashed`
(`services/game/src/engine.ts:343`), and no single snapshot frame. The raw WS
proxy also has no Origin allowlist (`services/api-gateway/src/ws-proxy.ts:100-125`).

**Acceptance:** versioned protocol adapter implementing the field/frame table,
`reqId` replay dedupe, full snapshot on connect/reconnect, seed + final
multiplier on crash, origin check on handshake, and a compatibility test.

### P1.3 No operator/B2B integration and no signed wallet contract

`API-03/04/14`, `AD-10/11`, `WL-01/02/04/08/12/13/14`, `RG-06` describe an
operator launch handshake (`POST /v1/operator/launch`), operator callbacks for
rounds/bets/limits/block/config/freebets, API-key + HMAC + IP allowlist,
operator-side custody, signed balance/debit/credit/rollback calls with unique
`txId` and timestamps, and reconciliation across services. None exists:
there is no `operator/launch` route, no wallet `rollback` route (only SQL
`ROLLBACK` for local transactions), `services/game/src/wallet.ts:21-38` sends
a static `x-service-token`, and the bet debit is a separate HTTP call before
the bet insert rather than one database transaction.

**Acceptance:** operator API surface and signed callback contract; wallet
`rollback` including unknown-debit tombstone; HMAC + timestamp verification;
atomic bet/ledger write or documented saga with reconciliation; timeout and
chaos tests for duplicate/out-of-order responses.

### P1.4 Fairness seed lifecycle and round audit are incomplete

`PF-01/04/08`, `GM-08/13/16`, `GM-15`: one active server seed is reused until
rotation (`services/game/src/repo.ts:388-392`), the seed is not revealed in the
crash frame or on every round, the plaintext seed sits in a DB column
(`services/game/migrations/001_game.cjs:15`), and `setRoundStatus` writes no
audit row (`services/game/src/repo.ts:533-543`).

**Acceptance:** unique seed per round, hash before betting, reveal after
crash, secret storage outside the application DB, legal transition checks with
an append-only transition audit, and seed/hash/crash in round detail.

### P1.5 Compliance sign-off remains external (`RG-15`)

Licensing, KYC/AML, responsible-gambling controls, RNG certification, fund
segregation, tax/audit treatment and store policy are not implemented in code
and are explicitly open in `docs/DECISIONS.md:207-214` and
`docs/TODO_HUMAN.md`. This remains a launch blocker independent of engineering.

## Priority 2 — assurance and operations

- `AD-05`, `AD-14`, `AD-07`, `GM-18`: game and realtime now expose
  `/metrics` with the counters/histograms named beside the candidate rules,
  and Prometheus scrapes both services. Thresholds are still uncalibrated,
  so the rules remain `candidate="true"` and must not be routed to a pager.
- `GM-17`, `GM-21`, `RT-15`, `AD-15`: no million-round RTP simulation, no
  seed-to-round replay tool, no thousands-of-bettors load run (the load probe
  in `tests/performance/` is conservative and unexecuted), and no failover or
  compliance drills.
- `BT-16`, `WL-14`: no race/property tests around the crash boundary and no
  wallet chaos suite.
- `GM-03/09`, `BT-15`, `RT-17`: canonical round states remain
  `waiting/running/crashed/settled` rather than the specified
  `PREPARE/BETTING/FLYING/CRASHED/SETTLING`. A legal-transition guard with an
  append-only audit is now implemented, but manual cash-out is still an
  immediate HTTP claim rather than an arrival-ordered per-tick queue, and the
  leader lock is global rather than per room. Renaming the canonical states
  requires a recorded decision; keep the additive adapter dialect.
- `HI-08/09`, `ARC-05/08/10`: no retention policy in code, no read replicas,
  no room/operator sharding, and no rolling engine drain between rounds.

## Priority 3 — frontend and UX conformance

- `UI-20`, `NOT-06`: no sound cues (`new Audio` has no matches).
- `UI-24`, `NOT-08`: no signed-iframe `postMessage` bridge or operator shell
  integration; CSP/origin checks for embedding are absent.
- `UI-03/04/05`, `BT-29/31/32`: two independently keyed bet panels and the
  additive envelope bridge are now present, but the desktop grid still switches
  at 768px rather than the specified 1024px, the `10/50/100/500` quick amounts
  are still absent from the crash screen, and there is no unified win/error
  toast across both panels.
- `UI-23`, `RT-22`: locale dictionaries exist (`apps/web/src/i18n/`), but
  components do not use `t()` and there is no RTL support.
- `UI-14`, `HI-05/10/13`, `NOT-01`: chat lacks emoji/block/report/collapse,
  top wins lacks month/year tabs, history uses offset rather than cursor
  pagination, there is no reality-check emitter, and the literal `/v1/me`,
  `PUT /v1/settings` and `/v1/rounds/{id}` routes are absent.
- `BT-34`, `UI-25`: the demo-only Playwright suite was removed at the user's
  explicit request; the remaining E2E configuration stubs `/v1/*`. Restoring
  real browser coverage is a decision, not an implicit part of this plan.

## Honest limitations

- This is a read-only source audit, not a runtime or penetration test. No
  container builds, HTTPS smoke tests, load runs or managed-service checks
  were performed because nothing is deployed.
- "Partial" frequently means a materially different implementation (wallet
  model, socket protocol, state machine), not a small naming difference.
- Several PDF entries are themselves open questions (room model, betting pause,
  native app, jurisdictions and player-seed policy). Those require a human
  decision recorded in `docs/DECISIONS.md` / `docs/TODO_HUMAN.md`.
- **Nothing in this document changes the Phase 50 verdict: not deployed,
  NO-GO.** These gaps are in addition to the provisioning and legal blockers
  in [DEPLOYMENT_REPORT.md](../DEPLOYMENT_REPORT.md) and
  [PROVISIONING.md](PROVISIONING.md).

## Appendix: full status index (242 IDs)

### Implemented (47)

- `GM`: 01, 02, 04, 06, 10, 14, 20
- `BT`: 01, 03, 04, 06, 09, 11, 12, 13, 17, 18, 30
- `PF`: 02, 03, 05, 06, 07, 09, 10, 11
- `WL`: 05, 07, 15, 19
- `RT`: 07, 18
- `UI`: 06, 08, 09, 16, 29
- `AD`: 02, 09, 16
- `NOT`: 03
- `HI`: 07, 12
- `RG`: none
- `API`: 10, 15, 24
- `ARC`: 06

### Partial (150)

- `GM`: 03, 05, 07, 08, 09, 11, 12, 15, 16, 18, 19
- `BT`: 02, 05, 07, 08, 10, 14, 19, 29, 31, 32, 33, 35
- `PF`: 01, 04, 08, 12, 13, 14, 15, 16
- `WL`: 01, 02, 03, 06, 09, 10, 11, 16, 17
- `RT`: 01, 02, 03, 04, 05, 08, 09, 10, 11, 12, 14, 16, 17, 19, 20, 21, 22
- `UI`: 01, 02, 03, 04, 05, 07, 10, 11, 12, 13, 14, 15, 17, 18, 19, 21, 22, 23, 25, 26, 27, 28
- `AD`: 01, 03, 04, 06, 07, 08, 10, 11, 12, 13
- `NOT`: 02, 04, 05, 07
- `HI`: 01, 02, 03, 04, 05, 06, 10, 13, 14, 15
- `RG`: 01, 02, 03, 04, 05, 07, 08, 09, 10, 11, 12, 13, 14, 16, 17, 18
- `API`: 01, 02, 05, 06, 07, 08, 09, 11, 12, 13, 16, 19, 20, 21, 22, 23
- `ARC`: 01, 02, 03, 04, 07, 09, 11, 12, 13, 14, 15, 16, 17, 18, 19

### Missing (42)

- `GM`: 13, 17, 21
- `BT`: 15, 16, 20, 21, 22, 23, 24, 25, 26, 27, 28
- `PF`: none
- `WL`: 04, 08, 12, 13, 14
- `RT`: 06, 13, 15
- `UI`: 20, 24
- `AD`: 05, 14, 15
- `NOT`: 01, 06, 08
- `HI`: 08, 09, 11
- `RG`: 06, 15
- `API`: 03, 04, 14, 17
- `ARC`: 05, 08, 10

### Demo-only stub (3)

- `BT-34`, `WL-18`, `API-18` — backend-free static demo and fully stubbed
  browser tests; not production functionality.
