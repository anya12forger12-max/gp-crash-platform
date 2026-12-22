import type { Variants } from "framer-motion";
import { BEZIER, DURATION_S } from "@gp/ui";

export type { Variants } from "framer-motion";

/**
 * Player-app motion vocabulary, derived from the shared `@gp/ui` tokens so
 * JS-driven motion and CSS-driven motion cannot drift apart. `DURATION_S` is
 * the seconds view of the millisecond values in `packages/ui/tokens.css`;
 * `BEZIER` is the numeric form of the same named easings. Every animation in
 * this app must be driven by real component state: a route change, an in-view
 * section, a pointer interaction, a loading state or a server-confirmed game
 * result.
 */

export const DURATION = {
  /** tactile response (press, toggle, chip) — matches `--dur-press` */
  press: DURATION_S.press,
  /** overlay entrance/exit — matches `--dur-sheet` */
  sheet: DURATION_S.sheet,
  /** route entry/exit; deliberately shorter than a sheet */
  page: DURATION_S.page,
  pageExit: DURATION_S.pageExit,
  /** scroll reveal */
  reveal: DURATION_S.reveal,
  /** long ambient loop, used only when ambient motion is enabled */
  ambient: DURATION_S.ambient,
} as const;

export const EASE = {
  out: [...BEZIER.emphasized] as [number, number, number, number],
  inOut: [...BEZIER.inOut] as [number, number, number, number],
  snap: [...BEZIER.snap] as [number, number, number, number],
} as const;

export const DISTANCE = {
  xs: 6,
  sm: 12,
  md: 24,
  lg: 40,
} as const;

export const SPRING = {
  magnetic: { stiffness: 320, damping: 26, mass: 0.4 },
  cursor: { stiffness: 520, damping: 34, mass: 0.25 },
  tilt: { stiffness: 220, damping: 24, mass: 0.5 },
} as const;

/** Page-level transition. `initial={false}` on the parent suppresses this on a cold load. */
export const pageVariants: Variants = {
  hidden: { opacity: 0, y: DISTANCE.xs },
  visible: { opacity: 1, y: 0, transition: { duration: DURATION.page, ease: EASE.out } },
  exit: { opacity: 0, y: -DISTANCE.xs, transition: { duration: DURATION.pageExit, ease: EASE.inOut } },
};

export type RevealDirection = "up" | "down" | "left" | "right";

/** Scroll-triggered entrance used for storytelling sections. */
export function revealVariants(direction: RevealDirection = "up", distance: number = DISTANCE.md): Variants {
  const axis = direction === "left" || direction === "right" ? "x" : "y";
  const sign = direction === "down" || direction === "right" ? -1 : 1;
  return {
    hidden: { opacity: 0, [axis]: distance * sign },
    visible: { opacity: 1, [axis]: 0, transition: { duration: DURATION.reveal, ease: EASE.out } },
  } as Variants;
}

/** Parent/child choreography for card grids and lists. */
export function staggerParent(stagger = 0.06, delayChildren = 0): Variants {
  return {
    hidden: {},
    visible: { transition: { staggerChildren: stagger, delayChildren } },
  };
}

export const staggerChild: Variants = {
  hidden: { opacity: 0, y: DISTANCE.sm },
  visible: { opacity: 1, y: 0, transition: { duration: DURATION.reveal * 0.8, ease: EASE.out } },
};

export const hoverLift: Variants = {
  rest: { y: 0, scale: 1 },
  hover: { y: -4, scale: 1.01, transition: { duration: DURATION.press, ease: EASE.out } },
  pressed: { y: 0, scale: 0.98, transition: { duration: DURATION.press * 0.6, ease: EASE.snap } },
};

/** Shared overlay choreography; `packages/ui` keeps equivalent CSS for JS-free surfaces. */
export const overlayVariants: Variants = {
  hidden: { opacity: 0 },
  visible: { opacity: 1, transition: { duration: DURATION.sheet * 0.6 } },
  exit: { opacity: 0, transition: { duration: DURATION.sheet * 0.6 } },
};

export const dialogVariants: Variants = {
  hidden: { opacity: 0, scale: 0.97, y: DISTANCE.sm },
  visible: { opacity: 1, scale: 1, y: 0, transition: { duration: DURATION.sheet, ease: EASE.out } },
  exit: { opacity: 0, scale: 0.98, y: DISTANCE.xs, transition: { duration: DURATION.sheet * 0.7, ease: EASE.inOut } },
};

export const drawerVariants: Variants = {
  hidden: { opacity: 0, x: -24 },
  visible: { opacity: 1, x: 0, transition: { duration: DURATION.sheet, ease: EASE.out } },
  exit: { opacity: 0, x: -24, transition: { duration: DURATION.sheet * 0.7, ease: EASE.inOut } },
};

/** Transient feedback for server-confirmed results, errors and notifications. */
export const feedbackVariants: Variants = {
  hidden: { opacity: 0, y: -DISTANCE.xs, scale: 0.98 },
  visible: { opacity: 1, y: 0, scale: 1, transition: { duration: DURATION.press, ease: EASE.out } },
  exit: { opacity: 0, y: -DISTANCE.xs, transition: { duration: DURATION.press * 0.8 } },
};

/**
 * Reduced-motion substitution: preserve final visibility and all interaction
 * state changes, but remove translation, scaling and time-based choreography.
 */
export function staticVariants(variants: Variants): Variants {
  const states = Object.keys(variants) as Array<keyof Variants>;
  return states.reduce<Variants>((acc, state) => {
    // Keep every state visible: a reduced-motion user must never be left with
    // content that depends on an IntersectionObserver or a delayed entrance.
    acc[state] = { opacity: 1, transition: { duration: 0 } };
    return acc;
  }, {});
}
