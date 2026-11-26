/** Motion tokens shared by every interactive surface in Neo-2077. */
export const EASE = {
  standard: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  emphasized: "cubic-bezier(0.16, 1, 0.3, 1)",
  spring: "cubic-bezier(0.34, 1.56, 0.64, 1)",
} as const;

export const DURATION = {
  press: 120,
  hover: 180,
  sheet: 280,
  slow: 420,
  cinematic: 720,
} as const;

export const MOTION = {
  press: `${DURATION.press}ms ${EASE.standard}`,
  hover: `${DURATION.hover}ms ${EASE.emphasized}`,
  sheet: `${DURATION.sheet}ms ${EASE.emphasized}`,
  slow: `${DURATION.slow}ms ${EASE.emphasized}`,
} as const;

/** jsdom and some embedded webviews expose `window` without `matchMedia`. */
export function matchMediaOrNull(query: string): MediaQueryList | null {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return null;
  return window.matchMedia(query);
}

export function prefersReducedMotion(): boolean {
  return matchMediaOrNull("(prefers-reduced-motion: reduce)")?.matches ?? false;
}

export function isFinePointer(): boolean {
  return matchMediaOrNull("(hover: hover) and (pointer: fine)")?.matches ?? false;
}
