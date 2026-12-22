import { useRef, type CSSProperties, type PointerEvent, type RefObject } from "react";
import { useMotionValue, useSpring, useTransform, type MotionValue } from "framer-motion";
import { SPRING } from "./tokens.js";
import { useSpatialMotion } from "./preferences.js";

export interface TiltBinding<T extends HTMLElement> {
  ref: RefObject<T>;
  style: CSSProperties;
  glareStyle: CSSProperties;
  enabled: boolean;
  onPointerMove: (event: PointerEvent<T>) => void;
  onPointerLeave: () => void;
}

/**
 * Pointer-driven perspective for featured cards only. The rotation is bounded,
 * springs back on leave, and collapses to a static card on touch, reduced
 * motion or weak hardware. No game outcome or money value depends on this.
 */
export function useTilt<T extends HTMLElement = HTMLDivElement>(maxDegrees = 6): TiltBinding<T> {
  const ref = useRef<T>(null);
  const enabled = useSpatialMotion();
  const rawX = useMotionValue(0);
  const rawY = useMotionValue(0);
  const rotateX = useSpring(rawY, SPRING.tilt);
  const rotateY = useSpring(rawX, SPRING.tilt);

  const rotateXText = useTransform(rotateX, (value) => `${value}deg`);
  const rotateYText = useTransform(rotateY, (value) => `${value}deg`);
  const glareX = useTransform(rotateY, (value) => `${50 + value * 5}%`);
  const glareY = useTransform(rotateX, (value) => `${50 - value * 5}%`);

  const onPointerMove = (event: PointerEvent<T>) => {
    if (!enabled) return;
    const rect = event.currentTarget.getBoundingClientRect();
    if (!rect.width || !rect.height) return;
    const px = (event.clientX - rect.left) / rect.width - 0.5;
    const py = (event.clientY - rect.top) / rect.height - 0.5;
    rawX.set(Math.max(-maxDegrees, Math.min(maxDegrees, px * maxDegrees * 2)));
    rawY.set(Math.max(-maxDegrees, Math.min(maxDegrees, -py * maxDegrees * 2)));
  };

  const onPointerLeave = () => {
    rawX.set(0);
    rawY.set(0);
  };

  const style = {
    rotateX: enabled ? rotateXText : 0,
    rotateY: enabled ? rotateYText : 0,
    transformPerspective: enabled ? 900 : undefined,
    transformStyle: "preserve-3d",
  } as CSSProperties & { rotateX: MotionValue<string> | number; rotateY: MotionValue<string> | number };

  const glareStyle = {
    "--glare-x": glareX,
    "--glare-y": glareY,
  } as CSSProperties;

  return { ref, style, glareStyle, enabled, onPointerMove, onPointerLeave };
}
