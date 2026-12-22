import {
  AnimatePresence,
  motion,
  type Transition,
  type Variants,
} from "framer-motion";
import {
  createContext,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from "react";
import { useLocation } from "react-router-dom";
import { FEEDBACK_MOTION, SURFACE_MOTION, useReducedMotion } from "@gp/ui";
import { environmentForPath, pageLabel, type EnvironmentDefinition } from "../../app/environments.js";
import { transitionAudio, type TransitionCue } from "../../lib/audio.js";

interface TransitionContextValue {
  environment: EnvironmentDefinition;
  /** Play a named cue through the active audio engine (muted by default). */
  playCue(cue: TransitionCue): void;
  /** Announce a state change to assistive technology once. */
  announce(message: string): void;
}

const TransitionContext = createContext<TransitionContextValue | null>(null);

function cueForEnvironment(environment: EnvironmentDefinition): TransitionCue {
  switch (environment.id) {
    case "game":
      return "game-launch";
    case "vip":
      return "vip";
    case "tournament":
      return "tournament";
    case "nexus":
      return "nexus";
    case "auth":
      return "auth";
    default:
      return "navigate";
  }
}

/**
 * One owner for route entrances, environment identity, navigation audio and
 * screen-reader route announcements. Feature screens never coordinate these
 * concerns themselves.
 */
export function TransitionEngine({ children }: { children: ReactNode }) {
  const location = useLocation();
  const environment = useMemo(() => environmentForPath(location.pathname), [location.pathname]);
  const label = useMemo(() => pageLabel(location.pathname), [location.pathname]);
  const previousPath = useRef(location.pathname);
  const focusPath = useRef(location.pathname);
  const [announcement, setAnnouncement] = useState("");

  useEffect(() => {
    transitionAudio.setEnvironment(environment.id);
  }, [environment.id]);

  // The browser tab always names the destination, not the environment "world".
  // This runs on first mount as well as on navigation.
  useEffect(() => {
    document.title = `${label} | NeonVegas`;
  }, [label]);

  useEffect(() => {
    if (previousPath.current === location.pathname) return;
    previousPath.current = location.pathname;
    transitionAudio.play(cueForEnvironment(environment));
    setAnnouncement(`${label} ready`);
  }, [location.pathname, label, environment]);

  // Keyboard and screen-reader users land at the new content after a route
  // change. Focus is left alone when it lives outside the page (e.g. on the
  // bottom nav) or when an overlay owns it, so navigation never steals input.
  useEffect(() => {
    if (focusPath.current === location.pathname) return;
    focusPath.current = location.pathname;
    if (document.querySelector(".neo-boot") || document.querySelector('[role="dialog"][aria-modal="true"]')) return;
    const main = document.getElementById("main-content");
    if (!main) return;
    const active = document.activeElement;
    if (active && active !== document.body && !main.contains(active)) return;
    main.setAttribute("tabindex", "-1");
    main.focus({ preventScroll: true });
  }, [location.pathname]);

  const value = useMemo<TransitionContextValue>(
    () => ({
      environment,
      playCue: (cue) => transitionAudio.play(cue),
      announce: setAnnouncement,
    }),
    [environment],
  );

  const style = { "--env-accent": environment.accent } as CSSProperties;

  return (
    <TransitionContext.Provider value={value}>
      <div className="neo-environment" data-environment={environment.id} style={style}>
        {children}
      </div>
      <p className="sr-only" aria-live="polite" aria-atomic="true">
        {announcement}
      </p>
    </TransitionContext.Provider>
  );
}

export function useTransition(): TransitionContextValue {
  const context = useContext(TransitionContext);
  if (!context) throw new Error("useTransition must be used inside TransitionEngine");
  return context;
}

function staticVariants(): Variants {
  return {
    initial: { opacity: 1, y: 0, scale: 1, filter: "none" },
    animate: { opacity: 1, y: 0, scale: 1, filter: "none" },
  };
}

/**
 * A keyed surface around the router. There is deliberately no exit animation:
 * the next screen mounts immediately and only animates itself in, so a slow
 * transition can never hold navigation hostage.
 */
export function RouteStage({ children }: { children: ReactNode }) {
  const location = useLocation();
  const { environment } = useTransition();
  const reducedMotion = useReducedMotion();
  const preset = SURFACE_MOTION[environment.preset];

  const variants = reducedMotion ? staticVariants() : preset.variants;
  const transition: Transition = reducedMotion
    ? { duration: 0 }
    : { ...preset.transition };

  return (
    <motion.div
      key={location.pathname}
      className="neo-route-stage"
      data-route={location.pathname}
      variants={variants}
      initial="initial"
      animate="animate"
      transition={transition}
    >
      {children}
    </motion.div>
  );
}

/** Shared overlay entrance/exit for drawers, dialogs and sheets. */
export function OverlayMotion({
  active,
  children,
  className = "",
  cue = "open",
}: {
  active: boolean;
  children: ReactNode;
  className?: string;
  cue?: "open" | "close";
}) {
  const reducedMotion = useReducedMotion();
  const { playCue } = useTransition();

  useEffect(() => {
    if (active) playCue(cue === "close" ? "close" : "open");
  }, [active, cue, playCue]);

  const initial = reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.98, y: 8 };
  const animate = { opacity: 1, scale: 1, y: 0 };
  const exit = reducedMotion ? { opacity: 1 } : { opacity: 0, scale: 0.99, y: 4 };
  const transition: Transition = reducedMotion
    ? { duration: 0 }
    : {
        duration: FEEDBACK_MOTION.overlayIn.duration,
        ease: [...FEEDBACK_MOTION.overlayIn.ease] as [number, number, number, number],
      };

  return (
    <AnimatePresence>
      {active ? (
        <motion.div
          key="overlay"
          className={className}
          initial={initial}
          animate={animate}
          exit={exit}
          transition={transition}
        >
          {children}
        </motion.div>
      ) : null}
    </AnimatePresence>
  );
}
