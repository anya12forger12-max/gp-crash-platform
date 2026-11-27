# NEON EMPIRE — Brand & Design Language

NEON EMPIRE is the cinematic masterbrand layer for Aviator. It is an original,
SVG-first identity built from disciplined luxury colour, precise technical
typography and one recognizable emblem: the **Prism Aperture**.

**Aviator remains the product name** in legal documents, native/PWA metadata,
i18n strings and signed-in surfaces. NEON EMPIRE is the campaign and experience
layer on public, lobby and premium surfaces. Renaming the legal product would
require contract, migration and store changes; this system deliberately does
not do that.

## Principles

1. **One mark, one voice.** Every player-facing surface uses the same emblem,
   wordmark and confident, concise language.
2. **Dark luxury first.** Deep Void and Obsidian carry the interface; neon is
   reserved for meaning, not decoration.
3. **Precision over spectacle.** Straight lines, hairline edges, measured glow
   and tabular numerics. Motion supports hierarchy and never hides state.
4. **Original vectors.** No stock photography, emoji marks, placeholder art or
   guessed media paths. Existing Phase 13 animated SVG scenes remain canonical.
5. **Accessible by construction.** Text carries meaning, focus is visible,
   motion can be reduced, and touch targets stay at least 44×44px.

## Documentation

| File | Contents |
|---|---|
| [01-TOKENS.md](./01-TOKENS.md) | Palette, semantic aliases, gradients, contrast rules |
| [02-TYPOGRAPHY.md](./02-TYPOGRAPHY.md) | Fonts, scale, hierarchy, numerics, responsive sizing |
| [03-LOGO-FAMILY.md](./03-LOGO-FAMILY.md) | Emblem, wordmark variants, clear space, usage rules |
| [04-MOTIF-AND-ELEMENTS.md](./04-MOTIF-AND-ELEMENTS.md) | Prism motif, frames, dividers, badges, loaders, motion |
| [05-BRAND-VOICE.md](./05-BRAND-VOICE.md) | Tone, vocabulary, microcopy patterns, examples |
| [06-COMPONENTS.md](./06-COMPONENTS.md) | Brand primitives and design-system usage rules |
| [07-NEON-2077-COMPONENTS.md](./07-NEON-2077-COMPONENTS.md) | Full token/component system, rollout and verification |

## Implementation map

| Concern | Source of truth |
|---|---|
| Colour, type, spacing, motion tokens | `packages/ui/src/tokens.css` |
| Tailwind bridges | `packages/ui/tailwind-preset.cjs` |
| Motif / shared-surface CSS | `packages/ui/src/brand.css` |
| Logo + brand elements | `packages/ui/src/brand.tsx`, `packages/ui/src/brand-elements.tsx` |
| Static logo asset library | `apps/web/public/brand/`, `favicon.svg`, `icon.svg` |
| PWA icons | `apps/web/public/icon-192.png`, `icon-512.png` (generated from `icon.svg`) |
| Player-app re-exports | `apps/web/src/components/brand/` |
| Web / admin bootstrap | `apps/web/src/main.tsx`, `apps/admin/src/main.tsx` |
| APK download page | `apps/landing/templates/index.html`, `apps/landing/static/styles.css` |

## Surface coverage

- **Landing / hero:** horizontal wordmark, Prism divider, signature gradient,
  branded frames on promotions and tiers; existing hero copy and routes intact.
- **Auth / MFA / splash:** compact AuthBrand, tokenized city plate, branded
  status telemetry, Prism loading mark; exact login copy preserved.
- **App shell / dashboard / lobby:** emblem wordmark, branded VIP badge, session
  divider, tokenized game shelves and cinematic scrims.
- **Game interfaces, wallet, history, VIP, leaderboard, support, settings,
  notifications:** inherit the shared token layer and surface CSS; gameplay
  state, routes and server-authoritative behaviour are unchanged.
- **Admin:** the same wordmark and command descriptor, brand badges and frames.
- **APK download page:** inline Prism emblem, NEON EMPIRE wordmark, identical
  palette tokens and theme colour.

## Deliberate limits

- The legacy `apps/aviator-crash`, `apps/win2x` and `great-gatsby` surfaces are
  compatibility/out-of-scope and retain their original marks.
- There is no NEXUS assistant route and no player-facing `/tournaments` route.
  Support/FAQ, lobby chat and leaderboard are branded instead; no feature was
  invented to satisfy the brief.
- Raster app icons are generated locally from the same SVG geometry. No external
  image service or licensed third-party artwork was introduced.
