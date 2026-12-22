# 01 — Tokens

`packages/ui/src/tokens.css` is the single source of truth. Load it before any
component CSS. Web and admin import `@gp/ui/tokens.css` then `@gp/ui/brand.css`;
the APK landing page mirrors the primitives in `apps/landing/static/styles.css`.

## Brand primitives

These eleven colours are the complete decorative palette. Do not introduce new
hex values in components.

| Token | Value | Meaning | Typical role |
|---|---|---|---|
| `--brand-void` | `#07090D` | Deep Void | App background, scrims, app icon field |
| `--brand-obsidian` | `#0B1018` | Obsidian | Primary surface, panels |
| `--brand-graphite` | `#10141C` | Graphite | Structural fill, borders, icon field |
| `--brand-elevated` | `#171D29` | Elevated Surface | Nested cards, inputs, hover layers |
| `--brand-cyan` | `#00E5FF` | Electric Cyan | Live state, links, focus, primary motif edge |
| `--brand-blue` | `#397BFF` | Neon Blue | Primary action, forward momentum |
| `--brand-purple` | `#9B5CFF` | Digital Purple | Premium / cinematic accent |
| `--brand-pink` | `#FF2DAA` | Cyber Pink | High-energy moments, high multipliers |
| `--brand-gold` | `#D8B56A` | Luxury Gold | VIP, rewards, achievement |
| `--brand-text` | `#F3F6FC` | Primary Text | Headings and body copy |
| `--brand-text-muted` | `#A5AFBF` | Secondary Text | Metadata, labels, supporting copy |

## Semantic aliases

Use semantic tokens in product code; use primitives only for brand assets and
motif definitions.

| Semantic | Dark | Light |
|---|---|---|
| `--bg` | `var(--brand-void)` | `#F3F6FC` |
| `--surface` | `var(--brand-obsidian)` | `#FFFFFF` |
| `--surface-2` | `var(--brand-elevated)` | `#E8EDF5` |
| `--border` | muted/graphite mix | `#D6DEE9` |
| `--text` | `var(--brand-text)` | `#10141C` |
| `--text-muted` | `var(--brand-text-muted)` | `#4C586B` |
| `--primary` | `var(--brand-blue)` | `#2D5FD9` |
| `--success` | `#22C55E` | `#16A34A` |
| `--warning` | `var(--brand-gold)` | `#8A6A2E` |
| `--danger` | `#FF4D6D` | `#C92A48` |
| `--info` | `var(--brand-cyan)` | `#007F96` |
| `--mult-low` | `var(--brand-cyan)` | same |
| `--mult-mid` | `var(--brand-purple)` | same |
| `--mult-high` | `var(--brand-pink)` | same |

Multiplier hues are fixed across themes so a live multiplier never changes
meaning when a player switches theme. Status is never signalled by colour
alone: pair it with text, an icon or a shape.

## Gradients

| Token | Composition | Use |
|---|---|---|
| `--grad-brand` | purple → blue | Primary buttons, compact marks |
| `--grad-signature` | cyan → blue → purple → pink | Hero words, signature highlights |
| `--grad-gold` | gold highlights | VIP, rewards, achievement |
| `--grad-hero` | cyan / purple / pink radial fields | Auth and splash atmosphere |
| `--grad-surface` | elevated → void | Raised panels |
| `--grad-glass` | translucent text tint | Glass overlays |

Use `color-mix(in srgb, var(--token) N%, transparent)` for translucency. Avoid
hard-coded `rgba()` neon values; they drift from the system and break light
theme contrast.

## Scale, space, radius, motion

- Type: `12 / 14 / 16 / 20 / 24 / 32 / 40 / 56` (`--text-xs` … `--text-multiplier`).
- Spacing: 4px grid — `4, 8, 12, 16, 24, 32`.
- Radius: `8` inputs, `12` cards, `999` chips, `18/24` large panels.
- Motion: `150ms` press, `250ms` sheet/drawer, `600ms` slow reveal, `--ease`
  cubic-bezier(0.16, 1, 0.3, 1).
- Touch: `--tap-min: 44px`; safe areas applied on shell, drawers and sheets.
- Focus: 2px `--brand-cyan` outline with 2px offset, globally tokenized.

## Themes

- `data-theme="dark"` (default): full neon luxury system.
- `data-theme="light"`: same geometry, darkened accessible neon equivalents;
  decorative glow is reduced, never removed from meaning.
- `data-theme="aviator"`: dark night-flight variant using the same primitives,
  gold cockpit accent and blue telemetry. Type, spacing and fixed multiplier
  hues are inherited.

## Do / do not

- **Do** alias semantics and let themes resolve them.
- **Do** check both themes and reduced motion for every new surface.
- **Do not** add a new neon hex, use emoji as a logo, or set inline legacy
  colours on branded surfaces.
- **Do not** encode state in colour alone.
