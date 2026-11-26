import { useEffect, useRef, useState, type MutableRefObject } from "react";
import { isFinePointer, matchMediaOrNull, prefersReducedMotion } from "./motion.js";

/** Keep a value subscribed to `prefers-reduced-motion`. */
export function useReducedMotion(): boolean {
  const [reduced, setReduced] = useState(false);
  useEffect(() => {
    const mq = matchMediaOrNull("(prefers-reduced-motion: reduce)");
    if (!mq) return;
    const update = () => setReduced(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, []);
  return reduced;
}

/** Subtle magnetic attraction for premium desktop buttons. */
export function useMagnetic(strength = 0.18, enabled = true): MutableRefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!enabled || prefersReducedMotion() || !isFinePointer()) return;
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const target = { x: 0, y: 0 };
    const current = { x: 0, y: 0 };
    const tick = () => {
      current.x += (target.x - current.x) * 0.18;
      current.y += (target.y - current.y) * 0.18;
      el.style.transform = `translate3d(${current.x.toFixed(2)}px, ${current.y.toFixed(2)}px, 0)`;
      raf = requestAnimationFrame(tick);
    };
    const onMove = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      target.x = (event.clientX - (rect.left + rect.width / 2)) * strength;
      target.y = (event.clientY - (rect.top + rect.height / 2)) * strength;
    };
    const onLeave = () => { target.x = 0; target.y = 0; };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      el.style.transform = "";
    };
  }, [enabled, strength]);
  return ref;
}

/** Pointer-driven 3D tilt for cards and premium surfaces. */
export function useTilt(max = 8, enabled = true): MutableRefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement | null>(null);
  useEffect(() => {
    if (!enabled || prefersReducedMotion() || !isFinePointer()) return;
    const el = ref.current;
    if (!el) return;
    let raf = 0;
    const target = { rx: 0, ry: 0, gx: 50, gy: 50 };
    const current = { rx: 0, ry: 0, gx: 50, gy: 50 };
    const tick = () => {
      current.rx += (target.rx - current.rx) * 0.16;
      current.ry += (target.ry - current.ry) * 0.16;
      current.gx += (target.gx - current.gx) * 0.16;
      current.gy += (target.gy - current.gy) * 0.16;
      el.style.transform = `perspective(900px) rotateX(${current.rx.toFixed(2)}deg) rotateY(${current.ry.toFixed(2)}deg)`;
      el.style.setProperty("--glare-x", `${current.gx.toFixed(1)}%`);
      el.style.setProperty("--glare-y", `${current.gy.toFixed(1)}%`);
      raf = requestAnimationFrame(tick);
    };
    const onMove = (event: PointerEvent) => {
      const rect = el.getBoundingClientRect();
      const px = (event.clientX - rect.left) / rect.width;
      const py = (event.clientY - rect.top) / rect.height;
      target.ry = (px - 0.5) * max * 2;
      target.rx = (0.5 - py) * max * 2;
      target.gx = px * 100;
      target.gy = py * 100;
    };
    const onLeave = () => { target.rx = 0; target.ry = 0; target.gx = 50; target.gy = 50; };
    el.addEventListener("pointermove", onMove);
    el.addEventListener("pointerleave", onLeave);
    raf = requestAnimationFrame(tick);
    return () => {
      cancelAnimationFrame(raf);
      el.removeEventListener("pointermove", onMove);
      el.removeEventListener("pointerleave", onLeave);
      el.style.transform = "";
      el.style.removeProperty("--glare-x");
      el.style.removeProperty("--glare-y");
    };
  }, [enabled, max]);
  return ref;
}
