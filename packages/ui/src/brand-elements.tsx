import type { HTMLAttributes, ReactNode } from "react";
import { BrandLogo, type BrandTone } from "./brand.js";

export type BrandAccent = "cyan" | "blue" | "purple" | "pink" | "gold";

export interface BrandFrameProps extends HTMLAttributes<HTMLDivElement> {
  accent?: BrandAccent;
  children?: ReactNode;
}

/** Signature holographic frame with HUD corners and a hairline prism edge. */
export function BrandFrame({ accent = "cyan", className = "", children, ...rest }: BrandFrameProps) {
  return (
    <div
      data-brand-frame={accent}
      className={`brand-frame brand-frame--${accent} ${className}`.trim()}
      {...rest}
    >
      {children}
    </div>
  );
}

/** Section divider: hairline + centred diamond, recognizable at any width. */
export function BrandDivider({ label }: { label?: string }) {
  return (
    <div className={`brand-divider ${label ? "brand-divider--labelled" : ""}`.trim()} role="separator" aria-label={label}>
      <span className="brand-divider__line" aria-hidden />
      {label ? <span className="brand-divider__label">{label}</span> : <span className="brand-divider__gem" aria-hidden />}
      <span className="brand-divider__line" aria-hidden />
    </div>
  );
}

/** Status/benefit label that does not rely on colour alone. */
export function BrandBadge({
  children,
  accent = "cyan",
  className = "",
}: {
  children: ReactNode;
  accent?: BrandAccent;
  className?: string;
}) {
  return (
    <span className={`brand-badge brand-badge--${accent} ${className}`.trim()}>
      <span className="brand-badge__gem" aria-hidden />
      {children}
    </span>
  );
}

/** Compact telemetry row used for status, network and district readouts. */
export function BrandStatus({
  label,
  value,
  accent = "cyan",
}: {
  label: string;
  value: string;
  accent?: BrandAccent;
}) {
  return (
    <div className={`brand-status brand-status--${accent}`}>
      <dt className="brand-status__label">{label}</dt>
      <dd className="brand-status__value">
        <span className="brand-status__dot" aria-hidden />
        {value}
      </dd>
    </div>
  );
}

/** Branded loading state; the animation is CSS-only and reduced-motion aware. */
export function BrandLoader({
  label = "Loading NEON EMPIRE",
  tone = "auto",
  height = 72,
}: {
  label?: string;
  tone?: BrandTone;
  height?: number;
}) {
  return (
    <div className="brand-loader" role="status" aria-live="polite">
      <BrandLogo variant="loading" tone={tone} height={height} decorative />
      <span className="brand-loader__label">{label}</span>
    </div>
  );
}
