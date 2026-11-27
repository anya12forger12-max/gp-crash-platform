/** Motion tokens shared by every interactive surface in Neo-2077. */
export const EASE = {
  standard: "cubic-bezier(0.2, 0.8, 0.2, 1)",
  emphasized: "cubic-bezier(0.16, 1, 0.3, 1)",
  spring: "cubic-bezier(0.34, 1.56, 0.64, 1)",
} as const;

/** Mirrors `--dur-*` in tokens.css; JS and CSS must not disagree. */
export const DURATION = {
  press: 150,
  hover: 180,
  sheet: 250,
  slow: 600,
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

/** Named route/modal patterns used by the centralized transition engine. */
export type MotionPreset = "standard" | "game" | "vip" | "tournament" | "nexus" | "auth";

type Bezier = [number, number, number, number];

const emphasized: Bezier = [0.16, 1, 0.3, 1];
const standard: Bezier = [0.2, 0.8, 0.2, 1];

function surface(
  distance: number,
  scale: number,
  duration: number,
  ease: Bezier,
) {
  return {
    variants: {
      initial: { opacity: 0, y: distance, scale, filter: "blur(6px)" },
      animate: { opacity: 1, y: 0, scale: 1, filter: "blur(0px)" },
    },
    transition: { duration, ease },
  };
}

/**
 * One library of entrance behaviour for the whole app. `RouteStage` reads these
 * by name; feature screens never invent their own page timings. All values stay
 * short because navigation must never wait for an animation to finish.
 */
export const SURFACE_MOTION: Record<MotionPreset, ReturnType<typeof surface>> = {
  standard: surface(10, 0.99, 0.28, emphasized),
  game: surface(16, 0.975, 0.34, emphasized),
  vip: surface(8, 0.995, 0.32, standard),
  tournament: surface(20, 0.97, 0.36, emphasized),
  nexus: surface(6, 0.99, 0.26, standard),
  auth: surface(8, 0.99, 0.3, emphasized),
};

/** Overlay/notification timings share the same easing language as surfaces. */
export const FEEDBACK_MOTION = {
  overlayIn: { duration: 0.22, ease: emphasized },
  notificationIn: { duration: 0.26, ease: emphasized },
  reveal: { duration: 0.42, ease: emphasized },
  loadingLoop: { duration: 1.4, ease: standard },
} as const;
