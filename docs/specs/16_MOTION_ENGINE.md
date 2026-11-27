# 16 — NEO-2077 Cinematic Motion Engine

This spec maps the NEO-2077 motion brief onto the existing player and admin
apps. It is a **presentation layer only**: routes, REST/WebSocket contracts,
money handling and server-authoritative gameplay are unchanged. The platform
remains fictional/play-money; no real-money deposit, withdrawal or payment
processing is introduced.

## Source of truth

| Concern | Owner |
|---|---|
| Timing, easing, distance, variants, reduced-motion substitution | `packages/ui/src/motion.ts` (shared durations/easings), derived by `apps/web/src/motion/tokens.ts` |
| User/OS preference resolution and persistence | `apps/web/src/motion/preferences.tsx` |
| Page, reveal, stagger, feedback, magnetic, tilt and holo components | `apps/web/src/motion/components.tsx` |
| Layered parallax scene | `apps/web/src/motion/parallax.tsx` |
| Optional halo cursor | `apps/web/src/motion/cursor.tsx` |
| Passive scroll helpers | `apps/web/src/motion/hooks.ts` |
| CSS half shared by both apps | `packages/ui/src/motion.css` |

`framer-motion` is the only JS animation dependency. `packages/ui` has no
runtime animation dependency; `apps/admin` consumes the shared CSS layer. No
GSAP, Motion One, react-spring or other animation library was added.

## Central vocabulary

`packages/ui/src/motion.ts` defines the shared vocabulary: `DURATION.press = 150ms`,
`DURATION.sheet = 250ms`, `DURATION.page = 200ms`, `DURATION.reveal = 450ms` and
the named easings. The player app derives its Framer Motion seconds and bezier
tuples from those values in `apps/web/src/motion/tokens.ts`, which adds distance
steps and springs for cursor/magnetic/tilt response. These mirror `--dur-press`,
`--dur-sheet`, `--dur-slow` and `--ease` in `packages/ui/src/tokens.css`;
`motion.css` adds the page/sheet/reveal CSS tokens.

Every variant set has explicit `hidden`, `visible`, and where appropriate
`exit` states. `staticVariants()` replaces any variant set with an immediately
visible, zero-duration equivalent — no state can leave content hidden behind an
observer or timer when motion is paused.

## Preference resolution

`MotionProvider` sits inside `AppProviders`, outside the router, so preference
state and the socket survive navigation. It resolves:

- `systemReduced` from Framer Motion's `useReducedMotion()` (the OS setting
  always wins);
- `ambient` from `gp.motion.v1` in local storage, on by default;
- `cursor` from the same key, **off by default**;
- `finePointer` from `(pointer: fine)` plus `maxTouchPoints === 0`;
- `quality: "full" | "lite"` from coarse hardware hints.

`reduced = systemReduced || !ambient`. `useSpatialMotion()` additionally
requires a fine pointer and `quality === "full"`; it gates parallax, tilt,
magnetic attraction and the halo cursor. Storage failures are non-fatal.

Settings → Motion exposes both switches. The cursor switch is disabled on touch
and reduced-motion devices; the copy explains why. Toggling these switches never
changes gameplay, balances, routes or backend calls.

## Surfaces

| Surface | Integration |
|---|---|
| App shell / navigation | Persistent shell; `TransitionEngine`/`RouteStage` own route identity and focus, while a keyed `MotionPage` animates only the content inside the shell. Public routes use the same `MotionPage` wrapper. Scroll position is restored for `POP`; `AnimatePresence` is limited to the drawer (no exit delay on navigation); active nav gets the shared glow; two parallax atmosphere layers; cursor labels on primary controls. |
| Router | Public auth/legal routes and the authenticated catch-all receive the same page entry choreography. `RouteSkeleton` is the labelled `role="status"` loading state with the shared `.motion-enter` class; the component-system `RouteSkeleton` is preserved. |
| Landing / homepage | `MotionPage`, scroll-progress rail, `IntersectionObserver`-driven active nav, back-to-top from real scroll state, layered hero parallax, central reveal/stagger variants, magnetic CTAs, bounded 3D tilt on game/VIP cards, selective `HoloPanel` treatment on the hero and promotions. Decorative vehicle loops pause under reduced motion. |
| Lobby / dashboard | Staggered sections using `motion-enter`; featured crash card uses bounded tilt; game grid uses `StaggerGroup`/`StaggerItem`; hover transitions are transform/shadow-only. |
| Game screens | Crash, roulette, blackjack, poker and slot result banners use `MotionFeedback` keyed to real server state. No exit animation is used: when the server clears a result the node unmounts immediately (the betting/poker suites assert this). The Pixi canvas keeps its existing reduced-motion path. |
| Wallet / VIP / referral / leaderboard | Shared page entrance, VIP claim feedback, and existing skeleton/shimmer states. Money text is never animated as a fake counter. |
| Social / chat | The "N new" pill is state-driven `MotionFeedback`; the message list keeps its autoscroll and server-owned content. |
| Auth / profile / support / notifications | Shared CSS entrance on form frames and page roots; notifications panel uses `.motion-sheet`; the full-page notification view reuses the same list. |
| Admin dashboard | Imports `motion.css` directly; route-keyed `.motion-enter`, `.motion-nav-active` and `.motion-drawer` classes. No Framer Motion dependency is added to admin. |

## Cursor contract

The halo cursor is `pointer-events: none` and renders after the player opts in.
It tracks passive pointer events through motion values, so pointer movement
does not re-render React. Labels come from existing `data-cursor` attributes;
`data-magnetic` marks a small set of controls for a capped visual pull toward
their centre. Native cursor is restored for `input`, `textarea`, `select`,
`[contenteditable="true"]`, coarse pointers and reduced motion. No control is
reachable only through the halo.

## Accessibility

- OS `prefers-reduced-motion` and the ambient switch replace transforms/loops
  with static, visible states; essential state changes and live regions remain.
- Keyboard focus rings, ARIA roles, dialog focus traps and 44px-ish tap targets
  are unchanged. Every new decorative node is `aria-hidden`.
- No flashing or seizure-inducing effect: opacity/transform changes are bounded
  and short; ambient loops are low-contrast background glows only.
- Hover never gates functionality: every hover-only motion is paired with an
  equivalent keyboard/focus or static state.
- Game results announce through the existing polite/alert regions; multiplier
  text is not re-announced per frame.

## Performance

- Pointer and scroll values are Framer Motion values; scenes install one passive
  listener set per scene, not per layer, and remove it on unmount.
- Spatial effects are disabled on touch, reduced-motion and low-hint hardware.
- Holographic and glow passes are selective, not applied to every card.
- CSS effects are transform/opacity based and use the shared stylesheet; no
  layout-affecting keyframes are used for interaction feedback.
- Device FPS/CPU/memory profiling is not available in this hermetic environment.
  Bundle-size and gate measurements are reported separately from unmeasured
  runtime smoothness; no unverified FPS claim is made.

## Tests

`test/motion-engine.test.tsx` covers static reduced-motion substitution,
preference persistence, cursor opt-in/gating/cleanup, passive parallax listener
lifecycle on fine-pointer and touch/reduced devices, and immediate unmount of
state-driven feedback. All pre-existing route, betting, money, socket and UI
regression suites remain unchanged in intent and are re-run by the full gates.

Measured bundle deltas, gate results and the surface-by-surface completion
report are in `docs/NEO_2077_MOTION_REPORT.md`. Per the version-control prompt,
this layer was integrated on the merged component-system tree (`main` at
`8d82a5e`), so the observed web SPA OTA chain is `0.1.2 → 0.2.0`; native APK
version and backend service versions are unchanged because no native code or
API contract changed.
