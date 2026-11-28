# NEO-2077 cinematic environment — implementation and final report

Date: 2026-11-27  
Branch: `feat/cyberpunk-vegas-landing`  
Final code commits: `af66f73` (unified environment system), `85a2ee6` (lazy-import allowlist fix), `3876e4c` (cinematic public homepage)  
Scope: extend the existing React player app into one cinematic environment. No separate demo app, no dependency upgrades, no new live-data claims, no unlicensed artwork.

## 1. Sixteen-step implementation sequence

1. **Audited the baseline.** Reviewed the existing SPA, route map, artwork, tokens and three earlier NEO-2077 audits before touching code. No audited file was changed during an audit.
2. **Froze the contracts.** Kept the REST envelope, money rules, auth gate, lazy routes, local-only personalization and admin analytics contracts unchanged.
3. **Defined the scene vocabulary.** Added the pure `SCENES` map in `apps/web/src/lib/environment/environments.ts`: 13 identities with semantic accent tokens, artwork key, fog/grid/art opacity, particle style, parallax distance and animation speed.
4. **Added longest-prefix route matching.** `sceneForPath()` and `sceneForGame()` choose the room identity without React or DOM dependencies, so game cards and room backdrops share one palette.
5. **Built the quality/preference hook.** `useEnvironment()` reads saved personalization fields, OS reduced-motion, conservative low-power hints and document visibility; it publishes one `data-env-*` / CSS-variable contract on `<html>` and cleans it up on exit.
6. **Built one backdrop owner.** `EnvironmentLayer` is the only full-screen decorative layer: deterministic art, wash, grid, haze, lights, streaks, reticle, particles and vignette. It is `aria-hidden`, non-focusable and never intercepts input.
7. **Wired the authenticated shell.** `AppShell` mounts the layer once and pauses it when the drawer, notifications panel or command palette is open. Hidden tabs stop parallax and reset offsets.
8. **Established the home skyline and command center.** Anonymous `/` keeps the pre-painted hero as its LCP image and publishes the skyline identity without a duplicate full-screen layer; `/command` uses the cyan/blue data-room treatment.
9. **Built the lobby district.** `/discover`, `/favorites` and `/personalization` share the gold/cyan district identity; saved visual choices drive the same tokens used everywhere else.
10. **Built the game rooms.** Poker lounge, blackjack card room, roulette arena and slots arcade each use distinct artwork, accent pair and particle style; `/games/<code>` aliases keep the same identity.
11. **Built VIP, tournament and social spaces.** `/vip`, `/rewards` and `/promotions` use the penthouse; leaderboard/tournaments the arena; social/referral/notifications the cyan/violet district.
12. **Completed service and quiet scenes.** Wallet/history/payments/profile/settings/fairness/support use the restrained service identity; legal and auth screens use the quiet identity with no parallax and almost no particles.
13. **Upgraded game cards.** `GameTile` uses the room accent, existing high-resolution art, restrained pointer depth, touch press feedback, persisted favorite state with `aria-pressed`, `aria-busy`, disabled and opening states, and cancels its animation frame on unmount.
14. **Unified interaction feedback.** Added `useAsyncAction` in `packages/ui/src/interaction.ts` with idle/loading/success/error states, an in-flight guard, `aria-busy`, `data-status` and a reset timer; wired it to the personalization reset action. All landing CTAs lead to real registered routes.
15. **Built the cinematic public landing.** `cinematic-city.tsx` adds original deterministic SVG skyline/portal art; `landing-screen.tsx` adds seven real anchors, five honest editorial showcase cards, restrained scroll/pointer parallax, reduced-motion fallbacks and `useEnvironment("/")`. Auth CTAs pass an allowlisted `from` destination through `RETURN_PREFIXES`/`returnPath`.
16. **Closed, measured and documented.** Added the lazy-import regression test, ran full gates and build, ran 110 visual/functional measurements across eight viewports, measured Lighthouse and CDP metrics, verified low-power/reduced-motion/hidden/overlay behavior, and recorded the results here.

## 2. Routes and identities

| Scene | Routes | Art / accent |
|---|---|---|
| `skyline` | `/` (public; static hero is the artwork) | hero / cyan + pink |
| `command` | `/command` | casino / cyan + blue |
| `district` | `/discover`, `/favorites`, `/personalization` | casino / gold + cyan |
| `lounge` | `/poker`, `/games/poker` | poker / gold + purple |
| `cardroom` | `/blackjack`, `/games/blackjack` | blackjack / cyan + gold |
| `arena` | `/roulette`, `/games/roulette`, `/leaderboard`, `/tournaments` | roulette or VIP / purple + pink or gold + cyan |
| `arcade` | `/slot`, `/games/slot` | slot / pink + cyan |
| `launch` | `/crash` | crash / pink + purple |
| `penthouse` | `/vip`, `/rewards`, `/promotions` | VIP / gold + purple |
| `social` | `/social`, `/referral`, `/notifications` | casino / cyan + purple |
| `service` | `/wallet`, `/history`, `/payments`, `/profile`, `/settings`, `/fairness`, `/responsible-gaming`, `/support` | casino / blue + cyan |
| `quiet` | `/legal/*`, `/login`, `/register`, `/forgot` | hero / cyan + blue, zero parallax |

The route-to-scene map is longest-prefix, query/hash insensitive and tested. `/games/<code>` only resolves for registered aliases; unavailable games are disabled rather than routed to a fake screen.

## 3. Visual system and components

- **Tokens:** new environment, glass, cinematic and interaction tokens live in `apps/web/src/styles.css` alongside the existing `packages/ui` token source and Tailwind preset. Scene colors are token *names*, never literal colors, so light/aviator themes keep working.
- **Typography:** display/body scale, tabular numerals and existing safe-area rules are preserved; section labels and CTAs use the same hierarchy on every route.
- **Environment layer:** `EnvironmentLayer` renders the room art plus light/wash/fog/grid/particles; it uses no render loop unless quality is `high`, the tab is visible and no overlay is open, and cancels its rAF on cleanup.
- **Spatial glass:** `.glass`, `.glass-float`, `.glass-depth` and card scrims give panels depth without covering controls or reducing text contrast.
- **Cards:** `GameTile` and the public `.showcase-card` use existing art, real labels and real actions; no hover-only action exists — every CTA is a focusable control with a keyboard path.
- **Public landing:** `CinematicCity` is code-authored SVG (layers, windows, holograms, wet street reflection and air traffic). Copy explicitly says “Demo credits only”, “Editorial showcase · not a live ranking” and “No fabricated player counts or live status badges”.
- **3D:** no new 3D layer was introduced. The existing Pixi crash canvas remains lazy and token-themed; its WebGL chunk stays out of the common path.
- **Admin:** alignment was limited to shared token colors, interaction states and `theme-color`; admin analytics still requires live aggregated backend data.

## 4. Assets

- Existing locally owned WebP artwork is reused: hero, casino, VIP, crash, roulette, blackjack, poker and slot, with responsive hero sources and intrinsic boxes that prevent layout shift.
- The new skyline and casino portal are deterministic SVG generated in code from palette tokens; no external image, stock photo, emoji or placeholder was added.
- Two previously reported image-generation failures (`tournament-arena.webp`, `baccarat-salon.webp`) remain unused by any source, route or stylesheet.
- No dependency versions were changed. Lighthouse was installed temporarily under `/tmp/opencode/neo-lighthouse`, not added to the workspace.

## 5. Measured results

### 5.1 Lighthouse 12.8.2, production build, simulated throttling

Two sessions were run on equivalent source builds. Artifacts are overwritten in `/tmp/opencode/neo-lh/`.

**Session A (13:14, relatively quiet host)** — medians of three runs:

| Audit | Score | LCP median | FCP median | TBT median | CLS |
|---|---:|---:|---:|---:|---:|
| Home desktop | **100 / 100 / 100** | 498 ms | 338 ms | 1.5 ms | 0–0.000024 |
| Home mobile | **98 / 99 / 93** (median **98**) | 1956 ms | 1506 ms | 101.5 ms | 0 |
| Login desktop | 97 | 1174 ms | 754 ms | — | 0 |
| Login mobile | no score (`NO_LCP`) | — | 3608 ms | — | 0 |

**Session B (13:30, after the final rebuild)** — the host was under unrelated load (load average ~56; Android emulator at ~700% CPU, plus other repositories' builds). These runs are recorded for transparency and are **not** a clean performance signal:

| Audit | Score | LCP median | FCP median | TBT median | CLS |
|---|---:|---:|---:|---:|---:|
| Home desktop | 99 / 100 / 96 | 489 ms | 329 ms | 26 ms (worst 157) | 0–0.000024 |
| Home mobile | 91 / 85 / 71 | 1958 ms | 1508 ms | 564 ms (worst 1,947) | 0 |
| Login desktop | 97 | 1183 ms | 747 ms | 0 ms | 0 |
| Login mobile | no score (`NO_LCP`) | — | 3613 ms | — | 0 |

Accessibility scored **100** on every audited run in both sessions. LCP and CLS were stable; the variance is concentrated in TBT under contention. Lighthouse uses simulated throttling, and neither session is a real-device measurement. The source was identical across sessions; only the obfuscated chunk hashes/sizes differed.

### 5.2 Browser/CDP harness, final build

Five runs per profile in `/tmp/opencode/neo-qa/perf-results.json`. LCP is from a `PerformanceObserver`; TBT-proxy is long-task time over 50 ms after FCP.

| Profile | LCP median | FCP median | CLS median | Blocking-time median |
|---|---:|---:|---:|---:|
| Public home, desktop | 216 ms | 104 ms | 0 | 177 ms |
| Public home, mobile (4× CPU, 150 ms RTT) | 720 ms | 408 ms | 0 | 9 ms |
| Authenticated lobby, desktop | 1540 ms | 804 ms | 0.0001 | 75 ms |
| Authenticated lobby, mobile (4× CPU, 150 ms RTT) | 5840 ms | 4640 ms | 0 | 109 ms |

The observer can fire before image paint, so Lighthouse is authoritative for the target claims. No same-harness baseline exists for the authenticated lobby; its throttled mobile figure is recorded as an observation, not claimed as a regression or an improvement.

### 5.3 Visual and functional QA

`/tmp/opencode/neo-qa/visual-qa.mjs` recorded **110 measurements with 0 problems** on the final rebuild (`visual-qa-final3.log`, `visual-qa-results.txt`, screenshots in `shots/`):

- 13 routes × 8 viewports: 3840×2160, 2560×1440, 1920×1080, 1440×900, 1024×768, 768×1024, 390×844, 360×800.
- Zero document-level horizontal overflow, zero page errors, zero failed resources, zero broken hero/showcase art, and the expected `scene`/`art`/`quality` attributes on every route.
- Favorite toggled `false → true`; saved gold accent made `--env-user-accent` equal `--gold`.
- Reduced motion: `quality=off`, 0 particles, animated light hidden.
- Low power (2 cores / 2 GB hint): `quality=low`, 6 particles.
- Hidden tab: `envVisible=false`, parallax offsets reset to `0px`.
- Drawer open/close: `envPaused=true` then `false`.

### 5.4 Gates and build

- `pnpm -r lint` passed: 0 errors; three pre-existing warnings in `services/payment`. Log: `/tmp/opencode/neo-final-lint.log`.
- `pnpm -r typecheck` passed. Log: `/tmp/opencode/neo-final-typecheck.log`.
- `pnpm -r --workspace-concurrency=1 test` passed: **95 files / 1266 tests passed, 4 skipped**. Web: **28 files / 223 tests**. Logs: `/tmp/opencode/neo-final-tests-serial.log`, `/tmp/opencode/neo-web-tests.log`.
- `pnpm -r --workspace-concurrency=2 build` passed with no `>500 kB` warning. Log: `/tmp/opencode/neo-final-build.log`.
- Final rebuild: web entry **285.91 kB raw / 94.57 kB gzip**; CSS **92.03 kB / 17.77 kB gzip**; lazy crash chunk **243.66 kB / 80.07 kB gzip**; WebGL renderer chunk **60.77 kB / 16.80 kB gzip**. An equivalent earlier build produced 287.13 kB / 95.01 kB for the entry and 243.72 kB / 80.38 kB for the crash chunk; both stay well below the 500 kB warning threshold.
- A real production defect was found and fixed: the production obfuscator left the `../features/personalization/personalization-center.js` specifier unrewritten, causing a 404 and error screen. `85a2ee6` added it to `LAZY_MODULE_SPECIFIERS`; `apps/web/test/lazy-imports.test.ts` now pins the allowlist to all dynamic imports and rejects stale entries.

## 6. Remaining issues and limits

1. **Mobile `/login` has no Lighthouse LCP candidate** (`NO_LCP`). This is a measurement limitation of a compact form page; the route renders and Lighthouse accessibility is 100. Desktop login did produce a score of 97 on the final build.
2. **Mobile Lighthouse TBT is variable** (70–296.6 ms in Session A; 332–1,947 ms in the contended Session B). The quiet-host median is 101.5 ms, but a worst run above 200 ms means the INP proxy budget is not consistently demonstrated. No true INP was synthesized; the harness recorded no user-event breach.
3. **Throttled authenticated lobby LCP is 5.84 s** in the custom 4× CPU/150 ms harness. This route is outside the Lighthouse target claim and lacks a same-harness baseline; it should be investigated before extending the LCP budget to authenticated routes.
4. **No real-device or Android WebView measurement** was made. Lighthouse simulated throttling and desktop Chromium CDP are the only performance evidence.
5. **No standalone WCAG contrast audit** was made. Lighthouse accessibility is 100 and all viewports were visually inspected via DOM/screenshots, but that is not a substitute for a manual contrast review.
6. **Personalization enums remain intentionally mismatched** with `api/client.ts` (`low|medium|high` vs `subtle|standard|immersive`, `reduced|standard|full` vs `system|reduced|full`). `gp:personalization` stays local-only and is labelled “Local only — not synced”; no backend sync was attempted.
7. **Static-hero critical path is deliberately narrow.** The deferred module entry applies only to anonymous direct `/` loads; authenticated sessions and deep links boot immediately.
8. **`/games/<code>` is alias-only**, not a dynamic catch-all. Only registered games can be opened.
9. **The final report was pushed before the merge.** The feature branch later received `ec6fa60` (perf documentation) and `ef81047` (Android release-signing gate) from an external process; both are included in the merged tree below.

## 7. Merge integration

The cinematic branch was merged into `origin/main` in a temporary worktree so the checkout stayed untouched. `origin/main` already contained the earlier NEON-2077 motion-engine and component-system work, so 43 files conflicted. Resolution kept:

- `origin/main` fixes for shared surfaces, services, tokens and motion primitives.
- The cinematic public landing, static-hero pre-paint, environment map/`EnvironmentLayer`, `AppShell` backdrop ownership, game-card states, saved-local personalization and the auth return allowlist from the feature branch.
- Main's accessibility and compliance additions (form submission semantics, age declaration, `RequireAuth`/`GuestOnly`, richer VIP data) together with the feature branch's stricter `authReturnPath` allowlist.
- The lazy crash route and its allowlist entry, avoiding a 696.74 kB entry chunk; the merged build has no `>500 kB` warning.

Post-merge gates all passed: `pnpm -r lint` (0 errors, the same three pre-existing `services/payment` warnings), `pnpm -r typecheck`, `pnpm -r test` (web 42 files / 343 tests; whole workspace passing) and `pnpm -r build`. Web output: entry **389.18 kB raw / 129.14 kB gzip**, CSS **145.64 kB / 27.06 kB gzip**, lazy crash chunk **268.73 kB / 88.30 kB gzip**, WebGL renderer **60.83 kB / 16.84 kB gzip**.

Lighthouse 12.8.2 was rerun on the merged production preview (`/tmp/opencode/neo-lh-merge/`). Desktop: performance **100**, accessibility 100, LCP **0.4 s**, TBT **20 ms**, CLS **0**. Mobile, three runs: performance **95 / 91 / 94** (median **94**), LCP **1.7–1.8 s**, TBT **260–360 ms**, CLS **0**, accessibility 100. SEO scored 91 because no `robots.txt` exists and the SPA fallback is not a valid crawler file; that is outside the original performance/accessibility target. No post-merge rerun of the pre-merge visual-QA script was available, so section 5.3 remains the recorded visual evidence for the feature branch rather than a claim about the merged tree.

## 8. Evidence index

- Code: `apps/web/src/lib/environment/`, `apps/web/src/components/environment-layer.tsx`, `apps/web/src/components/visual-system.tsx`, `apps/web/src/components/app-shell.tsx`, `apps/web/src/features/landing/`, `apps/web/src/features/auth/auth-screens.tsx`, `packages/ui/src/interaction.ts`, `apps/web/vite.config.ts`.
- Tests: `apps/web/test/landing-cinematic.test.tsx`, `apps/web/test/lazy-imports.test.ts`, `apps/web/test/environment.test.tsx`, `apps/web/test/game-tile.test.tsx`, `apps/web/test/interaction-hook.test.tsx`.
- Local evidence (not committed): `/tmp/opencode/neo-lh/`, `/tmp/opencode/neo-qa/`, `/tmp/opencode/neo-final-lint.log`, `/tmp/opencode/neo-final-typecheck.log`, `/tmp/opencode/neo-final-tests-serial.log`, `/tmp/opencode/neo-final-build.log`.
