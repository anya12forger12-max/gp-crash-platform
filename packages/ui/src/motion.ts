/** Motion tokens shared by every interactive surface in Neo-2077. */
export const EASE = {
  standard: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  emphasized: "cubic-bezier(0.16, 1, 0.3, 1)",
  spring: "cubic-bezier(0.34, 1.56, 0.64, 1)",
} as const;

export type Bezier = readonly [number, number, number, number];

/** Numeric form of the same easings for Framer Motion's tuple API. */
export const BEZIER = {
  standard: [0.2, 0.8, 0.2, 1],
  emphasized: [0.16, 1, 0.3, 1],
  spring: [0.34, 1.56, 0.64, 1],
  inOut: [0.65, 0, 0.35, 1],
  snap: [0.2, 0.9, 0.25, 1],
} as const satisfies Record<string, Bezier>;

/**
 * Milliseconds. These mirror `packages/ui/tokens.css`; anything that needs
 * seconds derives them from `DURATION_S` instead of restating a literal.
 */
export const DURATION = {
  instant: 80,
  press: 150,
  hover: 180,
  base: 220,
  sheet: 250,
  slow: 600,
  cinematic: 720,
  page: 200,
  pageExit: 120,
  reveal: 450,
  ambient: 6000,
} as const;

export const DURATION_S = {
  instant: DURATION.instant / 1000,
  press: DURATION.press / 1000,
  hover: DURATION.hover / 1000,
  base: DURATION.base / 1000,
  sheet: DURATION.sheet / 1000,
  slow: DURATION.slow / 1000,
  cinematic: DURATION.cinematic / 1000,
  page: DURATION.page / 1000,
  pageExit: DURATION.pageExit / 1000,
  reveal: DURATION.reveal / 1000,
  ambient: DURATION.ambient / 1000,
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

/** Named route/modal patterns used by the centralized transition engine. */
export type MotionPreset = "standard" | "game" | "vip" | "tournament" | "nexus" | "auth";

function surface(distance: number, scale: number, duration: number, ease: Bezier) {
  return {
    variants: {
      initial: { opacity: 0, y: distance, scale, filter: "blur(6px)" },
      animate: { opacity: 1, y: 0, scale: 1, filter: "blur(0px)" },
    },
    transition: { duration, ease: [...ease] as [number, number, number, number] },
  };
}

/**
 * One library of entrance behaviour for the whole app. `RouteStage` reads these
 * by name; feature screens never invent their own page timings. All values stay
 * short because navigation must never wait for an animation to finish.
 */
export const SURFACE_MOTION: Record<MotionPreset, ReturnType<typeof surface>> = {
  standard: surface(10, 0.99, DURATION_S.page, BEZIER.emphasized),
  game: surface(16, 0.975, DURATION_S.page * 1.2, BEZIER.emphasized),
  vip: surface(8, 0.995, DURATION_S.base, BEZIER.standard),
  tournament: surface(20, 0.97, DURATION_S.page * 1.3, BEZIER.emphasized),
  nexus: surface(6, 0.99, DURATION_S.hover, BEZIER.standard),
  auth: surface(8, 0.99, DURATION_S.base, BEZIER.emphasized),
};

/** Overlay/notification timings share the same easing language as surfaces. */
export const FEEDBACK_MOTION = {
  overlayIn: { duration: DURATION_S.sheet, ease: BEZIER.emphasized },
  notificationIn: { duration: DURATION_S.sheet, ease: BEZIER.emphasized },
  reveal: { duration: DURATION_S.reveal, ease: BEZIER.emphasized },
  loadingLoop: { duration: 1.4, ease: BEZIER.standard },
} as const;
