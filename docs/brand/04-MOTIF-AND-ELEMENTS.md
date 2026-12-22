# 04 — Motif & Elements

## Signature motif: Prism Aperture

The motif is the geometry of the emblem without the wordmark:

1. **Hexagonal frame** — a disciplined containment shape for panels and cards.
2. **Aperture apex** — a rising `A` built from two prism edges.
3. **Gold crossbar / diamond** — the luxury signal and axis point.
4. **Hairline inner hex** — a quiet technical echo at low opacity.

Use the motif as corner cuts, dividers, badges and loader orbits. It must stay
secondary to content; repeat it at most once per content region.

## Reusable elements

| Element | API | Visual language |
|---|---|---|
| Holographic frame | `<BrandFrame accent="cyan|blue|purple|pink|gold">` | Token-derived panel fill, cyan edge, two HUD corners accenting opposite corners |
| Section divider | `<BrandDivider label?>` | Hairline plus centred rotated diamond; label is real text, not decoration only |
| Badge / label | `<BrandBadge accent>` | Pill, 10px uppercase tracking label, gem shape; text always carries meaning |
| Status indicator | `<BrandStatus label value accent>` | Label/value pair with dot and token glow; `dt`/`dd` semantics |
| Loader | `<BrandLoader label tone height>` | Rotating Prism ring + emblem, `role="status"` and polite live region |
| Numeric treatment | `.brand-numeric` / `.font-numeric` | Tabular display figures for balances, multipliers and hashes |

Existing Phase 22 `HolographicPanel`, `SpatialCard`, `FloatingNavigation` and
`NeonIndicator` remain valid; `@gp/ui/brand.css` tunes their edges and glow to
the new palette instead of replacing them.

## Surface language

- **Panels:** Obsidian/Elevated gradient, hairline cyan-tinted border, soft
  inset highlight. No heavy coloured backgrounds behind text.
- **Cards:** 12px radius, 1px hairline, hover raises border contrast and glow.
- **Game art:** original animated SVG scenes with tokenized scrims; optional
  media only when real, licensed assets exist.
- **Buttons:** primary uses `--grad-brand`; ghost uses glass panel. Press is
  150ms, hover increases edge light — it does not move the whole layout.
- **Navigation:** floating dock with a cyan→purple→pink active indicator;
  current page is also marked with `aria-current`.
- **Modals / sheets:** panel material + HUD corner, visible focus trap, 250ms
  sheet motion, safe-area padding.
- **Tooltips:** no bespoke primitive exists; use an accessible label/title
  pattern with the same 10px uppercase label style. State must still be
  available on focus and touch.
- **Notifications:** clear severity word plus colour/gem; never colour alone.
- **Loading:** skeletons matching layout for data views; `BrandLoader` only for
  branded cold starts and named waits.

## Iconography

- Lucide React, 1.75–2px stroke, 16/18/20/24px sizes.
- Icons are supplementary; adjacent text carries the meaning.
- Icons inside brand tiles use the relevant accent token, never a random tint.
- Do not mix icon sets or draw custom glyphs that compete with the emblem.

## Motion

- `150ms` press, `250ms` sheet/drawer, `600ms` slow reveal, `--ease`.
- Loader orbit is a single slow rotation (8s) and stops under
  `prefers-reduced-motion`.
- No rapid full-screen flashes, no strobing neon, no animation that blocks
  reading or input.
- Offscreen and hidden-tab animation stays paused (existing cinematic system).

## Accessibility checklist

- [ ] Contrast ≥ 4.5:1 for text in dark and light themes.
- [ ] Visible 2px cyan focus outline with 2px offset.
- [ ] 44×44px minimum interactive target.
- [ ] Status conveyed with text/icon/shape, not colour alone.
- [ ] Reduced-motion path verified.
- [ ] No keyboard trap outside dialogs; dialogs trap and restore focus.
- [ ] Mobile layout has no horizontal overflow at 320px.
