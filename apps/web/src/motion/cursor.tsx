import { useEffect, useState } from "react";
import { motion, useMotionValue, useSpring } from "framer-motion";
import { SPRING } from "./tokens.js";
import { useMotionPreferences } from "./preferences.js";

const CURSOR_TARGETS = "a, button, [role='button'], input, select, textarea, [contenteditable='true'], [data-cursor]";

/**
 * Optional desktop-only halo cursor. It is additive by default: the native
 * pointer stays available for text selection and all clicks. When the player
 * enables it in Settings, CSS hides the native pointer only outside text
 * fields; this component is pointer-events:none and never receives clicks.
 */
export function EnhancedCursor() {
  const { cursor, finePointer, reduced } = useMotionPreferences();
  const enabled = cursor && finePointer && !reduced;
  const rawX = useMotionValue(-100);
  const rawY = useMotionValue(-100);
  const x = useSpring(rawX, SPRING.cursor);
  const y = useSpring(rawY, SPRING.cursor);
  const [label, setLabel] = useState("");
  const [pressed, setPressed] = useState(false);

  useEffect(() => {
    if (!enabled) return;
    const root = document.documentElement;
    root.dataset.cursor = "enhanced";

    const onMove = (event: PointerEvent) => {
      const target = event.target;
      const magnet = target instanceof Element ? target.closest("[data-magnetic]") : null;
      if (magnet) {
        // A small pull toward the centre of explicitly opted-in controls;
        // clicks still land at the real pointer location.
        const rect = magnet.getBoundingClientRect();
        rawX.set(event.clientX + (rect.left + rect.width / 2 - event.clientX) * 0.12);
        rawY.set(event.clientY + (rect.top + rect.height / 2 - event.clientY) * 0.12);
      } else {
        rawX.set(event.clientX);
        rawY.set(event.clientY);
      }
    };
    const onOver = (event: PointerEvent) => {
      const target = event.target;
      const element = target instanceof Element ? target.closest(CURSOR_TARGETS) : null;
      setLabel(element?.getAttribute("data-cursor") ?? "");
    };
    const onDown = () => setPressed(true);
    const onUp = () => setPressed(false);
    const onLeave = () => {
      rawX.set(-100);
      rawY.set(-100);
      setLabel("");
      setPressed(false);
    };

    window.addEventListener("pointermove", onMove, { passive: true });
    window.addEventListener("pointerover", onOver, { passive: true });
    window.addEventListener("pointerdown", onDown, { passive: true });
    window.addEventListener("pointerup", onUp, { passive: true });
    document.addEventListener("pointerleave", onLeave);
    return () => {
      delete root.dataset.cursor;
      window.removeEventListener("pointermove", onMove);
      window.removeEventListener("pointerover", onOver);
      window.removeEventListener("pointerdown", onDown);
      window.removeEventListener("pointerup", onUp);
      document.removeEventListener("pointerleave", onLeave);
    };
  }, [enabled, rawX, rawY]);

  if (!enabled) return null;

  return (
    <motion.div aria-hidden className="motion-cursor" style={{ x, y }}>
      <div className="motion-cursor__inner" data-pressed={pressed || undefined} data-labeled={label ? true : undefined}>
        <span className="motion-cursor__dot" />
        <span className="motion-cursor__ring" />
        {label ? <span className="motion-cursor__label">{label}</span> : null}
      </div>
    </motion.div>
  );
}
