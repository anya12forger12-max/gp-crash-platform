import { motion, type HTMLMotionProps } from "framer-motion";
import type { ReactNode } from "react";
import { feedbackVariants, pageVariants, revealVariants, staggerChild, staggerParent, type RevealDirection } from "./tokens.js";
import { useMotionVariants } from "./preferences.js";
import { useMagnetic } from "./use-magnetic.js";
import { useTilt } from "./use-tilt.js";

/** Route/page shell transition. Parent `AnimatePresence initial={false}` skips cold loads. */
export function MotionPage({
  children,
  className = "",
  initial = "hidden",
  animate = "visible",
  exit = "exit",
  ...rest
}: HTMLMotionProps<"div">) {
  const variants = useMotionVariants(pageVariants);
  return (
    <motion.div
      className={className}
      variants={variants}
      initial={initial}
      animate={animate}
      exit={exit}
      {...rest}
    >
      {children}
    </motion.div>
  );
}

/** Scroll-triggered section reveal for storytelling surfaces only. */
export function ScrollReveal({
  children,
  direction = "up",
  distance,
  delay = 0,
  className = "",
}: {
  children: ReactNode;
  direction?: RevealDirection;
  distance?: number;
  delay?: number;
  className?: string;
}) {
  const variants = useMotionVariants(revealVariants(direction, distance));
  return (
    <motion.div
      className={className}
      variants={variants}
      initial="hidden"
      whileInView="visible"
      viewport={{ once: true, amount: 0.12 }}
      transition={{ delay }}
    >
      {children}
    </motion.div>
  );
}

export function StaggerGroup({
  children,
  stagger = 0.06,
  className = "",
}: {
  children: ReactNode;
  stagger?: number;
  className?: string;
}) {
  const variants = useMotionVariants(staggerParent(stagger));
  return (
    <motion.div className={className} variants={variants} initial="hidden" whileInView="visible" viewport={{ once: true, amount: 0.08 }}>
      {children}
    </motion.div>
  );
}

export function StaggerItem({ children, className = "" }: { children: ReactNode; className?: string }) {
  const variants = useMotionVariants(staggerChild);
  return <motion.div className={className} variants={variants}>{children}</motion.div>;
}

/**
 * Animate only when the supplied value — always a real interface state —
 * changes. There is deliberately no exit animation or AnimatePresence here:
 * game results must unmount immediately when the server state clears them,
 * which existing betting/poker regression tests assert.
 */
export function MotionFeedback({
  state,
  children,
  className = "",
  role,
  ariaLive,
  ...rest
}: {
  state: string | number | boolean | null | undefined;
  children: ReactNode;
  className?: string;
  role?: "status" | "alert";
  ariaLive?: "polite" | "assertive" | "off";
} & Omit<HTMLMotionProps<"div">, "children" | "role" | "aria-live">) {
  const variants = useMotionVariants(feedbackVariants);
  return (
    <motion.div
      {...rest}
      key={String(state)}
      className={className}
      variants={variants}
      initial="hidden"
      animate="visible"
      role={role}
      aria-live={ariaLive}
    >
      {children}
    </motion.div>
  );
}

/** Attraction for primary CTAs and important navigation controls. */
export function MagneticButton({
  children,
  strength,
  max,
  className = "",
  ...rest
}: HTMLMotionProps<"button"> & { strength?: number; max?: number }) {
  const magnetic = useMagnetic<HTMLButtonElement>(strength, max);
  return (
    <motion.button
      ref={magnetic.ref}
      style={{ x: magnetic.x, y: magnetic.y }}
      onPointerMove={magnetic.onPointerMove}
      onPointerLeave={magnetic.onPointerLeave}
      className={className}
      {...rest}
    >
      {children}
    </motion.button>
  );
}

/** Bounded 3D tilt + light response for featured game/promotion cards. */
export function TiltCard({
  children,
  className = "",
  cursorLabel,
  maxDegrees,
}: {
  children: ReactNode;
  className?: string;
  cursorLabel?: string;
  maxDegrees?: number;
}) {
  const tilt = useTilt<HTMLDivElement>(maxDegrees);
  return (
    <motion.div
      ref={tilt.ref}
      style={tilt.style}
      onPointerMove={tilt.onPointerMove}
      onPointerLeave={tilt.onPointerLeave}
      data-cursor={cursorLabel}
      className={`motion-tilt ${className}`}
    >
      <span aria-hidden className="motion-tilt__glare" style={tilt.glareStyle} />
      {children}
    </motion.div>
  );
}

/** Selective holographic treatment for premium surfaces, never for every card. */
export function HoloPanel({ children, className = "" }: { children: ReactNode; className?: string }) {
  return <div className={`motion-holo ${className}`}>{children}</div>;
}
