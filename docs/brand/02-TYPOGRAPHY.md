# 02 — Typography

## Fonts

| Role | Family | Source | Fallback |
|---|---|---|---|
| Display / headings / numerics | **Space Grotesk Variable** | self-hosted via `@fontsource-variable/space-grotesk` | Space Grotesk, Inter, ui-sans-serif, system-ui |
| Body / UI | **Inter Variable** | self-hosted via `@fontsource-variable/inter` | Inter, ui-sans-serif, system-ui, Segoe UI |
| Technical / debug / hashes | **Monospace** | platform monospace | SFMono-Regular, JetBrains Mono, Menlo, Consolas |

Both font packages are open-source and served locally; no runtime font CDN
request is made. `font-display: swap` is provided by Fontsource. If a font
fails, the system stack preserves hierarchy and metrics closely enough to keep
layouts stable.

## Tokens

| Token | Value | Use |
|---|---|---|
| `--font-display` | Space Grotesk Variable | Headings, wordmark-adjacent copy, balances |
| `--font-body` | Inter Variable | Body text, labels, forms, navigation |
| `--font-mono` | platform monospace | Hashes, IDs, technical readouts |
| `--font-numeric` | `var(--font-numeric)` → display | Money, multipliers, counters |

All money and live numeric elements use `font-variant-numeric: tabular-nums`.
Never render a balance or multiplier in a proportional figure style.

## Scale

| Token | Size | Typical use |
|---|---|---|
| `--text-xs` | 12px | Metadata, legal footnotes |
| `--text-sm` | 14px | Body on compact cards, form help |
| `--text-base` | 16px | Default body |
| `--text-lg` | 20px | Section headings, dialog titles |
| `--text-xl` | 24px | Page subheads |
| `--text-2xl` | 32px | Feature titles, dashboard figures |
| `--text-3xl` | 40px | Heroes, splash title |
| `--text-multiplier` | 56px | Crash multiplier |

## Hierarchy

- **Display:** Space Grotesk, extra-bold, `letter-spacing: -0.045em`
  (`--tracking-display`), tight leading. Used for `ENTER THE NEON EMPIRE`,
  page titles and the splash word. Signature gradient is reserved for the
  single most important phrase in a view.
- **Heading:** Space Grotesk, bold, `-0.02em` (`--tracking-heading`). One
  strong heading per region; supporting headings stay in body font when the
  region is dense.
- **Body:** Inter, regular/medium, 1.5–1.65 line height. Keep sentences short,
  concrete and action-led.
- **Label / eyebrow:** Inter, bold, 9–11px, uppercase,
  `letter-spacing: 0.18em` (`--tracking-label`). Micro labels use `0.28em`
  (`--tracking-micro`).
- **Mono:** platform monospace for version strings, checksums and ids.
- **Numeric:** Space Grotesk with tabular figures, no letter-spacing jitter.

## Responsive rules

- Use `clamp()` for display sizes; never let a hero title wrap one word per
  line on a 320px viewport.
- Mobile headings keep the same weight and tracking; only size changes.
- Eyebrow labels may drop from 11px to 9px, but never below 9px.
- Touch copy beside controls stays at least 12px.
- Long numbers wrap at a sensible boundary; do not shrink below 12px.

## Do / do not

- **Do** pair uppercase tracking labels with sentence-case explanatory copy.
- **Do** keep currency and multiplier digits tabular and stable.
- **Do not** use the signature gradient on more than one phrase per view.
- **Do not** simulate emphasis with random letter spacing or mixed fonts.
