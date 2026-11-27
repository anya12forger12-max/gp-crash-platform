# NEO-2077 Cinematic Motion Engine — Completion Report

Branch: `feat/neo-2077-motion-engine`, integrated by cherry-pick onto merged
`main` (`8d82a5e`, PR #27 component system). PR #28 is targeted at `main` and
reports MERGEABLE. Scope: presentation layer only. Routes, REST/WebSocket
contracts, game logic, money strings and backend connections are unchanged;
PR #21 remains limited to the five Aviator PDF prompts and is not part of this
branch.

## Architecture

| Layer | Files | Responsibility |
|---|---|---|
| Central vocabulary | `packages/ui/src/motion.ts` → `apps/web/src/motion/tokens.ts` | Shared durations/easings live in `@gp/ui`; the player app derives seconds, bezier tuples, distances, springs, page/reveal/stagger/overlay/dialog/drawer/feedback variants and `staticVariants()`. |
| Preferences | `apps/web/src/motion/preferences.tsx` | OS reduced-motion (wins), local `gp.motion.v1` ambient/cursor switches, fine-pointer and quality gating. |
| Components | `apps/web/src/motion/components.tsx`, `hooks.ts` | `MotionPage`, reveal/stagger, magnetic/tilt/holo, feedback, passive scroll helpers. |
| Spatial effects | `apps/web/src/motion/parallax.tsx`, `use-magnetic.ts`, `use-tilt.ts` | One passive listener set per scene; motion values, not React state, per pointer/scroll frame. |
| Cursor | `apps/web/src/motion/cursor.tsx` | Off-by-default halo cursor; native pointer kept for text fields, touch and reduced motion. |
| Shared CSS | `packages/ui/src/motion.css` | `.motion-enter`, `.motion-sheet`, `.motion-drawer`, reduced-motion overrides; imported by web and admin. |

Framer Motion 11 is the only JS animation runtime. No GSAP, Motion One,
react-spring or new animation package was added. `apps/admin` consumes the CSS
layer directly and gains no Framer dependency.

## Components and pages enhanced

- **Shell and navigation** (`app-shell.tsx`, `router.tsx`, `providers.tsx`):
  `TransitionEngine`/`RouteStage` keep route identity and focus; a keyed
  `MotionPage` animates content only, with no exit delay on navigation. `POP`
  scroll restoration, drawer transitions, parallax atmosphere, cursor labels on
  primary controls and a labelled loading state are layered on top.
- **Homepage / landing** (`landing-screen.tsx`): scroll-progress rail, active
  section nav, back-to-top from real scroll state, layered hero parallax,
  reveal/stagger choreography, magnetic CTAs, bounded 3D tilt, selective holo
  panels, decorative loops paused under reduced motion.
- **Lobby / dashboard** (`home-screen.tsx`): staggered sections, featured crash
  tilt, game-grid reveals, hover transforms paired with static/focus states.
- **Game screens** (`crash`, `roulette`, `blackjack`, `poker`, `slot`): result
  feedback keyed to real server state. `MotionFeedback` has no exit animation,
  so server-cleared results unmount immediately. The Pixi reduced-motion path
  and all test IDs (`settled`, `result`, `place-bet`, `deal`, `drawn-number`,
  `pot`, `settling`) are preserved.
- **Wallet, VIP, referral, leaderboard, social/chat, notifications**: shared
  page entrance, VIP claim feedback, state-driven “N new” pill, `.motion-sheet`
  panel. Money remains 8-decimal strings via `decimal.js`; no fake counters.
- **Auth, profile, support, settings**: shared CSS entrance, new Motion settings
  with ambient and halo-cursor switches, optional `Switch` `disabled` support.
- **Admin dashboard** (`main.tsx`, `pages/pages.tsx`): route-keyed `.motion-enter`,
  active-nav glow and `.motion-drawer`; no new runtime dependency.

## Accessibility

- OS `prefers-reduced-motion` and the ambient switch replace transforms/loops
  with `staticVariants()`: every state is `opacity: 1`, zero duration. Nothing
  stays hidden waiting for an observer or timer.
- Keyboard focus rings, ARIA roles, dialog focus traps and existing live regions
  are unchanged. New decorative nodes are `aria-hidden`.
- Hover never gates function; every hover motion has a static/focus equivalent.
- No flashing/seizure effect: bounded short opacity/transform changes, low-contrast
  ambient glows only.
- Native cursor is restored on coarse pointers, text inputs/contenteditable,
  low-hint hardware and reduced motion; the halo cannot be required to act.

## Performance

Measured with real Vite builds of the merged component-system baseline
(`8d82a5e`) and this branch in separate worktrees sharing the installed
workspace dependencies:

| Asset | `main` baseline | Motion engine | Delta |
|---|---:|---:|---:|
| Web main JS (raw) | 958.91 kB | 986.51 kB | +27.60 kB (+2.88%) |
| Web main JS (gzip) | 321.72 kB | 329.85 kB | +8.13 kB (+2.53%) |
| Web CSS (raw) | 115.06 kB | 119.57 kB | +4.51 kB (+3.92%) |
| Web CSS (gzip) | 21.75 kB | 22.63 kB | +0.88 kB (+4.05%) |
| Admin main JS (raw) | 270.94 kB | 271.02 kB | +0.08 kB (+0.03%) |
| Admin main JS (gzip) | 86.09 kB | 86.11 kB | +0.02 kB (+0.02%) |
| Admin CSS (raw) | 70.30 kB | 73.98 kB | +3.68 kB (+5.23%) |
| Admin CSS (gzip) | 13.63 kB | 14.44 kB | +0.81 kB (+5.94%) |

The >500 kB web main-chunk warning is pre-existing (Pixi/Framer/React) and
remains. Repeated full `pnpm -r build` runs produced web main JS between
986.51 and 987.49 kB raw / 329.85 and 330.14 kB gzip; CSS and admin sizes were
stable. Vite's chunk output varies slightly by invocation, so the table is a
representative measured comparison rather than a claim of byte-identical
builds. All figures are measured build outputs, not estimates.

Pointer/scroll work uses motion values and one passive listener set per scene,
removed on unmount. Spatial effects are disabled on touch, reduced-motion and
low-hint devices. Holographic/glow passes are selective. CSS effects are
transform/opacity based. Device-level FPS/CPU/memory profiling is **not**
possible in this hermetic environment; runtime smoothness is unmeasured and no
FPS claim is made.

## Testing

- New `apps/web/test/motion-engine.test.tsx` (7 tests): static reduced-motion
  substitution, preference persistence, cursor opt-in/gating/cleanup, passive
  parallax listener lifecycle on fine-pointer and touch/reduced devices, and
  immediate unmount of state-driven feedback.
- Existing route, betting, money, socket, OTA and UI suites were not weakened.
  The integrated web suite passes 31 files / 285 tests. The newer merged splash
  test is kept intact: it reads the OTA version from
  `apps/web/package.json` while separately asserting the `1.4.2` APK version
  from the native bridge mock, so the `0.1.2 → 0.2.0` web bump stays covered.
- Exact full gates passed:
  `pnpm -r lint && pnpm -r typecheck && pnpm -r test && pnpm -r build`.
- `bash scripts/predeploy/predeploy.sh` — **PASS** (secret scan, `.apk` MIME
  mapping, frontend gates).
- Docker image rebuild approval from the earlier phase was already consumed
  (24 `gp/*:local` images verified); no backend image changed here, so no
  rebuild was performed.
