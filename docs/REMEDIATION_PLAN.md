# Remediation plan — NEO-2077 motion engine and platform defects

## Scope and constraints

This plan records what was landed, what was deliberately not landed, and what is
still blocked on inputs outside this repository. The governing constraints were:

- The motion engine is presentation-only. It must not introduce routes,
  gameplay, backend-contract, money-handling, responsive-layout or test-ID
  changes, animate fake results, or block essential actions.
- Reduced-motion, keyboard access, touch behaviour, focus visibility and
  no-flashing requirements remain intact; preferences stay in local
  `gp.motion.v1` storage, never in the backend or money path.
- Money values remain 8-decimal strings handled by `decimal.js`. The platform
  stays fictional/play-money: no real-money integration was added.
- Local full gates and predeploy are authoritative because GitHub Actions is
  billing-blocked (“recent account payments have failed or your spending limit
  needs to be increased”).

## Verified state

`main` is verified at `2cc22b65` (PR #42). The full gate chain
(`pnpm -r lint && pnpm -r typecheck && pnpm -r test && pnpm -r build`), the
predeploy script, `stack-check.sh`, `stack-check-gate.test.sh`, `k8s-check.sh`
and the six deploy-readiness checks all pass. The web suite is
35 files / 306 tests, including the runtime demo-tunnel Host regressions.

## Landed work

| Item | Disposition | Notes |
|---|---|---|
| PR #27 — NEON-2077 component system | Merged (`8d82a5ea`) | Shared UI primitives; no backend or money changes. |
| PR #28 — NEO-2077 motion engine | Merged (`7f5d320d`) | Docs and gates completed alongside the engine. |
| PR #14 — admin-risk peer path encoding | Merged (`f91331cb`) | Path segments are encoded before proxying. |
| PR #25 — auth return-path external destinations | Merged (`40ec65bd`) | Lint fix applied on the PR branch before merge. |
| PR #32 — responsible-gaming exclusion sessions | Merged (`a18a34a0`) | Sessions revoked before an exclusion is reported active. |
| PR #33 — generated-stack credentials | Merged (`15023b31`) | Usable credentials are no longer shipped by the generator. |
| PR #18 — production compose safety gate | Merged (`537abac1`) | Required-tag gate restored. |
| PR #34 — withdrawal/account/gateway defects | Merged externally (`aef7fde8`) | Audited: hardened token handling, `WithdrawalIdempotencyKey` contract and payment references retained. Its tree was not taken wholesale. |
| PR #36 / #37 — deploy example and stack-check cleanup | Merged (`635d5ee8`, `1fc4543c`) | Env password alignment and deduplicated assertions; both verified. |
| PR #35 — NEON accessibility/adoption | Reconciled via PR #39 (`6120728d`) | Conflict-resolved onto current main: main’s motion structures win; PR #35’s contrast helpers, focus/tap fixes, ARIA corrections and shared `Sheet` adoption are kept. |
| PR #26 — demo-tunnel host/header hardening | Reconciled via PR #39 | `GP_DEMO_TUNNEL=1` requires one exact `GP_DEMO_TUNNEL_HOST`; `/v1` and `/ws` strip client `X-Real-IP`/`X-Forwarded-For`. Eight regression tests added. Main’s obfuscator was preserved. |
| PR #4 — dev-readiness fixes | Reconciled via PR #39 | `optimizeDeps.esbuildOptions.target: "es2022"` in web/admin, crash-canvas rejection handled with a DOM fallback, admin favicon, README service table aligned to the declared 21 services. |
| PR #38 — tournament settlement | Merged (`d1235f65`) | Settlement scoring is exactly-once and win-only. |
| PR #21 — selected generic fixes | Ported via PR #43 (`ce93e180`), tree not merged | Gateway now forwards raw webhook bytes and provider signature headers; `Idempotency-Key` is forwarded and used for UUIDv4-validated, owner-scoped replay on player-facing bets and blackjack hands, with a refund when a reused key collides; password recovery is anonymous but rate-limited; Docker build stages get IPv4 DNS and the Laravel classmap source trees. |
| PR #44 — deployment and money-control regressions | Merged externally (`1332b099`) | Audited as part of final verification; deploy workflows, OTA publishing, realtime sockets, referral/referral-repo and responsible-gaming repo fixes pass all gates and deploy checks. |
| PR #42 — pinned Vite demo-tunnel Host guard | Merged (`2cc22b65`) | Vite 5.4.8 ignores `server.allowedHosts`; a serve-only plugin now rejects foreign Host headers and WebSocket upgrades at runtime, with 13 focused regressions. |

## Deliberate non-merges

- **PR #21 and PR #23** belong to a separate Aviator lineage, not to this main
  line. #23 is a fast-forward on #21, while #21 has 15 textual conflicts with
  main. Its two money fixes (`withBetLock` around the per-player/round cap check
  and refund keying by `originalTxId`) target
  `services/realtime/src/aviator-v1.ts` and
  `services/wallet/src/aviator-wallet.ts`, which do not exist on this main.
  Taking those trees wholesale would replace the verified platform; porting the
  fixes here would be dead code. They are left open, not merged. #21's generic
  gateway, idempotency, password-recovery and Docker-readiness fixes were ported
  individually above; its divergent tree was not.
- **PR #31** is a cinematic landing implementation from the pre-merge lineage.
  It has 41 conflicts, bypasses the canonical `gp.motion.v1` preferences and
  duplicates the merged motion landing/test contract. Its unique accessibility
  ideas were already reconciled through PR #39.
- **PR #41** is a 510-file cinematic demo/signed-APK tree from the same
  divergent lineage. It conflicts with main, supersedes the merged motion
  engine and bundles unrelated dependency/branding rewrites. Its security and
  deployment claims are already covered by the individually merged fixes above;
  taking the tree wholesale would discard verified work.
- **PR #29** needs no port: current main already requires
  `IMAGE_TAG` via a `${IMAGE_TAG:?required}` interpolation in production
  compose and in `scripts/stack-check.sh`. It targets a differently named
  variable (`GP_IMAGE_TAG`) on the divergent lineage.
- **PR #34 / PR #4 trees were not taken wholesale.** Both would weaken the
  merged security posture or drop merged motion work; only individually
  verified changes were ported.

## Remaining gaps and external inputs

- **Admin host allowlist still fails closed.** Real office/VPN egress CIDRs are
  required before it can be enabled; it is intentionally not guessed.
- **Device-level FPS/CPU/memory profiling is unavailable** in this hermetic
  workspace. Bundle sizes and gate results are measured; runtime smoothness on
  physical devices remains unmeasured and is reported honestly as such.
- **GitHub Actions cannot run** until the account billing/spending limit is
  fixed. Local gates and predeploy are the authoritative evidence in the
  meantime.
- The main web bundle is ~986–988 kB raw / ~330 kB gzip, above the 500 kB
  warning threshold; this is pre-existing and outside the motion scope.

## Follow-up checklist

1. Supply real admin office/VPN CIDRs, then enable and verify the allowlist.
2. Restore GitHub Actions billing and re-run the same gate chain in CI.
3. Profile motion on real low-end devices if that hardware becomes available.
4. Decide explicitly whether the divergent Aviator/demo PR lineage
   (#21/#23/#29/#31/#41) should be maintained separately or retired; do not
   merge it into this main line without a dedicated migration.
5. Keep documentation and deploy checks current when new verified fixes land.
