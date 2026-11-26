import { useEffect, useRef, useState } from "react";
import { CURSOR_SETTING_EVENT, getCursorEnabled } from "./cursor-setting.js";
import { useFinePointer, useReducedMotion } from "./motion.js";

/**
 * Glass-neon cursor for desktop pointers only. It follows the pointer with one
 * requestAnimationFrame per move, never intercepts events, and restores the
 * native cursor on touch devices, reduced motion, or when disabled in Settings.
 */
export function CustomCursor() {
  const fine = useFinePointer();
  const reduced = useReducedMotion();
  const [enabled, setEnabled] = useState(false);
  const container = useRef<HTMLDivElement>(null);
  const ring = useRef<HTMLDivElement>(null);
  const dot = useRef<HTMLDivElement>(null);
  const active = enabled && fine && !reduced;

  useEffect(() => {
    setEnabled(getCursorEnabled());
    const onChange = () => setEnabled(getCursorEnabled());
    window.addEventListener(CURSOR_SETTING_EVENT, onChange);
    return () => window.removeEventListener(CURSOR_SETTING_EVENT, onChange);
  }, []);

  useEffect(() => {
    document.documentElement.dataset.gpCursor = active ? "on" : "off";
    if (!active) return;

    let frame = 0;
    let x = -100;
    let y = -100;
    let rx = x;
    let ry = y;

    const draw = () => {
      if (dot.current) {
        dot.current.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
      }
      if (ring.current) {
        ring.current.style.transform =
          `translate3d(${rx}px, ${ry}px, 0) translate(-50%, -50%) scale(var(--gp-cursor-scale))`;
      }
    };
    const loop = () => {
      frame = 0;
      rx += (x - rx) * 0.4;
      ry += (y - ry) * 0.4;
      draw();
      if (Math.abs(x - rx) > 0.25 || Math.abs(y - ry) > 0.25) frame = window.requestAnimationFrame(loop);
    };
    const move = (event: PointerEvent) => {
      x = event.clientX;
      y = event.clientY;
      if (!frame) frame = window.requestAnimationFrame(loop);
    };
    const INTERACTIVE = "a[href], button:not([disabled]), [role='button'], [role='tab']";
    const hover = (event: PointerEvent) => {
      const target = event.target as Element | null;
      container.current?.setAttribute(
        "data-active",
        target?.closest?.(INTERACTIVE) ? "true" : "false",
      );
    };

    draw();
    window.addEventListener("pointermove", move, { passive: true });
    window.addEventListener("pointerover", hover, { passive: true });
    window.addEventListener("pointerout", hover, { passive: true });
    return () => {
      window.removeEventListener("pointermove", move);
      window.removeEventListener("pointerover", hover);
      window.removeEventListener("pointerout", hover);
      if (frame) window.cancelAnimationFrame(frame);
      document.documentElement.dataset.gpCursor = "off";
    };
  }, [active]);

  if (!active) return null;

  return (
    <div ref={container} aria-hidden className="gp-cursor" data-active="false">
      <div ref={ring} className="gp-cursor-ring" />
      <div ref={dot} className="gp-cursor-dot" />
    </div>
  );
}
