import type { HTMLAttributes, ReactNode } from "react";

export type HologramTone = "cyan" | "violet" | "gold";
export type HologramDepth = "flat" | "raised" | "floating";

export interface HolographicPanelProps extends HTMLAttributes<HTMLDivElement> {
  tone?: HologramTone;
  depth?: HologramDepth;
  children?: ReactNode;
}

/**
 * The base spatial surface. It is deliberately a plain div: animation lives in
 * CSS so panels stay cheap to render, keyboard-safe and theme-aware.
 */
export function HolographicPanel({
  tone = "cyan",
  depth = "raised",
  className = "",
  children,
  ...rest
}: HolographicPanelProps) {
  return (
    <div
      className={`holo-panel holo-panel--${tone} holo-panel--${depth} ${className}`.trim()}
      {...rest}
    >
      {children}
    </div>
  );
}
