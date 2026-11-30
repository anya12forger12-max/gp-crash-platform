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
- Local full gates and predeploy remain authoritative for code verification.
  GitHub Actions code checks now run and pass; the separate Vercel preview
  deployment is still account-rate-limited (“upgradeToPro=build-rate-limit”).

## Verified state

`main` is verified at `fdbca39b` (the current code tree; this docs-only refresh
is layered on top). The following all pass on that code tree:

- `pnpm -r lint && pnpm -r typecheck && pnpm -r test && pnpm -r build`
- Root release/OTA tests: `vitest run test/ota-publish.test.ts
  test/release-workflows.test.ts` — 2 files / 14 tests
- `scripts/deploy-readiness-check.test.mjs` — 9/9 tests
- `scripts/predeploy/predeploy.sh` — PASS
- `scripts/stack-check.sh`, `scripts/stack-check-gate.test.sh`,
  `scripts/compose-drift-check.sh`, `scripts/k8s-check.sh`,
  `scripts/deploy-readiness-check.mjs` — PASS
- GitHub Actions code checks on merged PR #48 (`e037cf98`): audit, build,
  dependencies, detection, dockerfiles, migrations, secrets/gitleaks, static
  and test all PASS

Full revalidation totals: 137 test files / 1,692 passing tests (plus expected
skips); representative suites are web 48 files / 396 tests, API gateway 8 files
/ 187 tests, referral 4 files / 47 tests and tournaments 2 files / 69 tests.
No chunk-size warning is emitted. The merged motion and demo-tunnel Host
regressions remain present.

## Landed work

### Motion, UI and component system

| Item | Disposition | Notes |
|---|---|---|
| PR #27 — NEON-2077 component system | Merged (`8d82a5ea`) | Shared UI primitives; no backend or money changes. |
| PR #28 — NEO-2077 motion engine | Merged (`7f5d320d`) | Docs and gates completed alongside the engine. |
| PR #35 — NEON accessibility/adoption | Reconciled via PR #39 (`6120728d`) | Main’s motion structures win; PR #35’s contrast helpers, focus/tap fixes, ARIA corrections and shared `Sheet` adoption are kept. |
| PR #31 — cinematic public homepage | Merged externally (`c296d10e`) | Reopened after being closed; final tree was accepted and re-verified rather than reverted. Its landing copy was clarified by PR #48: the demo is informational and never places a bet, moves a wallet or opens a socket. |
| PR #41 — cinematic demo/signed-APK tree | Closed as superseded | It conflicted with main and bundled unrelated dependency/branding rewrites. |
| PR #48 — component, PDF UX and operator leftovers | Merged externally (`e037cf98`) | Scene-art colours tokenised; shared `BettingControls`, guarded `C` cash-out shortcut, opt-in sound cue, support link and local-only reality-check card. No gameplay, wallet, route or test-ID contract changed. |

### Money, auth and gameplay hardening

| Item | Disposition | Notes |
|---|---|---|
| PR #14 — admin-risk peer path encoding | Merged (`f91331cb`) | Path segments are encoded before proxying. |
| PR #25 — auth return-path external destinations | Merged (`40ec65bd`) | Lint fix applied on the PR branch before merge. |
| PR #32 — responsible-gaming exclusion sessions | Merged (`a18a34a0`) | Sessions revoked before an exclusion is reported active. |
| PR #33 — generated-stack credentials | Merged (`15023b31`) | Usable credentials are no longer shipped by the generator. |
| PR #38 — tournament settlement | Merged (`d1235f65`) | Settlement scoring is exactly-once and win-only. |
| PR #34 — withdrawal/account/gateway defects | Merged externally (`aef7fde8`) | Audited: hardened token handling, `WithdrawalIdempotencyKey` contract and payment references retained. Its tree was not taken wholesale. |
| PR #21 — Aviator reference API and generic fixes | Generic fixes ported via PR #43 (`ce93e180`); full tree merged externally (`48c336e5`) | Gateway raw webhook/signature forwarding, `Idempotency-Key` replay hardening, anonymous rate-limited password recovery and Docker readiness landed first; the full tree was re-verified afterwards. |
| PR #36 / #37 — deploy example and stack-check cleanup | Merged (`635d5ee8`, `1fc4543c`) | Env password alignment and deduplicated assertions. |
| PR #42 — pinned Vite demo-tunnel Host guard | Merged (`2cc22b65`) | A serve-only plugin rejects foreign Host headers and WebSocket upgrades at runtime, with 13 focused regressions. |
| PR #46 — bounded raw signed bodies | Merged (`fc94748f`) | Oversized declared lengths and chunked reads are capped at 1 MiB without changing HMAC-verified bytes. |
| PR #49 — admin sockets/withdrawal authority | Merged (`a543dce6`) | Admin socket and withdrawal authority changes plus deploy-readiness updates; re-verified end to end. |
| PR #53 — atomic cross-identifier registration | Merged (`296b1a2b`) | A transactional claim makes concurrent username/email/phone registrations non-enumerating and authoritative. |
| PR #57 — referral, Host bypass and image builds | Merged externally (`ec52cfe4`) | In-process referral credit serialisation, Host-guard repair and Docker patch/tarball build fixes. |
| PR #59 — cross-pod referral credit lock | Merged (`634c27e8`) | Shared Redis `SET NX` lock with compare-and-delete release; claim and batch re-read under the same lock, so overlapping pods cannot pay the same commission set twice. Deploy-readiness assertions updated. |
| PR #58 — tournament rate-limit test isolation | Merged (`00b49d90`) | The loss-window test uses the harness’s high limit, removing a shared-counter source of flaky 429s. |

### Deployment and release gates

| Item | Disposition | Notes |
|---|---|---|
| PR #18 — production compose safety gate | Merged (`537abac1`) | Required-tag gate restored. |
| PR #26 — demo-tunnel host/header hardening | Reconciled via PR #39 | `GP_DEMO_TUNNEL=1` requires one exact host; `/v1` and `/ws` strip client IP headers. |
| PR #4 — dev-readiness fixes | Reconciled via PR #39 | Vite target, crash-canvas DOM fallback, admin favicon and README service table. |
| PR #44 — deployment and money-control regressions | Merged externally (`1332b099`) | Deploy workflows, OTA publishing, sockets, referral/repo and responsible-gaming fixes pass all gates and deploy checks. |
| PR #45 / #47 — docs refreshes | Merged (`5d1dc98b`, `102af914`) | Early remediation and motion evidence snapshots. |
| PR #50 — optional credentials in generated stacks | Merged (`ff575a55`) | `OTP_DELIVERY_TOKEN`, `OPERATOR_API_KEY` and `OPERATOR_WEBHOOK_SECRET` are environment references, not fabricated `LLLL...` values. |
| PR #51 — final NEO-2077 report | Merged (`dc645a0d`) | Cinematic verification record. |
| PR #55 — deploy gates after homepage merge | Merged (`1bbf976f`) | Regenerated Compose/K8s manifests, personalization `/ready` route with regression test, AWS SigV4 test-vector allowlist. |
| PR #52 — operator OTP config in generated stack | Merged (`7c123c4f`) | Required mode/URL are operator-supplied; generator-based port keeps committed Compose files reproducible. |
| PR #54 — HTTPS before OTA service token | Merged (`f28fa5f3`) | Remote registration targets must be HTTPS; loopback dev remains allowed. |
| PR #56 — generated Compose drift gate | Merged (`07a68ebe`) | Regenerates both Compose files in a temporary worktree and diffs; a hand-edited stack is rejected. |
| PR #60 — robots.txt and CI reconciliation | Merged (`9566bd98`) | Static SEO file plus post-merge CI evidence; no application behaviour change. |
| PR #61 — remediation plan refresh | Merged (`a8ad7c08`) | Records PR #48 and the verified state after the later referral/tournament fixes. |

### Opt-in operator bridge (PR #48)

- `OPERATOR_INTEGRATION_ENABLED=false` by default; partial configuration is a
  startup error, and production launch/callback URLs must be HTTPS.
- The runtime only mirrors already-committed `bet.placed`/`bet.settled` events
  into an idempotent outbox with signed callbacks, retry/backoff/dead-lettering
  and hash-chained failure audits. It never writes a wallet balance.
- Money remains an exactly-8-decimal string, event ids are deterministic
  UUIDv4-shaped values, and outbox reads are finance/superadmin only.
- Live launch and settlement delivery remain disabled until `docs/TODO_HUMAN.md`
  §G (G1–G8) supplies the operator role, money model, URLs, secrets, audit admin
  and retry policy. No secret or live endpoint is configured in this repo.

## Scope decisions and closed PRs

- **PR #21 was merged externally after the focused ports landed.** The
  individually verified fixes from #43 remained intact; the full tree was then
  accepted as `48c336e5` and re-verified end to end.
- **PR #31 was merged externally after being reopened.** It is not treated as a
  superseded tree now; its final tree was accepted and its landing copy was
  clarified by PR #48.
- **PR #29 and PR #41 remain closed as superseded.** #29 targeted a differently
  named required-tag variable on a divergent lineage; #41 bundled unrelated
  dependency/branding rewrites.
- **PR #34 and PR #4 trees were not taken wholesale.** Both would weaken the
  merged security posture or drop merged motion work; only individually
  verified changes were ported.
- **Stale PR branches were not accepted wholesale.** PR #52 and #56 acquired
  older trees that would have removed security gates; only their small,
  generator/test-only changes were ported and verified. PR #54 and #59 were
  rebased onto current `main`, with missing deployment guards added before
  merge.

## Remaining gaps and external inputs

- **Admin host allowlist still fails closed.** Real office/VPN egress CIDRs are
  required before it can be enabled; it is intentionally not guessed.
- **Device-level FPS/CPU/memory profiling is unavailable** in this hermetic
  workspace. Bundle sizes and gate results are measured; runtime smoothness on
  physical devices remains unmeasured and is reported honestly as such.
- **Vercel preview deployment is blocked** by an account-level build-rate limit
  (`upgradeToPro=build-rate-limit`). It affects PR #48 and the latest `main`
  commit; it is not a code failure. All GitHub Actions code checks pass, and
  local gates plus predeploy remain the authoritative verification evidence.
- The earlier ~986–988 kB monolithic web chunk warning is resolved by the
  landed code splitting: the final build’s largest web chunk is 402.31 kB raw /
  133.30 kB gzip, and no chunk-size warning is emitted.
- **Live operator launch/settlement is intentionally disabled** pending
  `docs/TODO_HUMAN.md` §G. The contract, env gate, runtime and tests are in
  place; no external operator endpoint or real money rail is contacted.

## Follow-up checklist

1. Supply real admin office/VPN CIDRs, then enable and verify the allowlist.
2. Resolve the Vercel build-rate limit (or upgrade the account), then re-run the
   preview deployment. GitHub Actions code checks already pass.
3. Profile motion on real low-end devices if that hardware becomes available.
4. Supply `docs/TODO_HUMAN.md` §G inputs before enabling the operator bridge;
   keep it disabled until then.
5. Keep documentation and deploy checks current when new verified fixes land.
