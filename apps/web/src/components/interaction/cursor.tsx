import { useEffect, useRef, useState } from "react";

const STORAGE_KEY = "neo-cursor-enabled";

function isEnabled() {
  if (typeof window === "undefined") return false;
  if (window.matchMedia("(prefers-reduced-motion: reduce)").matches) return false;
  if (!window.matchMedia("(hover: hover) and (pointer: fine)").matches) return false;
  try {
    return window.localStorage.getItem(STORAGE_KEY) !== "false";
  } catch {
    return true;
  }
}

export function NeoCursor() {
  const [enabled, setEnabled] = useState(false);
  const dotRef = useRef<HTMLDivElement | null>(null);
  const ringRef = useRef<HTMLDivElement | null>(null);
  const target = useRef({ x: -100, y: -100 });
  const pos = useRef({ x: -100, y: -100, rx: -100, ry: -100 });
  const state = useRef<"default" | "pointer" | "card">("default");

  useEffect(() => {
    setEnabled(isEnabled());
    const onStorage = () => setEnabled(isEnabled());
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, []);

  useEffect(() => {
    if (!enabled) return;
    const dot = dotRef.current;
    const ring = ringRef.current;
    if (!dot || !ring) return;

    let raf = 0;
    const tick = () => {
      pos.current.x += (target.current.x - pos.current.x) * 0.35;
      pos.current.y += (target.current.y - pos.current.y) * 0.35;
      pos.current.rx += (target.current.x - pos.current.rx) * 0.12;
      pos.current.ry += (target.current.y - pos.current.ry) * 0.12;
      const scale = state.current === "card" ? 1.8 : state.current === "pointer" ? 1.35 : 1;
      dot.style.transform = `translate3d(${pos.current.x}px, ${pos.current.y}px, 0)`;
      ring.style.transform = `translate3d(${pos.current.rx}px, ${pos.current.ry}px, 0) scale(${scale})`;
      raf = requestAnimationFrame(tick);
    };

    const onMove = (event: MouseEvent) => {
      target.current.x = event.clientX;
      target.current.y = event.clientY;
      const el = document.elementFromPoint(event.clientX, event.clientY) as HTMLElement | null;
      const interactive = el?.closest("button, a, [role='button'], [data-interactive]");
      if (interactive?.hasAttribute("data-interactive") && interactive.getAttribute("data-interactive") === "card") state.current = "card";
      else if (interactive) state.current = "pointer";
      else state.current = "default";
    };

    window.addEventListener("mousemove", onMove, { passive: true });
    raf = requestAnimationFrame(tick);
    return () => {
      window.removeEventListener("mousemove", onMove);
      cancelAnimationFrame(raf);
    };
  }, [enabled]);

  if (!enabled) return null;
  return (
    <>
      <div
        ref={dotRef}
        aria-hidden
        className="pointer-events-none fixed left-0 top-0 z-[9999] h-2 w-2 -translate-x-1/2 -translate-y-1/2 rounded-full bg-[var(--primary)] shadow-[0_0_12px_var(--primary)]"
        style={{ willChange: "transform" }}
      />
      <div
        ref={ringRef}
        aria-hidden
        className="pointer-events-none fixed left-0 top-0 z-[9998] h-8 w-8 -translate-x-1/2 -translate-y-1/2 rounded-full border border-[color-mix(in_srgb,var(--primary)_55%,transparent)] transition-[border-color] duration-press"
        style={{ willChange: "transform" }}
      />
    </>
  );
}
