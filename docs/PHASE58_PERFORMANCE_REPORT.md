# Phase 58 — measured performance hardening report

Date: 2026-11-26  
Branch: `feat/cyberpunk-vegas-landing`  
Scope: production-grade startup, rendering, API and stability work on the existing NeonVegas / Neo-2077 app. No gameplay, auth, wallet, responsible-gaming or visual contract was intentionally changed.

> **Status of this report:** the "remaining limitations" and the conclusion in sections 8–9 describe the Phase 58 baseline only. The later Phase 59 work measured on the final HEAD met the LCP, Lighthouse-score and chunk-size targets that were unmet here. See `PHASE59_PERFORMANCE_REPORT.md`, especially §7, for the authoritative final figures.

## 1. Method and environment

- The Vite dev server is not usable in this environment: it fails with `Transforming destructuring to the configured target environment ("chrome87", "edge88", "es2020", "firefox78", "safari14" + 2 overrides) is not supported yet`. All browser measurements and QA therefore used the **production build** served at `http://127.0.0.1:5173`, with `/v1` proxied to the local gateway.
- Browser/CDP harness: 91 runs per label — 7 viewports, 3 public and 10 authenticated routes, slow-network emulation at `1920x1080` and `390x844`, and 20 repeated-navigation memory samples. Slow profile: `150 ms` latency, `1.6 Mbps` down, `750 Kbps` up.
- Lighthouse: temporary `lighthouse@12.8.2`, installed under `/tmp/opencode/phase58-lh`. No project dependency was added. Runs: home desktop/mobile and login desktop/mobile, baseline and after.
- Visual/route QA: 280 route × viewport runs (10 public + 30 authenticated routes across 7 viewports), plus a fresh-session interaction smoke.
- Baseline artifact: `/tmp/opencode/phase58-baseline.json`; after artifact: `/tmp/opencode/phase58-after.json`; Lighthouse JSONs: `/tmp/opencode/phase58-lh-baseline/` and `/tmp/opencode/phase58-lh-after/`.

All numbers below are measured from those artifacts. No synthetic or target-inferred metrics are used.

## 2. Initial baseline measurements

### Browser/CDP medians (91 runs)

| Metric | Baseline |
|---|---:|
| FCP | 590 ms |
| LCP (observer; see caveat) | 388 ms |
| CLS | 0 |
| TBT | 0 ms |
| Long-task time | 242 ms |
| Script bytes | 849,690 B |
| Image bytes | 97,168 B |
| Font bytes | 70,544 B |
| API requests | 3 |
| API duration | 75 ms |
| API max request | 35 ms |
| DOM nodes | 96 |
| CDP heap used | 10,648,428 B |
| Wall time | 2,303 ms |

Slow-network medians: FCP `5,452 ms`, LCP `5,852 ms`, long tasks `257.5 ms`, load `7,079 ms`, API duration `518 ms`.

### Lighthouse baseline

| Run | Score | FCP | LCP | TBT | CLS | SI | Unused JS | Bootup |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Home, desktop | 26 | 5,924 ms | 7,051 ms | 3,085 ms | 0.00043 | 6,661 ms | 431 KiB | 6.2 s |
| Home, mobile | 62 | 6,002 ms | 6,763 ms | 25 ms | 0.00043 | 6,002 ms | 434 KiB | 0.6 s |
| Login, desktop | no score / no LCP | 5,957 ms | — | — | 0 | 5,957 ms | — | 0.9 s |
| Login, mobile | no score / no LCP | 5,948 ms | — | — | 0 | 5,948 ms | — | 0.9 s |

The measured home LCP element was the hero `IMG.art-img`. Its phases were TTFB `472 ms`, Load Delay `5,709 ms` (81%), Load Time `131 ms`, Render Delay `739 ms`.

## 3. Bottlenecks identified

1. **Crash/PixiJS and chat were in the initial bundle.** They were only needed on `/crash`, but every route parsed and evaluated them. The entry chunk was `849,690 B` raw / `277,578 B` gzip, above the `250 KB` gzip initial-JS budget in `06_FRONTEND.md`.
2. **The hero image was discovered only after JavaScript parsing.** Load Delay dominated LCP at `5,709 ms`; the hero is the LCP element, and the browser did not see it until the SPA rendered.
3. **Realtime connection state polled at 1 Hz.** `RealtimeProvider` mirrored `socket.connected()` with `setInterval` even though `socket.ts` already emitted `connect`/`disconnect`.
4. **Reward progress had N+1 reads.** Claim progress performed per-key storage lookups instead of one batched read.
5. **VIP tier data was repeatedly read/re-imported**, including dynamic-import work during cash-out.
6. **`/docs` read and parsed OpenAPI on every request.**
7. **Public leaderboards and `/me` reads were serialized or uncacheable**, adding avoidable latency to non-personal data.
8. **Several query shapes had no matching indexes** in history, chat, leaderboard and auth.

Additional gate issues found during final verification were not performance bottlenecks: empty `catch {}` blocks and an unnecessary `let` broke strict lint, and a personalization test leaked rendered DOM between cases. These were fixed without runtime behavior changes.

## 4. Optimizations implemented

### Frontend

- `apps/web/src/app/router.tsx`: `CrashScreen` is now lazy behind the existing `Suspense` boundary. The dynamic specifier is literal and registered in `LAZY_MODULE_SPECIFIERS` in `apps/web/vite.config.ts` so the obfuscator plugin preserves it. Game rules, socket events and visuals are unchanged; only the fetch timing changed.
- `apps/web/index.html`: media-matched `<link rel="preload" as="image" fetchpriority="high">` hints for the three existing hero URLs, injected only on `/`. The `<picture>` element, artwork and responsive selection are unchanged.
- `apps/web/src/features/referral/referral-capture.ts`: native-only Capacitor plugins are imported lazily/deferred instead of loading on the web critical path.
- `apps/web/src/realtime/RealtimeProvider.tsx` and `socket.ts`: connection state is driven by `connect`/`disconnect`/`close` callbacks instead of a 1 Hz interval. Betting gating still reads the same boolean and the 15 s acknowledgement timeout is unchanged.

### Backend

- `services/rewards/src/app.ts` and `repo.ts`: batched claim-key lookups with fallback; no auth, RG or payout logic changed.
- `services/vip/src/index.ts`: hoisted imports and a cached tier ladder. The cash-out consumer still re-reads each player's authoritative progress row.
- `services/api-gateway/src/app.ts`: cached public OpenAPI document read for `/docs`.
- `services/history/src/app.ts` and `services/leaderboard/src/app.ts`: shared cache headers for public, non-personal leaderboard reads; parallel independent reads for `/me`. Player-scoped and balance-changing routes remain uncached.
- Additive migrations only: `services/auth/migrations/003_dormancy_activity_index.cjs`, `services/chat/migrations/002_room_created_index.cjs`, `services/history/migrations/002_query_indexes.cjs`, `services/leaderboard/migrations/003_rank_index.cjs`. No row, constraint, pagination cap or response contract changed.

### Verification-only fixes

- Lint-safe storage fallbacks in `apps/web/src/lib/personalization/personalization-engine.ts` and a lint-safe interval binding in `services/personalization/src/index.ts`.
- `apps/web/test/personalization-center.test.tsx`: added `afterEach(cleanup)` so rendered DOM does not leak between test cases.

No new runtime dependency was added. An experimental Pixi canvas allocation/cache edit was reverted after it produced no measured FPS improvement and would have changed the crash label artwork.

## 5. Before/after measurements

### Browser/CDP medians (identical 91-run harness)

| Metric | Baseline | After | Change |
|---|---:|---:|---:|
| FCP | 590 ms | 240 ms | −59% |
| CLS | 0 | 0 | unchanged |
| TBT | 0 ms | 0 ms | unchanged |
| Long-task time | 242 ms | 89 ms | −63% |
| Max event duration | 0 ms | 0 ms | unchanged |
| Script bytes | 849,690 B | 604,630 B | −29% |
| Font bytes | 70,544 B | 70,544 B | unchanged |
| API requests | 3 | 3 | unchanged |
| API duration | 75 ms | 27 ms | −64% |
| API max request | 35 ms | 11 ms | −69% |
| DOM nodes | 96 | 97 | +1 |
| CDP heap used | 10,648,428 B | 8,886,560 B | −17% |
| Wall time | 2,303 ms | 1,882 ms | −18% |

### Slow network medians

| Metric | Baseline | After | Change |
|---|---:|---:|---:|
| FCP | 5,452 ms | 3,872 ms | −29% |
| LCP | 5,852 ms | 4,290 ms | −27% |
| CLS | 0 | 0 | unchanged |
| Long-task time | 257.5 ms | 55 ms | −79% |
| Script bytes | 849,690 B | 604,630 B | −29% |
| Load time | 7,079 ms | 5,875 ms | −17% |
| API duration | 518 ms | 511 ms | ~unchanged |

### Lighthouse

| Run | Score | FCP | LCP | TBT | CLS | SI | Unused JS | Bootup |
|---|---:|---:|---:|---:|---:|---:|---:|---:|
| Home, desktop baseline | 26 | 5,924 ms | 7,051 ms | 3,085 ms | 0.00043 | 6,661 ms | 431 KiB | 6.2 s |
| Home, desktop after | 56 | 4,805 ms | 5,482 ms | 110 ms | 0.00043 | 4,805 ms | 240 KiB | 1.0 s |
| Home, mobile baseline | 62 | 6,002 ms | 6,763 ms | 25 ms | 0.00043 | 6,002 ms | 434 KiB | 0.6 s |
| Home, mobile after | 68 | 4,705 ms | 5,507 ms | 36 ms | 0.00043 | 4,705 ms | 240 KiB | 0.7 s |
| Login, desktop baseline | no score | 5,957 ms | — | — | 0 | 5,957 ms | — | 0.9 s |
| Login, desktop after | no score | 4,784 ms | — | — | 0 | 4,784 ms | — | 2.0 s |
| Login, mobile baseline | no score | 5,948 ms | — | — | 0 | 5,948 ms | — | 0.9 s |
| Login, mobile after | no score | 4,706 ms | — | — | 0 | 4,706 ms | — | 0.7 s |

Home LCP phases after the hero preload: TTFB `452 ms`, Load Delay `0 ms` (was `5,709 ms`), Load Time `0 ms` (was `131 ms`), Render Delay `5,030 ms` (92% of LCP; was `739 ms`). The discovery problem is fixed; remaining LCP is React render/boot under Lighthouse throttling.

### By viewport (browser harness medians)

| Viewport | FCP baseline → after | Long tasks baseline → after | Heap baseline → after |
|---|---:|---:|---:|
| 3840x2160 | 1,488 → 452 ms | 910 → 184 ms | 10.8 → 9.1 MB |
| 2560x1440 | 488 → 216 ms | 227 → 129 ms | 10.5 → 8.8 MB |
| 1920x1080 | 1,060 → 158 ms | 463 → 54 ms | 10.4 → 8.7 MB |
| 1440x900 | 516 → 220 ms | 167 → 74 ms | 10.3 → 8.8 MB |
| 768x1024 | 460 → 320 ms | 173 → 143 ms | 10.6 → 9.2 MB |
| 390x844 | 428 → 236 ms | 209 → 86 ms | 10.8 → 9.2 MB |
| 360x800 | 776 → 168 ms | 295 → 77 ms | 10.9 → 8.7 MB |

### Repeated-navigation memory

| Metric | Baseline | After |
|---|---:|---:|
| Initial heap | 5.55 MB | 4.79 MB |
| Samples after 20 navigations | 12.30, 20.06, 20.34, 20.04, 20.26 MB | 10.44, 16.87, 17.11, 16.93, 17.18 MB |
| First-to-last growth | 7.97 MB | 6.74 MB (−15%) |

The heap stabilizes after the first couple of navigations in both runs; the after run stabilizes at a lower level.

### Bundle and latency budget

Final production build (`/tmp/opencode/phase58-final-build-2.log`):

- Entry: `606.05 kB` raw / `200.43 kB` gzip — under the existing `250 KB` gzip budget, but Vite still warns about the `>500 kB` raw chunk.
- Lazy crash chunk: `243.54 kB` raw / `80.11 kB` gzip — under the `350 KB` gzip crash budget.
- PixiJS is no longer in the main chunk; it loads with `/crash`.

Latency budget (`scripts/latency-budget-check.sh`) still passes:

- Client wait `15,000 ms`; game timeout `8,000 ms`; RG timeout `3,000 ms`; duplicate replay wait `3,000 ms`.
- New-bet worst case `11,000 ms`, `4,000 ms` spare.
- Duplicate-key worst case `6,000 ms`, `9,000 ms` spare.

## 6. Regression and stability confirmation

- Full monorepo gates: `pnpm -r lint && pnpm -r typecheck && pnpm -r test` passed across 31 workspace projects. Web: 22 test files, 193 tests. Backend suites, including the new rewards batching and realtime connection-change tests, passed.
- Production build passed after all source changes.
- Lazy-crash smoke with a live session: `/crash` loaded `/assets/index-CaqCC3Xp.js` plus `/assets/crash-screen-BKjq9hNw.js`, mounted the Pixi `<canvas>` at `1116x392`, and the three media-matched hero preloads were present on `/`.
- Fresh-session functional smoke: **19/19** checks passed — 13 authenticated route renders (`/crash`, games, notifications, command, discover, rewards, wallet, history, profile, leaderboard), mobile drawer, drawer wallet navigation, command bar, legal link/navigation and login fields.
- Route/visual QA: **280/280** runs completed with zero failures, zero horizontal overflow, zero broken images and zero tiny-text routes. Console and interaction outcomes matched the pre-change QA baseline exactly. The old harness’s mobile-menu check failed identically before and after because its stored QA session was expired; the fresh-session smoke above verifies that interaction as passing.
- Landing animation: `59.9 fps` median, `16.7 ms` p95 frame interval at both `1920x1080` and `390x844` in headless Chromium.
- No auth, wallet, RG, idempotency, timeout or API response-contract changes were made. All new migrations are additive indexes.

## 7. Measurement caveats

1. **Do not use the harness LCP delta.** After the hero preload, the CDP observer reported `lcpMedianMs: 0` and positive LCP entries fell from `57/91` to `29/91`. This is an observer/initiator artifact, not a real 100% LCP improvement. Use the Lighthouse LCP numbers above instead.
2. **Do not use the harness `imageBytes` delta for the hero.** Once the image is preloaded, its initiator changes from `img` to the preload, so the `img`-attributed byte count undercounts it. The hero artwork and URLs are unchanged.
3. **Lighthouse uses simulated throttling.** The remaining `5,030 ms` Render Delay is measured under that model; it is not a real-device measurement.
4. **INP was not reported by Lighthouse.** The harness `maxEventMs` median was `0 ms` before and after; TBT improved materially on desktop and stayed low on mobile, but a true INP claim is not made. Mobile TBT rose slightly from `25 ms` to `36 ms`, still far below the `200 ms` INP budget.
5. **60 FPS is verified only for landing in headless Chromium.** The Pixi crash canvas measured `30 fps` median with software rendering; a real-GPU 60 FPS target remains unverified in this environment.
6. **Backend gains are browser-level observations.** API duration medians improved from `75 ms` to `27 ms`, but individual service query timings were not isolated in this environment.
7. Local QA still shows pre-existing upstream/gateway errors (`401` for the expired harness token, and `502`/`404`/`500` from unavailable local upstreams). They are unchanged by Phase 58 and are not application regressions.

## 8. Remaining limitations

- **LCP target not met:** after LCP is `5,482 ms` desktop and `5,507 ms` mobile, above the `≤ 2.5 s` target. Load Delay is eliminated; Render Delay under throttling is now the dominant cost.
- **Lighthouse score target not met:** `56` desktop and `68` mobile, below `≥ 90`.
- **Main chunk still `>500 kB` raw** (`606.05 kB`; `200.43 kB` gzip). It passes the project’s gzip budget, but Vite’s raw-size warning remains.
- **Login reports no LCP** in Lighthouse, so its visual-loading score cannot be compared directly.
- Real-device GPU, APK WebView and long-session memory behavior beyond 20 navigations were not measured here.
- Further lowering LCP would require reducing the critical React/router path (for example, deferring more shell/auth code or moving critical reveal animation to CSS). That is a separate, higher-risk change and was not done without a fresh measurement cycle.

## 9. Conclusion

Phase 58 produced measured, repeatable improvements without changing product behavior: initial script bytes down 29%, FCP down 59% in the CDP harness and ~19–22% in Lighthouse, desktop TBT down 96%, slow-network LCP down 27%, entry gzip down from `277.6 KiB` to `200.4 KiB`, and repeated-navigation heap growth down 15%. The hero discovery bottleneck was eliminated. The remaining bottleneck is React render time under Lighthouse throttling, so the stated LCP and Lighthouse-score targets are **not** claimed as met.

All full gates, production build, latency budget, route/visual regression and fresh-session functional smoke passed. The Phase 58 work was committed locally in `9e3d243`, `14889f8` and `a486b37`; no push was performed. See `PHASE59_PERFORMANCE_REPORT.md` for the follow-up that closes the remaining targets.
