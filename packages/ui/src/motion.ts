import { useEffect, useRef, useState } from "react";

/**
 * Shared media-query state. matchMedia is read lazily so SSR/test environments
 * without a window simply report false instead of throwing at import time.
 */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia(query).matches
      : false,
  );

  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const media = window.matchMedia(query);
    const update = () => setMatches(media.matches);
    update();
    media.addEventListener?.("change", update);
    return () => media.removeEventListener?.("change", update);
  }, [query]);

  return matches;
}

export function useReducedMotion(): boolean {
  return useMediaQuery("(prefers-reduced-motion: reduce)");
}

/** Magnetic buttons and 3D cards are desktop-only pointer enhancements. */
export function useFinePointer(): boolean {
  return useMediaQuery("(hover: hover) and (pointer: fine)");
}

/**
 * Writes pointer offsets into CSS variables on one element. The element owns
 * the actual transform (see .gp-pressable / .gp-tilt in tokens.css), so motion
 * stays transform/opacity-only and a re-render cannot fight the animation.
 * No listeners are installed on touch devices or when reduced motion is on.
 */
function usePointerVars<T extends HTMLElement>(
  enabled: boolean,
  compute: (x: number, y: number, rect: DOMRect) => Record<string, string>,
) {
  const ref = useRef<T>(null);
  const fine = useFinePointer();
  const reduced = useReducedMotion();
  const computeRef = useRef(compute);
  computeRef.current = compute;
  const active = enabled && fine && !reduced;

  useEffect(() => {
    const node = ref.current;
    if (!node || !active) return;

    let rect: DOMRect | null = null;
    let frame = 0;
    let pending: Record<string, string> | null = null;

    const flush = () => {
      frame = 0;
      if (!pending) return;
      for (const [key, value] of Object.entries(pending)) node.style.setProperty(key, value);
      pending = null;
    };
    const move = (event: PointerEvent) => {
      rect ??= node.getBoundingClientRect();
      pending = computeRef.current(
        event.clientX - (rect.left + rect.width / 2),
        event.clientY - (rect.top + rect.height / 2),
        rect,
      );
      if (!frame) frame = window.requestAnimationFrame(flush);
    };
    const enter = () => {
      rect = node.getBoundingClientRect();
    };
    const leave = () => {
      rect = null;
      pending = null;
      if (frame) window.cancelAnimationFrame(frame);
      frame = 0;
      for (const key of ["--gp-mx", "--gp-my", "--gp-tilt-x", "--gp-tilt-y"]) {
        node.style.removeProperty(key);
      }
    };

    node.addEventListener("pointerenter", enter);
    node.addEventListener("pointermove", move);
    node.addEventListener("pointerleave", leave);
    return () => {
      node.removeEventListener("pointerenter", enter);
      node.removeEventListener("pointermove", move);
      node.removeEventListener("pointerleave", leave);
      leave();
    };
  }, [active]);

  return ref;
}

/** Subtle desktop magnet. `strength` is the fraction of cursor distance used. */
export function useMagnetic<T extends HTMLElement>(enabled = true, strength = 0.18) {
  return usePointerVars<T>(enabled, (dx, dy) => ({
    "--gp-mx": `${(dx * strength).toFixed(2)}px`,
    "--gp-my": `${(dy * strength).toFixed(2)}px`,
  }));
}

/** Desktop-only 3D tilt, clamped to `max` degrees. */
export function useTilt<T extends HTMLElement>(enabled = true, max = 6) {
  return usePointerVars<T>(enabled, (dx, dy, rect) => ({
    "--gp-tilt-y": `${((dx / (rect.width / 2)) * max).toFixed(2)}deg`,
    "--gp-tilt-x": `${((-dy / (rect.height / 2)) * max).toFixed(2)}deg`,
  }));
}
