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

`main` is verified at `fc94748f` (PR #46). The full gate chain
(`pnpm -r lint && pnpm -r typecheck && pnpm -r test && pnpm -r build`), the
predeploy script, `stack-check.sh`, `stack-check-gate.test.sh`, `k8s-check.sh`
and the six deploy-readiness checks all pass. The web suite is
38 files / 332 tests; the gateway suite is 7 files / 163 tests. The merged
motion and demo-tunnel Host regressions remain present.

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
| PR #21 — Aviator reference API and generic fixes | Generic fixes ported via PR #43 (`ce93e180`); full tree merged externally (`48c336e5`) | Gateway raw webhook/signature forwarding, `Idempotency-Key` replay hardening, anonymous rate-limited password recovery and Docker readiness landed first. The later full-tree merge added the Aviator reference API, its rollback/stake-cap fixes from #23, and new UI/i18n contracts; final gates pass and motion tests are preserved. |
| PR #44 — deployment and money-control regressions | Merged externally (`1332b099`) | Audited as part of final verification; deploy workflows, OTA publishing, realtime sockets, referral/referral-repo and responsible-gaming repo fixes pass all gates and deploy checks. |
| PR #42 — pinned Vite demo-tunnel Host guard | Merged (`2cc22b65`) | Vite 5.4.8 ignores `server.allowedHosts`; a serve-only plugin now rejects foreign Host headers and WebSocket upgrades at runtime, with 13 focused regressions. |
| PR #46 — bounded raw signed bodies | Merged (`fc94748f`) | The webhook/operator `preParsing` hook now rejects oversized declared lengths and caps incremental chunked reads at 1 MiB, closing an unauthenticated memory-exhaustion path without changing the bytes used for HMAC verification. |

## Scope decisions and closed PRs

- **PR #21 was merged externally after the focused ports landed.** The
  individually verified fixes from #43 remained intact; the full tree was then
  accepted as `48c336e5` and re-verified end to end. Its rollback/stake-cap
  fixes from #23 arrived with that branch, not as a separate main PR.
- **PR #31 was closed as superseded.** It bypassed the canonical
  `gp.motion.v1` preferences and duplicated the merged motion landing/test
  contract; its unique accessibility ideas were reconciled through PR #39.
- **PR #41 was closed as superseded.** Its 510-file cinematic demo/signed-APK
  tree conflicted with main and bundled unrelated dependency/branding rewrites;
  the applicable security and deployment fixes landed individually above.
- **PR #29 was closed as already satisfied.** Main requires `IMAGE_TAG` via a
  `${IMAGE_TAG:?required}` interpolation in production compose and enforces it
  in `scripts/stack-check.sh`; the PR targeted a differently named variable on
  the divergent lineage.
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
4. The divergent demo PR lineage is retired: #29/#31/#41 are closed and #21
   was merged externally after its applicable fixes were ported; do not reopen
   the superseded trees.
5. Keep documentation and deploy checks current when new verified fixes land.
