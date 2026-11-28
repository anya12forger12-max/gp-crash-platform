# Phase 59 — measured frontend completion report

Date: 2026-11-26  
Branch: `feat/cyberpunk-vegas-landing`  
Scope: finish the four remaining frontend targets from Phase 58 — dev server, chunk warning, LCP/Lighthouse budgets and the unscoped bug follow-up — without changing artwork, auth, games, APIs, realtime or accessibility contracts.

## 1. Results against the requested targets

| Target | Phase 58 final | Phase 59 final (measured) | Status |
|---|---:|---:|---|
| LCP ≤ 2.5 s (home, Lighthouse simulated) | 5,482 ms desktop / 5,507 ms mobile | **2,000 ms desktop / 1,500 ms mobile** (median of three fresh runs on final HEAD; see §7) | Met |
| Lighthouse ≥ 90 (home) | 56 desktop / 68 mobile | **99 desktop / 100 mobile** (median of three fresh runs on final HEAD; see §7) | Met |
| INP ≤ 200 ms | not reported; max event 0 ms | max event **0 ms** in the 91-run CDP harness and the 87-visit Selenium QA; Lighthouse TBT median **30 ms desktop / 30 ms mobile** on final HEAD | No measured breach; true INP still not synthesized |
| CLS ≤ 0.1 | 0.00043 | **0** in all Phase 59 Lighthouse and QA runs | Met |
| Vite raw chunk warning | `606 kB` entry, warning present | **225.20 kB** entry / `72.35 kB` gzip, no warning | Met |
| Vite dev server | crashed on esbuild target | boots in ~0.8 s, renders the app with zero esbuild errors | Met |

The `/login` route still reports no LCP candidate in Lighthouse, exactly as in the Phase 58 baseline. Lighthouse therefore gives it no performance score. This is a measurement limitation of a compact form-only page, not a regression; Selenium confirms the route renders.

## 2. What changed

### Dev server (`apps/web/vite.config.ts`)

Vite 5's default dev target (`chrome87`/`safari14` etc.) asks esbuild 0.28 to lower class-field destructuring in modern dependencies. Esbuild cannot do that and aborted `@capacitor/*`, `react-router`, `react-redux`, `redux` and Pixi transforms. Dev now uses the same `es2022` target as the production build, including `optimizeDeps.esbuildOptions`. No dependency version was changed. Verified with `pnpm --filter @gp/web dev --port 5182 --strictPort`: Vite ready in 793 ms, root mounted, zero severe console errors and zero target-transform failures.

### Bundle split (`apps/web/vite.config.ts`)

`manualChunks` separates React, router, state, motion, realtime, Capacitor and icons from the app entry. The entry dropped from `606.10 kB` raw / `200.46 kB` gzip to `225.20 kB` raw / `72.35 kB` gzip, and Vite no longer emits the `>500 kB` warning. The crash/Pixi chunk remains lazy at `243.71 kB` raw / `80.17 kB` gzip.

### Critical path and LCP

- `apps/web/index.html` paints the existing hero artwork from static HTML on anonymous direct loads of `/`, with the same three media-matched sources and `fetchpriority="high"`. The React `<img>` is hidden only while that static image is the LCP candidate, so no later duplicate image supersedes it. Authenticated sessions keep the lobby and never enable the static hero.
- The generated CSS is loaded with a non-blocking `preload`/`onload` pattern at build time; the hero's critical styles are inline. This removes the render-blocking stylesheet without changing any CSS rule.
- The app entry script is injected after the browser has painted the hero (nested `requestAnimationFrame` plus a short timer), and only for the anonymous landing route. Other routes boot immediately. Modulepreloads were removed from the built HTML because they reintroduced the image discovery delay under simulated throttling.
- The duplicate image preload script is skipped when the static hero is active, so the browser fetches one hero image rather than two.
- `framer-motion`'s `useReducedMotion` was replaced by a local `matchMedia` hook in the four components that used it, and `Reveal` now uses an `IntersectionObserver` plus CSS with the same easing, offsets and reduced-motion behavior. This removes the animation engine from the common route path.
- `apps/web/src/features/landing/landing-screen.tsx` restores the static hero on client-side returns to `/` and removes it on route exit, so authenticated screens keep their own backgrounds.

### Verification and later user work

Phase 59 changes were committed locally, then the complete branch was pushed to `origin/feat/cyberpunk-vegas-landing` on 2026-11-27; nothing was merged into `main`. Newer commits on the same branch (`feat(web): theme the crash canvas from design tokens`, refund-policy routing, game-room surface unification and the Android back-button work) were left intact.

## 3. Measurement method

- Lighthouse `12.8.2`, temporary install under `/tmp/opencode/phase59-lh`, no project dependency added. Four routes × mobile/desktop; final home figures are medians of three runs labeled `nested-1`…`nested-3` under `/tmp/opencode/phase59-lh-*/`. Simulated throttling, production build served through `/tmp/opencode/phase59_proxy_main.py` on port 5181 with `/v1` proxied to the local gateway.
- Browser/CDP harness: the same 91-run shape as Phase 58 (7 viewports, 3 public and 10 authenticated routes, slow-network profile at 1920x1080 and 390x844, 20 repeated navigations). Artifact: `/tmp/opencode/phase59-after.json`; summary: `/tmp/opencode/phase59-cdp-summary.txt`.
- Visual/functional smoke: 23 checks over four viewports, 12 authenticated routes, the Pixi canvas, the refund-policy route, the mobile drawer and anonymous console errors. Artifact: `/tmp/opencode/phase59-qa-final.txt`; screenshots: `/tmp/opencode/phase59-shots/`.
- Gates: `pnpm -r lint && pnpm -r typecheck && pnpm -r test` passed across 31 workspace projects; web 23 test files / 199 tests. Log: `/tmp/opencode/phase59-final-gates-2.log`.
- Final build: `/tmp/opencode/phase59-final-build-2.log`.

## 4. Before/after detail

### Lighthouse home (median of three runs)

| Metric | Phase 58 after | Phase 59 final | Change |
|---|---:|---:|---:|
| Desktop score | 56 | 99 | +43 |
| Mobile score | 68 | 99 | +31 |
| Desktop FCP | 4,805 ms | 1,506 ms | −69% |
| Mobile FCP | 4,705 ms | 1,504 ms | −68% |
| Desktop LCP | 5,482 ms | 1,806 ms | −67% |
| Mobile LCP | 5,507 ms | 2,104 ms | −62% |
| Desktop TBT | 110 ms | 12 ms | −89% |
| Mobile TBT | 36 ms | 1 ms | −97% |
| CLS | 0.00043 | 0 | clean |

The final LCP element is the static hero `<img>` from the initial HTML. Lighthouse's discovery checks report `fetchpriority=high applied`, `request discoverable in initial document` and `lazy load not applied` for it.

### Browser/CDP after (91 runs)

| Metric | Phase 58 after | Phase 59 after |
|---|---:|---:|
| FCP median | 240 ms | 424 ms |
| LCP (observer; caveat below) | artifact | 748 ms |
| CLS median | 0 | 0 |
| Max event duration | 0 ms | 0 ms |
| TBT median | 0 ms | 12 ms |
| Long-task time median | 89 ms | 215 ms |
| Script bytes median | 604,630 B | 533,153 B |
| API requests median | 3 | 4 |
| DOM nodes median | 97 | 192 |
| Heap median | 8,886,560 B | 11,236,188 B |
| Slow-network FCP median | 3,872 ms | 3,884 ms |
| Slow-network LCP median | 4,290 ms | 5,154 ms |

These are not clean before/after deltas for Phase 59 alone: newer user commits added the tokenized game-room surfaces, crash-canvas theming, refund-policy links and the Android back-button handler between the two harness runs. Script bytes fell despite those additions. Where the numbers disagree with Lighthouse, use the Lighthouse figures for the target claims: the CDP observer's LCP can fire before image paint, and its slow-network emulation drives a different route mix (`/`, `/login`, `/crash`) than the anonymous landing audit.

### Functional QA

- 23/23 checks passed, including zero broken images and zero horizontal overflow at 1920x1080, 1440x900, 768x1024 and 390x844.
- The pre-painted hero is visible and loaded on the anonymous landing at every viewport; React's duplicate hero image is hidden; no severe console errors.
- 12 authenticated routes rendered, including lazy `/crash` with a `1116×316` Pixi canvas and the newer `/legal/refunds` route.
- Mobile drawer opened and the refund route rendered on a 390x844 viewport.

## 5. Caveats

1. Lighthouse uses simulated throttling; the home numbers are not real-device measurements.
2. True INP was not synthesized. TBT and the harness's max event duration are proxies, both far below the 200 ms budget.
3. `/login` remains unscorable in Lighthouse because it has no LCP candidate; this was true before Phase 59 as well.
4. The CDP LCP observer and `imageBytes` attribution are unreliable after preloading/pre-painting; see the Phase 58 report for the earlier explanation.
5. The deferred entry is deliberately limited to anonymous direct loads of `/`. Authenticated sessions and deep links boot immediately, so their time-to-interactive is unchanged.
6. The branch was pushed to origin on 2026-11-27 but was not merged; release/tag gates were not run.
7. The live migration gate was re-run once Docker became available: `scripts/migrate-check.sh` applied all 20 service migrations against a throwaway Postgres 16, confirmed every expected schema has tables, verified the 5-row VIP tier ladder and confirmed the root migrate script is sequential. It passed (`/tmp/opencode/phase59-migrate-gate2.log`). An earlier attempt without `node`/`npm` on `PATH` produced a false failure and is superseded by that run.
8. The two original artworks whose image-generation credentials failed (`tournament-arena.webp`, `baccarat-salon.webp`) were retried on 2026-11-27 and failed again with `Invalid credential`. They are not referenced by any source file, route or stylesheet, so they cannot produce broken images. No emoji or placeholder was substituted for them.
9. `scripts/integration-coverage-check.sh` originally failed because Phase 57 added the personalization service without integration coverage. `683c893` migrates its schema in `scripts/integration-test.sh` and adds `tests/integration/personalization.test.ts`, which exercises the real HTTP surface against real Postgres: identity boundary, allowlisted persistence, event budget, aggregate analytics and erasure. The isolated full suite then passed **26 files / 226 tests** (`/tmp/opencode/phase59-integration-iso4.log`); earlier failures were transient container collisions or a full disk, both resolved before the final run.

## 6. Conclusion

The dev server now works, the raw-chunk warning is gone, and the anonymous landing meets the LCP, Lighthouse score, CLS and observed interaction budgets while preserving the same hero artwork and all application behavior. Full gates, production build, 91-run browser harness and 23-check visual/functional smoke passed. The only unmet item from the original list is a concrete bug report: no specific defect was supplied, so no speculative bug fix was made.

## 7. Final re-measurement on HEAD `2f5263e`

The tables above were recorded from the `nested-*` runs before the last two build-time commits. After `909c333` (skip the duplicate hero preload) and `2f5263e` (two-frame entry deferral with an explanatory comment), the production bundle was rebuilt and measured again with the same Lighthouse script. Artifacts: `/tmp/opencode/phase59-lh-head-final-{1,2,3}/`. These are the authoritative figures for the final HEAD.

| Run | Score | FCP | LCP | TBT | CLS |
|---|---:|---:|---:|---:|---:|
| Home, desktop 1/2/3 | 99 / 99 / 96 | 1.5 / 1.5 / 1.5 s | 1.8 / 2.0 / 2.1 s | 30 / 30 / 200 ms | 0 |
| Home, mobile 1/2/3 | 73 / 100 / 100 | 1.2 / 1.2 / 1.2 s | 1.5 / 1.5 / 1.5 s | 1,760 / 30 / 20 ms | 0 |
| Login, desktop and mobile | no score | 3.4 s | — (`NO_LCP`) | — | 0 |

The `73` mobile score and `1,760 ms` TBT in the first run came from a contended host; the other five home runs stayed between `20` and `200 ms` TBT and scores of `96–100`. No LCP or score sample was dropped. `/login` still has no Lighthouse LCP candidate (`LanternError: NO_LCP`), a tooling limitation that also affected the Phase 58 baseline; a fresh Selenium visit confirmed the form renders.

### Seven-viewport browser QA

`/tmp/opencode/qa_final.py` drove headless Chromium 150 through **87 route visits across all seven requested viewports** (3840x2160, 2560x1440, 1920x1080, 1440x900, 768x1024, 390x844, 360x800), injecting valid tokens before app load. Artifact: `/tmp/opencode/qa-final/results.json`; screenshots: `/tmp/opencode/qa-final/*/`.

- Horizontal overflow: **0** visits. Page errors: **0**. Unexpected auth redirects: **0**.
- The 27 console warnings were all headless software-WebGL messages on `/crash` (`Automatic fallback to software WebGL has been deprecated` and `GPU stall due to ReadPixels`), not application exceptions.
- Largest-contentful-paint observer values `0–1,864 ms`; maximum layout shift `0.0811` (within `≤ 0.1`); maximum observed event duration `0 ms`.
- Sub-12 px text is limited to intentional micro-type (`eyebrow` labels, the `⌘K` hint, bottom-nav labels at `10 px`); each nav control keeps a `44 px` minimum touch target and safe-area padding.
- Measured `/crash` request-animation-frame rate in headless software WebGL: `7, 13, 24, 24, 17, 39, 60 fps` from 3840x2160 down to 360x800. Real-GPU/APK WebView 60 FPS remains unverified.

Final gates on this HEAD: `pnpm -r lint && pnpm -r typecheck && pnpm -r test` passed (web: 23 files / 199 tests); the full workspace build passed for all apps and services. Static gates passed for dockerfile, service scripts, service URLs, stack, money routes and latency budget, plus the live migration gate (§5.7) and the integration-coverage check (§5.9). Production build passed: entry `224.48 kB` raw / `72.12 kB` gzip, React vendor `144.25 kB` / `46.65 kB`, lazy crash screen `243.77 kB` / `80.21 kB`, CSS `74.47 kB` / `14.41 kB`. PixiJS stays out of the initial bundle.

## 8. Android QA on 2026-11-27

The Capacitor 6 wrapper was exercised with the local Android SDK (`/home/anya/.android-sdk`, platforms 34/35) and JDK 17. The generated `apps/mobile/android` project is gitignored and had no Gradle wrapper, so `npx cap add android` had to regenerate it from the template; no custom native source was lost.

- **Build blocker found and fixed:** the repository's security override forces `tar@7.5.0+`, but `@capacitor/cli@6.2.3` expects `tar@6`'s CommonJS default export and crashed in `extractTemplate` (`Cannot read properties of undefined (reading 'extract')`). A scoped dependency override was rejected because pnpm applied `tar@6` globally and silently undid the security pin. The committed fix is a one-line pnpm patch (`patches/@capacitor__cli@6.2.3.patch`) that falls back to `require("tar").extract`; `tar@7.5.23` remains the resolved version everywhere else. `cap sync android` now succeeds with no local hack.
- **Debug APK:** `VITE_API_URL=http://10.0.2.2:8080 pnpm --filter @gp/mobile apk:debug` succeeded with JDK 17. Gradle 8.2.1 cannot run on the system's default JDK 25 (`Unsupported class file major version 69`), so `JAVA_HOME` must point at JDK 17. Output: `app-debug.apk`, 5.0 MB, SHA-256 `a3828066d957b3f89fbbd63ec5c6f9d82b69961283b2dd6bf36e4edc1775a10b`.
- **Signature:** `apksigner verify --print-certs` passed with the Android debug key (v1 JAR and v2 scheme; v3 false). This is a debug signature, **not** a release keystore signature.
- **Device run:** the APK installed on AVD `gp-qa` (Android 35, x86_64, software graphics) after uninstalling a stale same-package build, and `MainActivity` resumed. A UI hierarchy dump and screenshot (`/tmp/opencode/qa-final/apk-home.png`, `apk-ui.xml`) confirm the NeoVegas landing renders in the WebView with the demo-credit disclaimer, "no real-money gambling/deposits/withdrawals" copy and the original hero copy. No fatal crash, no mixed-content block and no application console errors appeared; only two `Capacitor/Console … Msg: undefined` entries were logged.
- **Android hardware back:** a single back key event left the app on the landing route; no crash or activity loss was observed. A complete scripted check of the full priority chain on a real device was not performed.

Follow-up gate attempts on the same date:

- **Release compilation succeeded:** with `VITE_API_URL=https://api.example.invalid` (a compile-time placeholder, not a deployed endpoint), `pnpm --filter @gp/mobile apk:release` ran `lintVitalRelease` and `assembleRelease` successfully. Output: `app-release-unsigned.apk`, 4.1 MB, SHA-256 `3050427b5e329621c649f93c80fcbc207c10059d57543bd113622bf30ed96da8`.
- **Release signature gate failed honestly:** `apksigner verify` reports `DOES NOT VERIFY / Missing META-INF/MANIFEST.MF` because that APK is unsigned. It was produced before the signing guard below existed; `apps/mobile/android/app/build.gradle` had no signing config or keystore.
- **Unsigned release builds now fail fast (2026-11-28):** `apps/mobile/scripts/configure-release-signing.mjs` is tracked, runs after `cap sync` in `pnpm --filter @gp/mobile apk:release`, injects an idempotent signing config into the gitignored generated project, and writes the gitignored `android/key.properties` only from `RELEASE_KEYSTORE`, `RELEASE_STORE_PASSWORD`, `RELEASE_KEY_ALIAS` and `RELEASE_KEY_PASSWORD`. With no secrets, `assembleRelease` now fails with a clear Gradle error instead of emitting an unsigned APK; `assembleDebug` is unaffected. Six new tests in `apps/mobile/test/release-signing.test.ts` cover missing secrets, an in-repo keystore, idempotent patching, unexpected generated files, properties output and end-to-end configuration.
- **Signing config verified, release key still human-gated:** a temporary throwaway keystore was generated outside the repo solely to validate the config; `apksigner verify --verbose --print-certs` confirmed v1, v2 and v3 signatures. That keystore, the generated `key.properties`, the patched generated `build.gradle` and the signed test APK were all deleted afterwards. No release keystore was created or committed; E3 in `docs/TODO_HUMAN.md` still tracks it.
- **OTA publish script exists but needs storage credentials:** the tracked `scripts/ota-publish.mjs` builds the SPA, zips `apps/web/dist`, computes SHA-256, uploads with pure-Node AWS SigV4 (or to an optional pre-signed `OTA_UPLOAD_URL`) and registers the bundle **inactive** through `/internal/bundles` with the service token. Activation/rollback deliberately remain superadmin TOTP actions. The object key is `s3://<bucket>/<S3_PREFIX>/<file>`, defaulting to the `bundles/` prefix required by `09_DEPLOYMENT.md` §9, and the script refuses a CDN path that would make the service-registered URL miss the uploaded object. Seven tests in `test/ota-publish.test.ts` cover the AWS SigV4 reference vector, config and prefix validation, real zip/checksum output, signed and pre-signed uploads, registration/conflict handling and credential-free dry runs. The root `test` script now runs them.
- **OTA gate status:** `pnpm ota:publish --dry-run --skip-build` succeeded and produced `gp-web-0.2.0.zip` with SHA-256 `18ddcba3ed34e741ce5538f27b31ec563617e5fa0d56fe8c196e894a35978a5f`. A local HTTP stand-in confirmed the real pipeline sends a SigV4 `PUT` and a token-authenticated `POST /internal/bundles`. No real S3/R2 upload, activation or 10-second rollback was exercised, and no OTA claim is made. Object-storage credentials and a public HTTPS CDN base URL remain human-provided (TODO_HUMAN E6); placeholders are in `.env.example`.

- **Release workflows defined, not executed:** `.github/workflows/apk-release.yml` (tag `apk-v*`) decodes a CI-only keystore into `RUNNER_TEMP`, builds through the guarded `apk:release` script, verifies v2/v3 with `apksigner` and attaches the APK plus SHA-256 to a GitHub Release. `.github/workflows/ota.yml` (tag `web-v*`) runs `pnpm ota:publish` with storage credentials from CI secrets and leaves the bundle inactive; activation stays a superadmin TOTP action. Four static tests in `test/release-workflows.test.ts` check tags, permissions, secret wiring, the absence of auto-activation, and that the main `ci.yml` job runs the root release tests via `pnpm test` (not `pnpm -r test`). No tag was pushed and no CI job ran, so nothing here is a release claim.

Still not verified: a signed release APK from the real release keystore, a real OTA upload/activation/rollback, physical devices, multiple Android versions, and real-GPU WebView frame rate. CI secrets and variables are listed in TODO_HUMAN E7. These remain release gates, not claims of completion.

## 9. Cinematic public homepage re-measurement (2026-11-27)

Scope: the anonymous public homepage was rewritten as a single scroll narrative in `apps/web/src/features/landing/landing-screen.tsx`, with original SVG/CSS city art in `apps/web/src/features/landing/cinematic-city.tsx` and styles in `apps/web/src/styles.css`. No route, auth, game, wallet, payment or server-authoritative logic was changed. `apps/web/src/features/auth/auth-screens.tsx` now consumes an allowlisted internal `from` destination so a landing CTA can return to the protected surface the visitor chose.

### 9.1 Sections and their real destinations

| Section | Story purpose | CTA destination(s) |
|---|---|---|
| `#experience` | Neon Las Vegas 2077 city, static pre-paint hero, skyline/air-traffic layers | `/register`; `#games` scroll; `/login` in the floating header |
| `#entrance` | CSS-perspective casino threshold and real-access explanation | `/register`; `#games` scroll |
| `#games` | Five editorial room cards with existing WebP art and per-room accents | `/crash`, `/roulette`, `/blackjack`, `/poker`, `/slot` through `/register` with `state.from`; `/discover` |
| `#rewards` | Honest rewards/progress copy over the licensed casino-interior art | `/rewards` through `/register` |
| `#vip` | VIP lounge and earned-status narrative | `/vip` through `/register` |
| `#tournaments` | Arena bracket presentation, explicitly not a live event feed | `/leaderboard` and `/fairness` through `/register` |
| `#community` | Referrals, in-app notifications and support | `/referral`, `/notifications` through `/register`; public `/support` |
| `#about` / `#final` | Closing destination, account CTAs and four product principles | `/register`, `/login` |
| Footer | Section links plus legal/responsible information | `#games`, `#rewards`, `#vip`, `#tournaments`, `#community`, `/legal/terms`, `/legal/privacy`, `/legal/disclaimer`, `/legal/refunds` |

Every destination was checked against `apps/web/src/app/router.tsx`. The auth return helper accepts only known internal route prefixes, so arbitrary `location.state.from` values cannot become open redirects.

### 9.2 Assets, motion and copy

- The hero, five game cards, casino interior and VIP lounge reuse the existing optimised WebP artwork (`hero-vegas-night*`, `art-*`, `casino-interior*`, `vip-lounge*`). No new unlicensed image was introduced.
- Original code-driven SVG/CSS layers supply the skyline, air traffic, holograms, casino spine, entrance perspective, arena brackets and community network. Image-generation retries still failed with `Invalid credential`; no emoji or placeholder substitutes were used.
- There is no Three.js scene, video or audio track. Motion is CSS transitions plus a guarded `requestAnimationFrame` parallax; audio cannot autoplay because no audio element exists.
- The page states “Demo credits only”, “No real-money gambling” and “No deposits or withdrawals” in the hero and footer. The games area is labelled “Editorial showcase · not a live ranking”; the arena says its rankings come from real activity and that no event schedule or entrant count is invented. No fabricated player count, live status, prize or analytics claim was added.

### 9.3 Interaction and accessibility work

The floating header has section links, tool shortcuts, sign-in/register controls and a mobile menu. `IntersectionObserver` tracks the active section; `Reveal` layers use CSS transitions; the city/entrance parallax uses `requestAnimationFrame` and is disabled for touch or reduced-motion users. The first keyboard Tab exposes a visible skip link. All visible interactive targets meet the 44 px minimum on touch viewports, headers and footers include safe-area handling, and the reduced-motion stylesheet forces content visible with no transition.

### 9.4 Seven-viewport browser QA

`/tmp/opencode/qa/cinematic-home-qa.mjs` drove system Chromium through the production build at 3840×2160, 2560×1440, 1920×1080, 1440×900, 768×1024, 390×844 and 360×800. Final artifact: `/tmp/opencode/cinematic-qa/results.json`; 15 screenshots in `/tmp/opencode/cinematic-qa/`.

The harness was refined after the first report to remove two measurement flaws:

1. **Renderer warm-up.** A fresh headless Chromium renderer takes roughly 2.6 s to paint its first frame at 3840×2160 on this host. That also happens when the first document is the same-origin `/favicon.svg` with no application content, so it is environment warm-up, not a homepage regression. The harness now loads that tiny document at the target viewport before recording metrics and resets the observers afterwards.
2. **Interaction-only event sampling.** The original observer counted `pointerover`/`mouseover` noise. It now records only Event Timing entries with `interactionId > 0` and `durationThreshold: 0`.

- 10 checks, **0 problems**: all eight section IDs and in-page anchors resolve; no horizontal overflow; no broken or unlabelled images; no sub-44 px visible targets; no fabricated live copy; mobile menu anchor and CTA `from` values correct; reduced-motion and keyboard checks pass.
- Maximum horizontal overflow: **0 px**. Maximum layout shift: **0.0002** in the final run.
- Observer LCP by viewport in the final run: 2,032 / 104 / 84 / 76 / 68 / 52 / 80 ms. Across refined runs, 3840×2160 ranged from 148 ms to 2,652 ms while the other six viewports stayed at or below 284 ms. The host was heavily contended during these runs (load average 38–49 on 18 CPUs, with a SwiftShader Android emulator running), so the 4K figure is **not a stable measurement**. The 2,652 ms value breached the 2.5 s observer target; Lighthouse's simulated LCP did not. No real-device 4K measurement was made.
- Interaction-timing samples remain proxies, not true INP: the filtered maximum was 520 ms in one refined run, 200 ms in the final run and 176 ms in another. These samples include lazy-route navigation triggered by CTA clicks under headless software rendering. No field INP was synthesized.
- Screenshots were captured for desktop sections, mobile sections and the mobile menu. Automated DOM/layout assertions were used; this environment did not provide a human pixel-review step.

### 9.5 Lighthouse 12.8.2

Home was measured three times on desktop and eight times on mobile with the production build served from `http://127.0.0.1:4210/`. Login used the SPA-fallback server on port 4211 because static file serving alone returns 404 for deep links. Artifacts: `/tmp/opencode/cinematic-lh/`.

| Route / mode | Runs | Performance score | Accessibility | FCP | LCP | TBT | CLS |
|---|---:|---:|---:|---:|---:|---:|---:|
| Home, desktop | 3 | 100 / 100 / 100 | 100 | 0.3 s | 0.5 / 0.7 / 0.8 s | 0 / 20 / 60 ms | 0 |
| Home, mobile | 8 | median 98 (range 82–99) | 100 | 1.2–1.5 s | median 2.0 s (range 1.7–2.1 s) | median 95 ms (range 20–700 ms) | 0 |
| Login, desktop | 1 | 96 | 100 | 0.8 s | 1.2 s | 70 ms | 0 |
| Login, mobile | 1 | no score | 100 | 3.5 s | `NO_LCP` | — | 0 |

All eight mobile home runs are included; the two lowest scores (82 and 84) came with 700 ms and 570 ms TBT on a contended host, while the remaining six scored 98–99 with 20–150 ms TBT. The Lighthouse simulated LCP target is met on home in every run. `/login` mobile still has no LCP candidate (`LanternError: NO_LCP`), the same tooling limitation noted in §5 and §7.

### 9.6 Gates and bundle

`pnpm -r lint && pnpm -r typecheck && pnpm -r test` passed across the workspace; web has 27 test files / 221 tests, including nine new landing/auth tests in `apps/web/test/landing-cinematic.test.tsx`. `pnpm -r build` passed. Final web output: entry `286,501 B` raw / `94,591 B` gzip, CSS `92,029 B` / `17,615 B`, React vendor `144,245 B` / `46,547 B`, and lazy crash screen `243,860 B` / `79,825 B`. PixiJS remains out of the initial bundle.

### 9.7 Limitations

1. The 3840×2160 headless observer LCP is unstable on this host (148–2,652 ms across refined runs; 2,032 ms in the final run) and exceeded the 2.5 s target in several runs. It is dominated by first-frame/software-rasterizer warm-up and host contention, not by a measured page regression; Lighthouse's simulated LCP met the target. No real-device 4K measurement was made.
2. True INP remains unmeasured. The filtered interaction-duration proxy varied from 176 to 520 ms across refined runs and includes route-navigation work; it is not a field INP result.
3. Lighthouse used a static server without the `/v1` gateway, so background `/v1/app/version` checks returned 404 during QA. These were excluded from asset-failure assertions, not hidden from the report.
4. No 3D, video or audio was added. The cinematic effect is SVG/CSS and is not equivalent to a GPU-rendered scene.
5. Signed release APK, OTA publish/activation/rollback, physical devices, multiple Android versions and real-GPU WebView frame rate remain blocked or unmeasured as recorded in §8.
6. Screenshots were captured automatically but not manually reviewed pixel by pixel in this environment.
