# 03 — Logo Family

## The Prism Aperture

The emblem is an original hexagonal aperture enclosing an `A` formed by two
prism edges and a gold crossbar. It reads as an aperture, a diamond-cut gem and
a rising trajectory at once — precision, luxury and forward motion.

- Outer hexagon: 2.4-unit prism gradient stroke (`cyan → blue → purple`).
- Inner hexagon: muted hairline at 26% opacity.
- Apex: two 4-unit prism strokes meeting at 32,18 with a 3-unit gold crossbar.
- Node: small cyan point at the centre; gold diamond at 12 o'clock.

No plane, dice, card or third-party glyph is used in the masterbrand.

## Variants

| Variant | Component | Static asset | Use |
|---|---|---|---|
| Horizontal wordmark | `<BrandLogo variant="horizontal" />` | `brand/brand-horizontal-{dark,light,mono}.svg` | Landing header/footer, app shell, auth sidebar, admin shell |
| Compact emblem | `<BrandLogo variant="emblem" />` | `brand/prism-aperture-{dark,light,mono}.svg` | Dense HUD rows, decorative system status |
| Icon / app mark | `<BrandLogo variant="icon" />` | `brand/prism-icon.svg`, `favicon.svg`, `icon.svg` | Favicon, PWA/icons, compact navigation |
| Loading mark | `<BrandLogo variant="loading" />` | `brand/brand-loading.svg` | Splash, cold starts, branded wait states |
| Mono | `tone="mono"` | `brand/*-mono.svg` | Embossing, one-colour print, high-contrast overlays |

`BrandLogo` renders inline SVG, so it inherits CSS variables and stays sharp at
any density. Static SVGs are provided for non-React hosts and downloadable
assets. Both are generated from the same geometry.

## Colour treatments

- `tone="auto"` (default): uses theme variables — recommended for UI.
- `tone="dark"`: full neon on Deep Void backgrounds.
- `tone="light"`: darkened cyan/blue/purple for light surfaces.
- `tone="mono"`: `currentColor`; meaning never depends on hue.

## Clear space and minimum size

- Clear space: at least half the emblem's height on all sides.
- Horizontal wordmark: minimum 28px rendered height; 30–44px typical.
- Emblem / icon: minimum 24px rendered height; 32–38px typical.
- Loading mark: minimum 64px; 96px on splash.
- PWA raster icons: 192×192 and 512×512, generated from `icon.svg`.

Never stretch, distort, rotate, add a drop shadow behind the whole mark, or
place it on a busy image without a quiet panel.

## Accessibility

- The wordmark's accessible name is `NEON EMPIRE — Aviator`; the emblem's is
  `NEON EMPIRE emblem`; the loading mark may override its label.
- Decorative repeats use `decorative` → `aria-hidden="true"`.
- Icons and SVG gradients get unique ids via `useId()`, so multiple logos on
  one screen cannot collide.
- Small marks still keep a 44px interactive parent when they are links or
  buttons; the SVG itself may be smaller.

## Do / do not

- **Do** use the horizontal mark for navigation and the emblem for systems.
- **Do** use mono for one-colour constraints and print.
- **Do not** combine the emblem with a plane, dice or card glyph.
- **Do not** use emoji as a logo or substitute a font for the wordmark in
  static brand assets.
- **Do not** recolour individual prism edges outside the governed palette.
