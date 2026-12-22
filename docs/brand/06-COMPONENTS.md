# 06 — Components

Brand primitives are exported from `@gp/ui`. Web code may import them through
`apps/web/src/components/brand/` for readability; admin imports directly.

## Brand components

```tsx
import {
  BrandBadge,
  BrandDivider,
  BrandFrame,
  BrandLoader,
  BrandLogo,
  BrandStatus,
} from "@gp/ui";

<BrandLogo variant="horizontal" height={34} tone="auto" decorative />
<BrandLogo variant="icon" height={34} />
<BrandLogo variant="emblem" tone="mono" height={28} />
<BrandLogo variant="loading" height={96} label="Loading NEON EMPIRE" />

<BrandFrame accent="purple" className="rounded-3xl p-6">…</BrandFrame>
<BrandDivider label="Prism standard" />
<BrandBadge accent="gold">Gold VIP</BrandBadge>
<dl><BrandStatus label="Network" value="Connected" accent="cyan" /></dl>
<BrandLoader label="Loading NEON EMPIRE" />
```

| Component | Key props | Rules |
|---|---|---|
| `BrandLogo` | `variant`, `tone`, `height`, `decorative`, `label` | Decorative repeats hidden from a11y; unique gradient ids; min sizes per logo doc |
| `BrandFrame` | `accent`, standard div props | One frame per content region; do not nest glows |
| `BrandDivider` | `label?` | `role="separator"`; label is visible text |
| `BrandBadge` | `accent`, `className` | Text is mandatory meaning; gem is secondary |
| `BrandStatus` | `label`, `value`, `accent` | Use inside `dl`; dot never encodes state alone |
| `BrandLoader` | `label`, `tone`, `height` | `role="status"`, polite; reduced-motion safe |

## Existing base components

`@gp/ui` already provides Button, Card, Badge, Avatar, Input, Money, Skeleton,
EmptyState, ErrorState, ConfirmDialog, OfflineBanner, ProgressBar, Stat and
interaction hooks. Keep using them; the brand layer changes their material, not
their behaviour.

| Category | Brand treatment | Behaviour contract |
|---|---|---|
| Buttons | Primary `--grad-brand`; ghost glass panel; cyan focus ring | 44px min, loading disables, one primary per view |
| Cards / panels | Obsidian/Elevated gradient, hairline edge, HUD corner when brand frame is used | No interaction unless actually actionable |
| Forms | 8px radius, `--surface-2` fill, muted label, cyan focus | Errors in text with an icon; never colour-only |
| Nav | Floating dock + tokenized active indicator | `aria-current`, keyboard reachable, same routes |
| Modals / sheets | Panel material, divider label, 250ms motion | Focus trap, Escape, restore focus, safe areas |
| Badges / labels | `BrandBadge` for new branded labels; legacy `Badge` for gameplay states | Meaning in text; gem/dot adds signal |
| Tooltips | No custom primitive yet; use `title`/`aria-label` and 10px uppercase style | Available on focus and touch; never sole source of info |
| Notifications | Severity word + token accent + optional brand gem | Polite live region for non-critical updates |
| Loading / empty / error | Skeleton layout match; `BrandLoader` for named waits | Always offer retry/next action where relevant |
| Money / numeric | `.brand-numeric`, tabular figures | Exact delivered 8-decimal strings |

## CSS utilities

| Class | Purpose |
|---|---|
| `.brand-frame`, `.brand-frame--<accent>` | Holographic panel + HUD corners |
| `.brand-divider`, `.brand-badge`, `.brand-status`, `.brand-loader` | Element styles |
| `.brand-numeric`, `.font-numeric` | Tabular figures |
| `.cine-scrim`, `.crash-hover-glow`, `.vip-hover-glow` | Tokenized cinematic overlays |
| `.holo-panel`, `.holo-panel--violet`, `.holo-panel--gold` | Phase 22 panels retuned to palette |
| `.glass`, `.glass-panel`, `.auth-panel` | Shared translucent material |
| `.bg-brand`, `.bg-signature`, `.bg-gold` | Tailwind preset gradient bridges |

## Adding a new branded component

1. Use semantic tokens; no raw hex in JSX or CSS.
2. Export from `packages/ui/src/index.ts` and document props here.
3. Provide a text or shape equivalent for every colour signal.
4. Check dark, light and aviator themes plus reduced motion.
5. Add a focused Vitest test in `apps/web/test/brand-components.test.tsx`.
6. Verify it at 320px, 44px touch targets and keyboard focus.

## Non-goals

Do not add a NEXUS assistant component, a tournament widget, stock imagery,
new dependencies or separate demo pages. Brand the real surfaces that exist.
