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
9. **The final report was pushed before the merge.** The feature branch later received `ec6fa60` (perf documentation), `ef81047` (Android release-signing gate) and `132487e7` (credential-gated OTA publisher) from an external process; all are included in the merged tree below. The final integration merge in the worktree was `fd672de8`; PR #31 was merged into `main` as `c296d10e` and a later deploy fix (`ff575a55`) followed.

## 7. Merge integration

The cinematic branch was merged in a temporary worktree so the checkout stayed untouched. `origin/main` had already received the NEON-2077 motion-engine work (`7f5d320`), so the first merge required 43 conflict resolutions; while it was being validated, `origin/main` advanced to `197dc0dc` with further hardening (auth redirect rejection, tunnel/DNS-rebinding guard, responsible-gaming session revocation, deploy/secret fixes). A second merge added those changes and required 7 more resolutions. The remote feature branch then kept receiving commits from another process (`ef81047` Android signing gate, `132487e7` credential-gated OTA publisher, `dad22db6` CDN-key alignment, `22c04845` tag-gated release workflows, `cafe7c2b` root release tests, `41793af7` event-bus CI timeout fix), and `origin/main` advanced with `2cc22b65` (Vite Host allowlist), `1332b099`, `ce93e180`, `d1235f65` and `5d1dc98b`. `origin/main` then merged PR #21 (`48c336e5`, 106 files: Aviator protocol hardening, prompt-1…5 surfaces, crash canvas/component split and CI changes), followed by `fc94748f` (signed-body bounds), `102af914` (docs) and `a543dce6` (admin sockets, CI gates, withdrawal authority, landing toast regression). Every one was merged into the worktree rather than rewritten, so the branch advances without a force push. Final chain: `fd672de8` (merge of `6f895c81`, which carries the audit-findings and blackjack-settlement work) after `0752041f` (merge of `a543dce6`), `f315d0eb` (merge of `48c336e5`), `f38adb91` (merge of `5d1dc98b`), `f5a60a35` (merge of `41793af7`), `15d4ecca` (readiness fix), `3fc85df2` (merge of `2cc22b65`), `0e3977e7` (merge of `cafe7c2b`) and `d620ef9e` (merge of `132487e7`).

Resolution kept:

- Main's shared surfaces, services, tokens, motion primitives, deployment/security fixes and consolidated `/docs` OpenAPI assembly.
- The cinematic public landing, static-hero pre-paint, environment map/`EnvironmentLayer`, `AppShell` backdrop ownership, game-card states, saved-local personalization and lazy crash route from the feature branch.
- Main's form/route-guard semantics, accordion-safe icon badges and accessible tap/focus classes, combined with the feature branch's strict internal-destination allowlist. `authReturnPath` now rejects protocol-relative, backslash, control-character, external and auth-loop destinations **and** only accepts normalized same-origin paths on known routes.
- Main's exact-host demo-tunnel guard and forwarded-header stripping in `vite.config.ts`, combined with the feature branch's deferred CSS/entry plugins and manual chunks. The build has no `>500 kB` warning.
- The feature branch's notification filters and honest empty states, with main's minimum tap target and visible focus ring on each notification button. Main's same-origin deep-link handling and the feature branch's registered-route allowlist were combined: a server-supplied link is resolved against our origin, off-site targets are refused, and only a registered pathname (with client-local query/hash) is navigated. The security test store now includes the preferences reducer that the merged filter reads.
- Main's PR #21 Aviator work: exact-host realtime protocol, wallet closure migration, crash components and theme-aware Pixi canvas were taken from `origin/main` wholesale to avoid a fragile 11-hunk partial merge. Main's `UpdateGate` wraps every route including the static-hero home; the public hero itself remains outside the motion wrapper to protect pre-paint LCP. The five conflict resolutions in this merge (router, notification list, auth imports, canvas, decisions log) kept both sides' decisions.
- The latest main merge kept main's stable toast-dismiss callback and ported its timer regression into `landing-cinematic.test.tsx`. Main's old `landing-screen.test.tsx` stayed deleted: its Aviator-branding assertion contradicts the approved NEO-2077 identity, while its surviving assertions are already covered by the cinematic suite. The main-side deploy-readiness additions (CI push filter, Android version code, imported-extensions/dockerfile checks, Symfony `Process` array guard) were combined with this branch's credential-gated OTA contract.
- The final main merge combined main's route-change overlay dismissal with the shell's scroll restoration, and kept both the forked game-service gateway routes and this branch's personalization routes/env keys (including compose wiring). The blackjack concurrent-stand settlement fix and all audit-finding tests came from main unchanged.
- The newer credential-gated OTA publisher from `132487e7` with `dad22db6`'s S3 prefix/CDN-path alignment. Its superseded `node:test` file was removed and the CI deploy step plus the root `pnpm test` script now run the publisher's Vitest suite, so both the script and its tests describe the same implementation. Main's duplicate-registration safety fix was adapted into the modular `registerBundle` (a matching 409 is accepted only after version/checksum/filename verification; a conflicting one is refused) and pinned by a new Vitest case. The deployment-readiness checker was updated because it still called the publisher's `S3_*` keys obsolete; it now requires the names the script actually reads while the hosted workflow maps its `OTA_S3_*` secrets onto them. Main's TLS requirement was kept as an HTTPS guard on both the S3 endpoint and CDN base in the tag-only OTA workflow, which never activates a bundle itself.

PR #31 was closed unmerged by the repository owner during this integration, was reopened after the reconciled branch was pushed, and was merged into `main` as `c296d10e`. Every GitHub Actions job for both the PR and `main` failed in 1–2 seconds with no steps executed — a repository-wide runner/setup failure, not a code regression. The merge therefore relied on the local gates below at the time. Those runner failures were transient: later runs at `a8ad7c08` completed successfully (CI `46141482903`, Audit services `46141482914`), and every check run at that head is success or correctly skipped.

Once Actions recovered, it exposed three real post-merge defects. Two were fixed on `main` before this follow-up, by `aac8a01b` and PR #57 (`ec52cfe4`): the `secrets` job flagged the public AWS SigV4 example access-key id in `test/ota-publish.test.ts` (renamed to a non-provider-shaped placeholder; the reference signature does not depend on the access-key id), and images using the root lockfile failed because the PR-introduced `patchedDependencies` entry and local `file:` elliptic override need `patches/` and `apps/aviator-crash/security-patches/` inside the build context. #57 copies both paths and guards them in `scripts/dockerfile-check.sh`. I reproduced the frozen filtered install locally before and after the copy: it failed with `ENOENT` on the patch and then succeeded. The third defect is fixed here: Lighthouse SEO was 91 because the web app shipped no `robots.txt`, now present at `apps/web/public/robots.txt`. A local Docker daemon is unavailable here, so the container healthcheck itself was not rerun locally; `scripts/image-smoke-check.sh` remains the CI proof.

Post-merge fix gates on the reconciled tree (logs `/tmp/opencode/fix2-*.log`, reproduction logs `/tmp/opencode/fix-*.log` and `/tmp/opencode/ota-install-sim*.log`): `pnpm -r lint`, `pnpm -r typecheck`, `pnpm -r test` (**131 files / 1,634 tests passed, 4 skipped**; web **48 files / 393 tests**), the root release suite (**2 files / 14 tests**), both deployment-readiness checks, `scripts/dockerfile-check.sh` and `pnpm -r build` all pass with no `>500 kB` warning; the CI secret-pattern scan has no matches. One earlier workspace run hit the same transient Vitest `/tmp/.../ssr` `ENOSPC` under load and passed unchanged on rerun. A final `main` merge (`7c123c4f`, operator OTP delivery gate) was revalidated with `/tmp/opencode/fix3-*.log`; every gate passed again.

Final gates on the shipped tree (logs `/tmp/opencode/ship4-*.log`): `pnpm -r lint` clean with **0 warnings** (main resolved the earlier `services/payment` warnings), `pnpm -r typecheck` clean, workspace tests **131 files / 1,628 tests passed, 4 skipped** (web **48 files / 392 tests**), root release tests **2 files / 13 tests passed** (OTA publisher 9, workflow structure 4), both deployment-readiness checks passing, and `pnpm -r build` clean with no `>500 kB` warning. Web output: entry **400.83 kB raw / 132.55 kB gzip**, CSS **147.33 kB / 27.40 kB gzip**, lazy crash chunk **272.17 kB / 89.48 kB gzip**, WebGL renderer **60.83 kB / 16.84 kB gzip**. An earlier full run hit a transient `ENOSPC` in Vitest's `/tmp` SSR cache while the host was heavily loaded; clean reruns with workspace concurrency 2 passed every gate after every main merge.

Lighthouse 12.8.2 was rerun on the merged-tree production preview in ten integration batches as the host load rose from ~26 to ~70 (one VM used ~760% CPU); an eleventh batch on current `main` is recorded in §8. Accessibility was **100** on every run; CLS was **0**. SEO was **91** in the first eight batches because no valid `robots.txt` shipped; the ninth batch (just after adding it, before merging `main`'s image fixes) and the tenth batch (reconciled tree) both reached **100**. All home runs are reported below, including the slow ones, because TBT is not a stable signal under this host's contention:

| Preview / artifacts | Profile | Performance runs | LCP | TBT | CLS |
|---|---|---|---|---|---|
| First merge (`/tmp/opencode/neo-lh-merge/`) | Home desktop, canonical / reduced-motion / static-hero | 96 / 100 / 80 | 0.9 / 0.4 / 0.5 s | 0 / 20 / 450 ms | 0 |
| First merge | Home mobile, canonical | 95 / 91 / 94 (median 94) | 1.7–1.8 s | 260–360 ms | 0 |
| Second merge, preview 1 (`/tmp/opencode/neo-lh-final/`) | Home desktop | 78 / 100 / 100 | 0.4–0.5 s | 0–490 ms | 0 |
| Second merge, preview 1 | Home mobile | 82 / 81 / 82 / 70 / 89 / 87 (median 82) | 1.2–1.8 s | 440–3,820 ms | 0 |
| Second merge, preview 2 (`/tmp/opencode/neo-lh-final2/`, entry `index-B7TJ3Qrm.js`) | Home desktop | 100 / 76 / 100 (median 100) | 0.5 s | 0–550 ms | 0 |
| Second merge, preview 2 | Home mobile | 75 / 67 / 98 / 98 / 98 / 95 (median 97) | 1.2–2.6 s | 140–3,800 ms | 0 |
| Final release build (`/tmp/opencode/neo-lh-release/`, entry `index-Ckg5IOy-.js`) | Home desktop | 68 / 81 / 72 (median 72) | 0.5 s | 410–1,220 ms | 0 |
| Final release build | Home mobile | 69 / 71 / 72 / 70 / 85 / 79 (median 70.5) | 1.2–1.8 s | 580–5,130 ms | 0 |
| Shipped tree (`/tmp/opencode/neo-lh-ship/`, entry `index-DoK62bRW.js`) | Home desktop | 71 / 87 / 99 (median 87) | 0.5 s | 100–780 ms | 0 |
| Shipped tree | Home mobile | 73 / 73 / 68 / 72 / 70 / 70 (median 71) | 1.2–1.9 s | 1,780–4,570 ms | 0 |
| Shipped tree after PR #21 merge (`/tmp/opencode/neo-lh-ship2/`, entry `index-DyO6Hj87.js`) | Home desktop | 93 / 78 / 98 (median 93) | 0.5–0.8 s | 120–470 ms | 0 |
| Shipped tree after PR #21 merge | Home mobile | 77 / 74 / 73 / 77 / 69 / 71 (median 73.5) | 1.2–2.0 s | 1,060–4,020 ms | 0 |
| Final shipped tree (`/tmp/opencode/neo-lh-ship3/`, entry `index-IKESaVfI.js`) | Home desktop | 100 / 100 / 98 (median 100) | 0.4–0.5 s | 0–130 ms | 0 |
| Final shipped tree | Home mobile | 89 / 92 / 75 / 86 / 91 / 78 (median 87.5) | 1.2–1.8 s | 340–1,330 ms | 0 |
| Final tree after audit fixes (`/tmp/opencode/neo-lh-ship4/`, entry `index-DyxdpTYD.js`) | Home desktop | 85 / 95 / 100 (median 95) | 0.5 s | 20–330 ms | 0 |
| Final tree after audit fixes | Home mobile | 74 / 76 / 78 / 78 / 82 / 83 (median 78) | 1.2–2.0 s | 660–1,560 ms | 0 |
| Post-merge fixes before upstream merge (`/tmp/opencode/neo-lh-fixes/`, entry `index-D7UQEgVl.js`, SEO 100) | Home desktop | 72 | 0.5 s | 730 ms | 0 |
| Post-merge fixes before upstream merge | Home mobile | 65 | 1.8 s | 7,520 ms | 0 |
| Reconciled tree (`/tmp/opencode/neo-lh-fixes2/`, entry `index-iSYhy3xs.js`, SEO 100) | Home desktop | 100 | 0.5 s | 60 ms | 0 |
| Reconciled tree | Home mobile | 77 | 1.5 s | 1,090 ms | 0 |

LCP (0.4–0.8 s desktop, 1.2–2.0 s mobile when the static hero is served) and CLS (0) were stable across every batch. TBT was not: the worst long-task lists are dominated by "Unattributable" main-thread time, while quieter consecutive runs of the same build reach 98–100. Several late batches were contended and are reported as measured rather than replaced with earlier, faster batches; the final mobile batch also had a spread from 75 to 92 on the same build. The ninth batch was the most contended of all (load average ~67): its single mobile run scored 65 with 7,520 ms TBT, so it is recorded here as contention evidence, not as a performance regression from adding a static `robots.txt`. The tenth batch, on the reconciled tree at a lower load average (~44), returned to 100 desktop / 77 mobile with 60 / 1,090 ms TBT. Section 5.3 remains feature-branch visual evidence; no post-merge rerun of that DOM/screenshot harness was available, so the eight-viewport audit is not claimed for the merged tree.

## 8. Final verification on current `main` (2026-11-30)

After PR #60, `main` received the remaining image-copy fix (`8c947eed`), web component/PDF/operator work (`e037cf98`, PR #48), referrals and tournaments test hardening (`634c27e8`, `00b49d90`), and the remediation-plan update (`a8ad7c08`, PR #61). That tree, not the earlier integration snapshots above, is the one currently on `main`:

- **Remote CI:** CI run `46141482903` and Audit services `46141482914` completed successfully at `a8ad7c08`; its check runs are all `success` or correctly `skipped`. The original 1–2 second runner failures were transient.
- **Local gates** (logs `/tmp/opencode/nov30-*.log`): `pnpm -r lint`, `pnpm -r typecheck` and `pnpm -r build` clean; workspace **135 files / 1,678 tests passed, 4 skipped** (web **48 files / 396 tests**); root release suite **2 files / 14 tests**; deploy readiness, stack gate, dockerfile check and secret scan pass. No `>500 kB` build warning.
- **Web output:** entry **402.86 kB raw / 133.39 kB gzip**, CSS **147.33 kB / 27.40 kB gzip**, lazy crash chunk **326.84 kB / 107.50 kB gzip**, WebGL renderer **60.86 kB / 16.85 kB gzip**.
- **Lighthouse 12.8.2, eleventh batch** (`/tmp/opencode/neo-lh-nov30/`, entry `index-DnNmHKCp.js`, load average ~12): desktop perf **100** (LCP 0.4 s, TBT 0 ms); mobile **83 / 99** (median 91; LCP 1.2–2.0 s, TBT 30–660 ms). Accessibility, best practices and SEO were **100** on every run, CLS **0**, and the `robots-txt` audit passed. The quieter host explains the stronger TBT; the slow integration batches in §5.1 are retained rather than discarded.

## 9. Evidence index

- Code: `apps/web/src/lib/environment/`, `apps/web/src/components/environment-layer.tsx`, `apps/web/src/components/visual-system.tsx`, `apps/web/src/components/app-shell.tsx`, `apps/web/src/features/landing/`, `apps/web/src/features/auth/auth-screens.tsx`, `packages/ui/src/interaction.ts`, `apps/web/vite.config.ts`.
- Tests: `apps/web/test/landing-cinematic.test.tsx`, `apps/web/test/lazy-imports.test.ts`, `apps/web/test/environment.test.tsx`, `apps/web/test/game-tile.test.tsx`, `apps/web/test/interaction-hook.test.tsx`.
- Local evidence (not committed): `/tmp/opencode/neo-lh/`, `/tmp/opencode/neo-qa/`, `/tmp/opencode/neo-final-lint.log`, `/tmp/opencode/neo-final-typecheck.log`, `/tmp/opencode/neo-final-tests-serial.log`, `/tmp/opencode/neo-final-build.log`, `/tmp/opencode/ship4-*.log`, `/tmp/opencode/neo-lh-ship4/`, `/tmp/opencode/fix-*.log`, `/tmp/opencode/fix2-*.log`, `/tmp/opencode/ota-install-sim*.log`, `/tmp/opencode/neo-lh-fixes/`, `/tmp/opencode/neo-lh-fixes2/`, `/tmp/opencode/nov30-*.log`, `/tmp/opencode/neo-lh-nov30/`.
