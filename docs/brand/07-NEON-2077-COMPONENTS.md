# 07 — NEON-2077 Component System

The NEON-2077 system is the reusable component layer built on top of the
Phase 53 brand tokens. It centralises every visual decision in
`packages/ui/src/tokens.css`, bridges those tokens into Tailwind through
`packages/ui/tailwind-preset.cjs`, and exposes token-only `ds-*` classes from
`packages/ui/src/brand.css`. Components own behaviour and state; they never
hard-code a colour, radius, shadow, duration or spacing value.

This is an **upgrade in place**: the screens already import from `@gp/ui`, so
the lobby, wallet, every game, VIP, referral, history, profile, settings,
notifications, support, auth and admin inherit the new material without a
parallel component tree. The only screens changed directly were the handful
that carried ad-hoc duplicates (landing buttons, app-shell chrome, notification
panel, admin navigation).

## Token groups

| Group | Examples | Source |
|---|---|---|
| Brand primitives | `--brand-cyan`, `--brand-purple`, `--brand-gold` | `tokens.css` |
| Surfaces & glass | `--surface-sunken`, `--surface-glass-strong`, `--glass-blur`, `--grad-glass` | `tokens.css` |
| Text & accents | `--text-strong`, `--text-disabled`, `--accent-*`, `--text-on-accent` | `tokens.css` |
| Gradients & borders | `--grad-brand`, `--grad-signature`, `--border-glass`, `--grad-hairline` | `tokens.css` |
| Shadows & neon | `--shadow-float`, `--shadow-glow-cyan`, `--inset-highlight-strong` | `tokens.css` |
| Type, spacing, radii | `--font-display`, `--space-5`, `--radius-lg`, `--tracking-label` | `tokens.css` |
| Dimensions | `--control-h-sm/md/lg`, `--tap-min`, `--nav-rail-w`, `--topbar-h` | `tokens.css` |
| Motion & easing | `--dur-instant`, `--dur-cinematic`, `--ease-spring` | `tokens.css` + `motion.ts` |
| Focus & z-index | `--focus-ring`, `--z-dropdown`, `--z-modal`, `--z-toast` | `tokens.css` |

Every `ds-*` rule resolves through these variables. The Tailwind preset maps the
same tokens (`bg-brand`, `shadow-glow-purple`, `duration-press`,
`z-[var(--z-toast)]`, etc.) so utility classes cannot drift from CSS classes.

## Component families

All components are exported from `@gp/ui`.

| Family | Components | Notes |
|---|---|---|
| Actions | `Button`, `IconButton`, `CommandLauncher`, `buttonClasses` | `Button` supports 12 variants, 3 sizes, loading, feedback, icon slots; `buttonClasses` styles real links without a fake button |
| Surfaces | `Card`, `CardHeader`, `CardBody`, `CardFooter`, `CardMedia`, `SectionTitle` | 13 card variants; interactive cards use the shared tilt/sweep hooks |
| Forms | `Input`, `Textarea`, `PasswordInput`, `SearchInput`, `EmailInput`, `NumberInput`, `DateInput`, `Checkbox`, `RadioGroup`, `Slider`, `OtpInput`, `AmountInput`, `Select`, `Switch` | `AmountInput` keeps the exact 8-decimal-string contract; labels, hints and errors are wired with ARIA |
| Overlays | `Dialog`, `Modal`, `Sheet`, `ConfirmDialog` | Focus trap, Escape, scroll lock, focus restore, safe areas, tokenized backdrop |
| Menus | `DropdownMenu`, `ContextMenu`, `UserMenu`, `NotificationMenu`, `SearchSuggestions`, `FilterMenu`, `CommandMenu`, `MenuItem`, `MenuSeparator` | Roving arrow-key focus, outside-click and Escape dismissal, caller-supplied data only |
| Navigation | `NavItem`, `NavList`, `Sidebar`, `TopNav`, `MobileNav`, `Breadcrumbs`, `Tabs` | `renderLink` lets apps pass React Router `Link`; no router dependency inside `@gp/ui` |
| Feedback | `Toast`, `ToastViewport`, `NotificationCenter`, `NotificationPreferences`, `Skeleton`, `SkeletonText`, `DashboardSkeleton`, `ImagePlaceholder`, `EmptyState`, `ErrorState`, `LoadingState`, `ConnectionState`, `OfflineBanner`, `Spinner` | Alert vs status roles chosen by tone; no invented events or counters |
| Data & charts | `LineChart`, `BarChart`, `StatCard`, `RankingIndicator`, `ActivityTimeline`, `VipProgress`, `ProgressBar`, `ProgressRing`, `Money`, `Multiplier`, `MovementAmount`, `Stat`, `CopyField` | Inline SVG, labelled empty data, tabular numerics |
| Typography & icons | `DisplayHeading`, `SectionHeadingText`, `BodyText`, `MetaLabel`, `NumericDisplay`, `TechnicalLabel`, `StatusLabel`, `Icon` | One 24px SVG stroke library; status text never relies on colour alone |
| Game HUD | `GameHud`, `BalanceDisplay`, `BettingControls`, `GameActions`, `StatusIndicator`, `RoundHistory`, `GameInfo`, `PlayerIndicator`, `TableControls`, `ResultDisplay`, `GameOverlay`, `GameSkeleton` | Presentational/controlled only — never computes payout, odds, balance or outcome |

## Usage rules

1. **Import, do not re-implement.** Buttons, cards, inputs, dialogs, menus, tabs,
   toasts, loaders, charts and HUD pieces come from `@gp/ui`. A local wrapper may
   add product identity via `className`/`children`, never a second material.
2. **Links that look like buttons use `buttonClasses`.** Keep the real
   `<Link>`/`<a>` semantics; do not nest a button inside a link.
3. **Colour is never the only signal.** Pair status chips, toasts and progress
   with visible text and the correct ARIA role.
4. **Every data view has all four states** — loading skeleton, real empty state,
   error with retry, and offline banner. Skeletons mirror the real layout.
5. **Game logic stays server-authoritative.** HUD components render values they
   are handed. Quick-bet chips call `onQuickBet`; they never place a bet.
6. **Respect reduced motion and touch.** Every interactive target is at least
   44px; all `ds-*` transitions collapse under `prefers-reduced-motion`.
7. **SVG first.** `Icon` is the shared glyph library; no emoji marks, no new
   icon dependency, no invented `/media`, `/videos` or `/audio` paths.

## Verification

- Package tests: `pnpm --filter @gp/ui test` (pure math/format helpers).
- Behaviour tests: `apps/web/test/neo-2077-components.test.tsx` covers button
  states, form ARIA, dialog focus/Escape, menu keyboard behaviour, tabs, toast
  roles/actions, data states, charts, breadcrumbs and the game HUD shell.
- Responsive QA targets: 3840×2160, 2560×1440, 1920×1080, 1440×900, 768×1024,
  390×844 and 360×800, in dark/light/aviator themes and with reduced motion.

## Completion pass (post-merge hardening)

- **Token bridge:** `tailwind-preset.cjs` aliases DS surface/glass/focus/text tokens and tokenizes animation durations/easings; `tokens.css` adds ambient/pulse/easing vars; `motion.ts` aligns with CSS durations.
- **A11y hardening:** Tabs/Switch 44px targets; Dialog described-by/backdrop inert; Sheet always closable; ConfirmDialog body described; Checkbox description linked; OtpInput keyboard/paste/refs/error wiring; GameOverlay focus trap only when closable; interactive Card keyboard activation; NavList tab order preserved; collapsed Sidebar labels `sr-only`.
- **Notifications/menus:** ToastViewport passes duration and avoids competing viewport live region (toasts keep own roles); NotificationCenter applies tone/icon; MenuItem no invalid `aria-selected`; NotificationMenu accessible unread label; RankingIndicator role+tap target.
- **Interactions:** magnetic/tilt subscribe to reactive reduced-motion/fine-pointer media queries; click-outside dismisses on focusin; overlay position updates on resize/scroll.
- **Real-screen adoption:** raw form controls replaced with `@gp/ui` Input/DateInput/SearchInput in wallet, fairness, responsible-gaming, crash auto-cashout/autoplay, chat; landing local toast uses `ToastViewport`; progression uses `ProgressBar`; admin search/ticket rows/guard CTA and web support/auth/breadcrumb/notification tap targets hardened; notification panel uses shared `Sheet`.
- **Conservative HUD adoption:** `BettingControls` now wraps the primary crash amount input with byte-identical `min`/`max`, label and defaults and no quick-bet chips; it is layout-inert and does not touch Redux, socket, idempotency or testids. A full audit of the other `game-ui.tsx` exports found no other provably safe substitution: status/balance/history/actions/overlay components would add invented data, duplicate live regions, drop testids or change the authoritative button state machine. The second-wager input keeps its own `AmountInput` because `BettingControls` has no `label` prop and would drop the `"Second wager"` accessible name.
- **Known remaining gaps:** some marketing/admin surfaces still contain hardcoded colors/legacy styles; cinematic scene art is now fully tokenized; full 7-size visual QA and doc screenshots should be rerun after any further HUD migration.
