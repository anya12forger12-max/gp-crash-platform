import { useRef, type PointerEvent, type RefObject } from "react";
import { useMotionValue, useSpring, type MotionValue } from "framer-motion";
import { SPRING } from "./tokens.js";
import { useSpatialMotion } from "./preferences.js";

export interface MagneticBinding<T extends HTMLElement> {
  ref: RefObject<T>;
  x: MotionValue<number>;
  y: MotionValue<number>;
  enabled: boolean;
  onPointerMove: (event: PointerEvent<T>) => void;
  onPointerLeave: () => void;
}

/**
 * Subtle directional attraction for selected controls. Movement is capped at a
 * few pixels, springs back on leave, and is completely disabled for touch,
 * reduced motion and low-quality devices so clicks are never harder to land.
 */
export function useMagnetic<T extends HTMLElement = HTMLButtonElement>(strength = 0.14, max = 6): MagneticBinding<T> {
  const ref = useRef<T>(null);
  const enabled = useSpatialMotion();
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const x = useSpring(rawX, SPRING.magnetic);
  const y = useSpring(rawY, SPRING.magnetic);

  const onPointerMove = (event: PointerEvent<T>) => {
    if (!enabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const dx = (event.clientX - (rect.left + rect.width / 2)) * strength;
    const dy = (event.clientY - (rect.top + rect.height / 2)) * strength;
    rawX.set(Math.max(-max, Math.min(max, dx)));
    rawY.set(Math.max(-max, Math.min(max, dy)));
  };

  const onPointerLeave = () => {
    rawX.set(0);
    rawY.set(0);
  };

  return { ref, x, y, enabled, onPointerMove, onPointerLeave };
}
