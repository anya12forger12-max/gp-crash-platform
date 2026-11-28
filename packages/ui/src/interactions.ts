import {
  useEffect,
  useRef,
  useState,
  type KeyboardEvent,
  type MutableRefObject,
  type RefObject,
} from "react";
import { matchMediaOrNull, prefersReducedMotion } from "./motion.js";

/** Keep a value subscribed to `prefers-reduced-motion`. */
export function useReducedMotion(): boolean {
  // Initialise synchronously so users with a stored OS preference never see a
  // frame of full motion before the media-query effect runs.
  const [reduced, setReduced] = useState(prefersReducedMotion);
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
  const reduced = useReducedMotion();
  const fine = useMediaQuery("(hover: hover) and (pointer: fine)");
  useEffect(() => {
    if (!enabled || reduced || !fine) return;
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
  }, [enabled, strength, reduced, fine]);
  return ref;
}

/** Pointer-driven 3D tilt for cards and premium surfaces. */
export function useTilt(max = 8, enabled = true): MutableRefObject<HTMLElement | null> {
  const ref = useRef<HTMLElement | null>(null);
  const reduced = useReducedMotion();
  const fine = useMediaQuery("(hover: hover) and (pointer: fine)");
  useEffect(() => {
    if (!enabled || reduced || !fine) return;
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
  }, [enabled, max, reduced, fine]);
  return ref;
}

/** Subscribe to any media query with a safe fallback for jsdom/WebViews. */
export function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = useState(false);
  useEffect(() => {
    const mq = matchMediaOrNull(query);
    if (!mq) return;
    const update = () => setMatches(mq.matches);
    update();
    mq.addEventListener("change", update);
    return () => mq.removeEventListener("change", update);
  }, [query]);
  return matches;
}

/** Dismiss overlays and menus without shipping a second implementation. */
export function useClickOutside<T extends HTMLElement>(
  ref: RefObject<T>,
  handler: (event: Event) => void,
  active = true,
): void {
  useEffect(() => {
    if (!active) return;
    const onOutside = (event: Event) => {
      const node = ref.current;
      const target = event.target as Node | null;
      if (node && target && !node.contains(target)) handler(event);
    };
    document.addEventListener("mousedown", onOutside);
    document.addEventListener("touchstart", onOutside);
    /* Keyboard focus leaving the menu should dismiss it too. */
    document.addEventListener("focusin", onOutside);
    return () => {
      document.removeEventListener("mousedown", onOutside);
      document.removeEventListener("touchstart", onOutside);
      document.removeEventListener("focusin", onOutside);
    };
  }, [ref, handler, active]);
}

/** Shared roving-focus keyboard behaviour for menus, tabs and command lists. */
export function useListNavigation(
  count: number,
  active: number,
  setActive: (index: number) => void,
  orientation: "vertical" | "horizontal" | "both" = "vertical",
): (event: KeyboardEvent<HTMLElement>) => void {
  return (event) => {
    const vertical = orientation !== "horizontal";
    const horizontal = orientation !== "vertical";
    const next = (delta: number) => setActive((active + delta + count) % count);
    if (count === 0) return;
    if (vertical && event.key === "ArrowDown") { event.preventDefault(); next(1); }
    else if (vertical && event.key === "ArrowUp") { event.preventDefault(); next(-1); }
    else if (horizontal && event.key === "ArrowRight") { event.preventDefault(); next(1); }
    else if (horizontal && event.key === "ArrowLeft") { event.preventDefault(); next(-1); }
    else if (event.key === "Home") { event.preventDefault(); setActive(0); }
    else if (event.key === "End") { event.preventDefault(); setActive(count - 1); }
  };
}

/** Keep an overlay inside the viewport, flipping above the trigger if needed. */
export function useOverlayPosition(
  anchor: RefObject<HTMLElement>,
  open: boolean,
  size = { width: 280, height: 384 },
): { top: number; left: number } {
  const [position, setPosition] = useState({ top: 0, left: 0 });
  useEffect(() => {
    if (!open) return;
    const update = () => {
      const el = anchor.current;
      if (!el) return;
      const rect = el.getBoundingClientRect();
      const gap = 6;
      const top = rect.bottom + gap + size.height > window.innerHeight
        ? Math.max(gap, rect.top - gap - size.height)
        : rect.bottom + gap;
      const left = Math.min(Math.max(gap, rect.left), Math.max(gap, window.innerWidth - size.width - gap));
      setPosition({ top, left });
    };
    update();
    window.addEventListener("resize", update);
    window.addEventListener("scroll", update, true);
    return () => {
      window.removeEventListener("resize", update);
      window.removeEventListener("scroll", update, true);
    };
  }, [anchor, open, size.width, size.height]);
  return position;
}
