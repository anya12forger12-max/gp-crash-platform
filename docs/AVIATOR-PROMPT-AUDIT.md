# Aviator Reference-Prompt Audit

The five PDFs added to the workspace are treated as build prompts and applied in
the order below. They are original reference designs for a crash game *like*
Aviator; they explicitly state they are not Spribe's proprietary code or APIs.
This platform remains a fictional/play-money build: signed operator-shaped
interfaces are implemented against the internal ledger, never against a real
payment provider.

| # | Source prompt | SHA-256 | Status |
|---|---|---|---|
| 1 | `Aviator-Style Crash Game API Design.pdf` | `d2994adf3a3da069209896a0606422384d50de51902f2285d394a3cb925b05e9` | OK |
| 2 | `Aviator-Style Crash Game Feature Backend Design.pdf` | `e8710af35cefb8b3d8ceb7bddd2c6fb88b16beebd264f0f7bdda56e737d4c54c` | OK |
| 3 | `Aviator-Style Crash Game Features and How the Backend Works.pdf` | `e0b0cdaf4cab25caf5f5a851f902e2ca082a3561b807d4ef0a3264a822a41548` | OK |
| 4 | `Aviator-Style Crash Game Frontend Design Specification.pdf` | `b98eda76d6b10bcff1db95a03ec914c70dbb83c5fa4888ca180343f5b78b1ce7` | OK |
| 5 | `Aviator-Style Crash Game Reference Architecture and Codebase Layout.pdf` | `23964305d014fb309e5fa4bf5e1dcd56a3d58bde6cf20944ede793d73e5ea2b7` | OK |

Legend: **OK** = implemented and tested · **FIXED** = gap closed in the commit
named below · **GAP** = deliberately open, with rationale · **N/A** = not
applicable to this fictional platform.

Each row is re-verified when its prompt is applied; a prompt is only marked
complete after `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test` and
`pnpm -r build` pass and the commit is pushed.

## Prompt 1 completion record

- Commit subject: `feat(aviator): implement reference API adapter for prompt 1`.
- Verified with `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`,
  `pnpm -r build` and `bash scripts/predeploy/predeploy.sh`.
- Implemented the opt-in `?v=1` socket dialect, the root player REST adapter,
  signed operator integration/wallet routes and the play-money launch ticket.
- Contract and rationale live in `docs/specs/11_AVIATOR_REFERENCE_API.md` and
  `docs/DECISIONS.md`; the legacy `apps/aviator-crash` client is unchanged.

## Prompt 2 completion record

- Commit subject: `feat(aviator): enforce feature-backend lifecycle and auto bets`.
- Verified with `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`,
  `pnpm -r build` and `bash scripts/predeploy/predeploy.sh`.
- Added the enforced five-phase transition guard and a `round.settled` audit
  event, server-owned auto-bet sessions through the normal money path, and the
  combined two-panel per-round stake limit in the opt-in v1 adapter.
- Feature mapping lives in `docs/specs/12_FEATURE_BACKEND.md`; play-money
  deviations are recorded in `docs/DECISIONS.md`. Canonical wire contracts and
  `apps/aviator-crash` remain unchanged.

## Prompt 3 completion record

- Commit subject: `feat(aviator): add runtime recovery and reality checks`.
- Verified with `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`,
  `pnpm -r build` and `bash scripts/predeploy/predeploy.sh`.
- Added engine restart recovery that voids the in-flight round and refunds
  placed stakes with stable `void:<betId>` keys, a server-owned `reality_check`
  frame on the opt-in socket, and a deterministic long-run RTP convergence test.
- Runtime mapping lives in `docs/specs/13_RUNTIME_WORKFLOW.md`; deviations are
  recorded in `docs/DECISIONS.md`. No canonical contract changed.

## Prompt 4 completion record

- Commit subject: `feat(aviator): build reference crash game frontend`.
- Verified with `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`,
  `pnpm -r build` and `bash scripts/predeploy/predeploy.sh`.
- Added the responsive game layout, two server-acked bet panels with an Auto
  tab, round/history/feed/top-win components, opt-in synthesized sound,
  translated strings in all three locales and a browser-side crash-point
  verifier. The provider still owns the socket and the wallet still decides
  every payout.
- UI mapping lives in `docs/specs/14_FRONTEND_DESIGN.md`; deliberate deviations
  (no virtualized feed, iframe bridge, client auto-bet loop or performance
  measurement) are recorded in `docs/DECISIONS.md`.

## Prompt 5 completion record

- Commit subject: `docs(aviator): map reference architecture for prompt 5`.
- Verified with `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test`,
  `pnpm -r build` and `bash scripts/predeploy/predeploy.sh`.
- Added `docs/specs/15_REFERENCE_ARCHITECTURE.md`, mapping each reference box,
  round state machine, fairness/RNG, realtime protocol, money flow, data model,
  quality gates and scaling notes to the existing service owners.
- Added `packages/shared-types/test/prompt5-architecture.test.ts` as a layout
  and contract conformance guard: no duplicate client/fairness/social/protocol
  fork, exact five-phase cycle, canonical and v1 dialects, seed commitment and
  8-decimal money. Behavioural evidence remains in the engine, wallet,
  realtime and shared-types suites.
- Rationale and deliberate deviations (no second repo tree, idle-only seed
  rotation, 8dp money, fictional operator, no artificial load gate) are in
  `docs/DECISIONS.md`. `apps/aviator-crash` and all canonical wire contracts
  remain unchanged.

## Deliberate global deviations

- Money stays in the platform contract's 8-decimal string form with `decimal.js`;
  the prompts' 2-decimal examples are display-level projections only.
- The platform's live-round state names (`waiting`/`running`/`crashed`/`settled`)
  are retained for the existing clients. Prompt 2 introduces the five-phase
  reference names as an audit-facing view, not a breaking wire change.
- Operator wallet calls are HMAC-signed and idempotent but settle only the
  fictional internal ledger. No real-money endpoint is contacted.
- The legacy client in `apps/aviator-crash` stays untouched per
  `docs/specs/00_shared_contracts.md`; the modern player surface is `apps/web`.
