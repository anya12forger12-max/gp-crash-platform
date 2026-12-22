import { useId } from "react";

export type BrandTone = "auto" | "dark" | "light" | "mono";
export type BrandLogoVariant = "horizontal" | "emblem" | "icon" | "loading";

export interface BrandLogoProps {
  variant?: BrandLogoVariant;
  tone?: BrandTone;
  /** Rendered height in pixels; width follows the intrinsic SVG ratio. */
  height?: number;
  decorative?: boolean;
  label?: string;
  className?: string;
}

interface Palette {
  from: string;
  middle: string;
  to: string;
  text: string;
  muted: string;
  gold: string;
  node: string;
  surface: string;
}

function paletteFor(tone: BrandTone): Palette {
  if (tone === "mono") {
    return {
      from: "currentColor",
      middle: "currentColor",
      to: "currentColor",
      text: "currentColor",
      muted: "currentColor",
      gold: "currentColor",
      node: "currentColor",
      surface: "none",
    };
  }
  if (tone === "light") {
    return {
      from: "#007F96",
      middle: "#2D5FD9",
      to: "#6D3BD1",
      text: "#10141C",
      muted: "#4C586B",
      gold: "#8A6A2E",
      node: "#007F96",
      surface: "#F3F6FC",
    };
  }
  return {
    from: "#00E5FF",
    middle: "#397BFF",
    to: "#9B5CFF",
    text: "#F3F6FC",
    muted: "#A5AFBF",
    gold: "#D8B56A",
    node: "#00E5FF",
    surface: "#07090D",
  };
}

/** Original Prism Aperture emblem: an A-shaped aperture inside a hexagonal frame. */
export function BrandLogo({
  variant = "horizontal",
  tone = "auto",
  height = 44,
  decorative = false,
  label,
  className = "",
}: BrandLogoProps) {
  const rawId = useId();
  const uid = rawId.replace(/[^a-zA-Z0-9_-]/g, "") || "brand";
  const prismId = `${uid}-prism`;
  const palette = paletteFor(tone);
  const mono = tone === "mono";
  const stroke = mono ? "currentColor" : `url(#${prismId})`;
  const viewBox = variant === "horizontal" ? "0 0 330 64" : variant === "loading" ? "0 0 96 96" : "0 0 64 64";
  const width = variant === "horizontal" ? (height * 330) / 64 : height;
  const accessibleLabel = label ?? (variant === "horizontal" ? "NeonVegas — gaming platform" : "NeonVegas emblem");

  const aperture = (offsetX = 0, offsetY = 0, scale = 1) => (
    <g transform={`translate(${offsetX} ${offsetY}) scale(${scale})`}>
      <path d="M32 3 57 17.5v29L32 61 7 46.5v-29Z" fill="none" stroke={stroke} strokeWidth="2.4" />
      <path
        d="M32 10 51 21v22L32 54 13 43V21Z"
        fill="none"
        stroke={mono ? "currentColor" : palette.muted}
        strokeOpacity={mono ? 0.3 : 0.26}
        strokeWidth="1"
      />
      <path d="m20 45 12-27 12 27" fill="none" stroke={stroke} strokeWidth="4" strokeLinecap="round" strokeLinejoin="round" />
      <path d="M25 35h14" fill="none" stroke={palette.gold} strokeWidth="3" strokeLinecap="round" />
      <path d="m32 8 3.3 3.3L32 14.6l-3.3-3.3Z" fill={palette.gold} />
      <circle cx="32" cy="32" r="2" fill={palette.node} />
    </g>
  );

  return (
    <svg
      data-brand-logo={variant}
      viewBox={viewBox}
      width={width}
      height={height}
      className={`brand-logo brand-logo--${variant} brand-logo--${tone} ${className}`.trim()}
      role={decorative ? undefined : "img"}
      aria-hidden={decorative ? true : undefined}
      aria-label={decorative ? undefined : accessibleLabel}
      focusable="false"
    >
      {!mono ? (
        <defs>
          <linearGradient id={prismId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
            <stop stopColor={palette.from} />
            <stop offset="0.5" stopColor={palette.middle} />
            <stop offset="1" stopColor={palette.to} />
          </linearGradient>
        </defs>
      ) : null}

      {variant === "horizontal" ? (
        <>
          {aperture()}
          <text
            x="72"
            y="31"
            fill={tone === "auto" ? "var(--text)" : palette.text}
            fontFamily="Space Grotesk, Inter, sans-serif"
            fontSize="27"
            fontWeight="700"
            letterSpacing="1"
          >
            NEON
          </text>
          <text
            x="132"
            y="31"
            fill={stroke}
            fontFamily="Space Grotesk, Inter, sans-serif"
            fontSize="27"
            fontWeight="700"
            letterSpacing="1"
          >
            VEGAS
          </text>
          <path d="M73 41h255" stroke={mono ? "currentColor" : palette.muted} strokeOpacity="0.24" />
          <text
            x="73"
            y="55"
            fill={tone === "auto" ? "var(--text-muted)" : palette.muted}
            fontFamily="Inter, sans-serif"
            fontSize="9"
            letterSpacing="3"
          >
            GAMING PLATFORM · CASINO 2077
          </text>
        </>
      ) : null}

      {variant === "emblem" ? aperture() : null}

      {variant === "icon" ? (
        <>
          <rect x="2" y="2" width="60" height="60" rx="16" fill={palette.surface} stroke={palette.gold} strokeOpacity="0.5" />
          {aperture(1, -1, 0.96)}
        </>
      ) : null}

      {variant === "loading" ? (
        <>
          <circle cx="48" cy="48" r="42" fill="none" stroke={mono ? "currentColor" : palette.muted} strokeOpacity="0.16" strokeWidth="2" />
          <circle
            cx="48"
            cy="48"
            r="42"
            fill="none"
            stroke={stroke}
            strokeWidth="2"
            strokeLinecap="round"
            strokeDasharray="96 168"
            transform="rotate(-90 48 48)"
            className="brand-logo__orbit"
          />
          {aperture(16, 16, 1)}
        </>
      ) : null}
    </svg>
  );
}
