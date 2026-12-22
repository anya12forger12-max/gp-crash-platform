import { createContext, useContext, useEffect, type ReactNode } from "react";
import { motion, useMotionValue, useTransform, type MotionValue } from "framer-motion";
import { useSpatialMotion } from "./preferences.js";

interface ParallaxField {
  x: MotionValue<number>;
  y: MotionValue<number>;
  scroll: MotionValue<number>;
  enabled: boolean;
}

const zeroField: ParallaxField = {
  x: { get: () => 0 } as MotionValue<number>,
  y: { get: () => 0 } as MotionValue<number>,
  scroll: { get: () => 0 } as MotionValue<number>,
  enabled: false,
};

const ParallaxContext = createContext<ParallaxField>(zeroField);

/**
 * One listener set per scene, not per layer. Pointer and scroll values are raw
 * motion values (no React re-render); each layer derives its own transform.
 * Touch, reduced-motion and low-quality devices get static layers.
 */
export function ParallaxScene({ children }: { children: ReactNode }) {
  const enabled = useSpatialMotion();
  const x = useMotionValue(0);
  const y = useMotionValue(0);
  const scroll = useMotionValue(0);

  useEffect(() => {
    if (!enabled) return;
    const onPointer = (event: PointerEvent) => {
      x.set((event.clientX / Math.max(1, window.innerWidth) - 0.5) * 2);
      y.set((event.clientY / Math.max(1, window.innerHeight) - 0.5) * 2);
    };
    const onScroll = () => scroll.set(window.scrollY);
    const main = document.getElementById("main-content");
    window.addEventListener("pointermove", onPointer, { passive: true });
    window.addEventListener("scroll", onScroll, { passive: true });
    main?.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => {
      window.removeEventListener("pointermove", onPointer);
      window.removeEventListener("scroll", onScroll);
      main?.removeEventListener("scroll", onScroll);
    };
  }, [enabled, x, y, scroll]);

  return <ParallaxContext.Provider value={{ x, y, scroll, enabled }}>{children}</ParallaxContext.Provider>;
}

/** `depth` controls pointer response; `scrollDepth` controls layered scroll drift. */
export function ParallaxLayer({
  children,
  depth = 0.4,
  scrollDepth = 0,
  className = "",
}: {
  children: ReactNode;
  depth?: number;
  scrollDepth?: number;
  className?: string;
}) {
  const { x, y, scroll, enabled } = useContext(ParallaxContext);
  const translateX = useTransform(x, (value) => (enabled ? value * depth * 14 : 0));
  const translateY = useTransform([y, scroll], (latest: number[]) =>
    enabled ? latest[0]! * depth * 10 + latest[1]! * scrollDepth : 0,
  );
  return (
    <motion.div className={className} style={{ x: translateX, y: translateY }}>
      {children}
    </motion.div>
  );
}
