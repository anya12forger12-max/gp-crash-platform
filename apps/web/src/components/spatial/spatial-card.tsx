import {
  useCallback,
  useEffect,
  useRef,
  type FocusEvent,
  type HTMLAttributes,
  type PointerEvent,
  type ReactNode,
} from "react";
import { useReducedMotion } from "framer-motion";

export interface SpatialCardProps extends HTMLAttributes<HTMLDivElement> {
  /** Maximum tilt in degrees. Touch devices and reduced-motion users get none. */
  depth?: number;
  glow?: boolean;
  children?: ReactNode;
}

/**
 * Perspective wrapper with cursor-responsive lighting. Pointer values are
 * written as CSS variables on the element itself, so moving the pointer never
 * re-renders React and touch users pay nothing for the effect.
 */
export function SpatialCard({
  depth = 6,
  glow = true,
  className = "",
  children,
  onPointerMove,
  onPointerLeave,
  onBlur,
  ...rest
}: SpatialCardProps) {
  const ref = useRef<HTMLDivElement>(null);
  const finePointer = useRef(false);
  const reduce = useReducedMotion();

  useEffect(() => {
    finePointer.current =
      !reduce &&
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(hover: hover) and (pointer: fine)").matches;
  }, [reduce]);

  const reset = useCallback(() => {
    const node = ref.current;
    if (!node) return;
    node.style.setProperty("--neo-rx", "0deg");
    node.style.setProperty("--neo-ry", "0deg");
    node.style.setProperty("--neo-px", "50%");
    node.style.setProperty("--neo-py", "50%");
  }, []);

  const handleMove = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      onPointerMove?.(event);
      if (!finePointer.current || event.pointerType === "touch") return;
      const node = ref.current;
      if (!node) return;
      const bounds = node.getBoundingClientRect();
      if (!bounds.width || !bounds.height) return;
      const x = Math.min(1, Math.max(0, (event.clientX - bounds.left) / bounds.width));
      const y = Math.min(1, Math.max(0, (event.clientY - bounds.top) / bounds.height));
      node.style.setProperty("--neo-px", `${(x * 100).toFixed(1)}%`);
      node.style.setProperty("--neo-py", `${(y * 100).toFixed(1)}%`);
      node.style.setProperty("--neo-rx", `${((0.5 - y) * depth).toFixed(2)}deg`);
      node.style.setProperty("--neo-ry", `${((x - 0.5) * depth).toFixed(2)}deg`);
    },
    [depth, onPointerMove],
  );

  const handleLeave = useCallback(
    (event: PointerEvent<HTMLDivElement>) => {
      reset();
      onPointerLeave?.(event);
    },
    [reset, onPointerLeave],
  );

  const handleBlur = useCallback(
    (event: FocusEvent<HTMLDivElement>) => {
      reset();
      onBlur?.(event);
    },
    [reset, onBlur],
  );

  return (
    <div
      ref={ref}
      className={`spatial-card ${glow ? "spatial-card--glow" : ""} ${className}`.trim()}
      onPointerMove={handleMove}
      onPointerLeave={handleLeave}
      onBlur={handleBlur}
      {...rest}
    >
      {children}
    </div>
  );
}
