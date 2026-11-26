import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useMagnetic } from "./motion.js";

export type ButtonVariant = "primary" | "success" | "warning" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANTS: Record<ButtonVariant, string> = {
  primary: "bg-[var(--primary)] text-white ring-1 ring-inset ring-white/10",
  success:
    "bg-[var(--success)] text-[#04220f] " +
    "shadow-[0_0_16px_color-mix(in_srgb,var(--success)_50%,transparent)]",
  warning:
    "bg-[var(--warning)] text-[#2a1a00] " +
    "shadow-[0_0_16px_color-mix(in_srgb,var(--warning)_50%,transparent)]",
  danger:
    "bg-[var(--danger)] text-white " +
    "shadow-[0_0_16px_color-mix(in_srgb,var(--danger)_45%,transparent)]",
  ghost: "bg-transparent text-[var(--text)] border border-[var(--border)] hover:bg-[var(--surface-2)]",
};

const SIZES: Record<ButtonSize, string> = {
  // every size clears the 44x44 minimum tap target
  sm: "h-11 px-3 text-[var(--text-sm)] rounded-[var(--radius-input)]",
  md: "h-12 px-4 text-[var(--text-base)] rounded-[var(--radius-input)]",
  lg: "h-14 px-5 text-[var(--text-lg)] rounded-[var(--radius-card)]",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
  /** Desktop magnet; automatically disabled on touch and reduced motion. */
  magnetic?: boolean;
  children?: ReactNode;
}

export function Button({
  variant = "primary",
  size = "md",
  loading = false,
  fullWidth = false,
  magnetic = false,
  disabled,
  className = "",
  children,
  ...rest
}: ButtonProps) {
  const magneticRef = useMagnetic<HTMLButtonElement>(magnetic);
  return (
    <button
      ref={magneticRef}
      type="button"
      // disabled while loading so a slow request can never be double-submitted
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      className={[
        "inline-flex items-center justify-center gap-2 font-semibold select-none",
        "gp-pressable gp-focus-ring disabled:opacity-50 disabled:pointer-events-none",
        magnetic ? "gp-magnetic" : "",
        VARIANTS[variant],
        SIZES[size],
        fullWidth ? "w-full" : "",
        className,
      ].join(" ")}
      {...rest}
    >
      {loading ? <Spinner size={16} /> : null}
      {children}
    </button>
  );
}

export function Spinner({ size = 20, className = "" }: { size?: number; className?: string }) {
  return (
    <span
      role="status"
      aria-label="Loading"
      style={{ width: size, height: size }}
      className={`inline-block animate-spin rounded-full border-2 border-current border-t-transparent ${className}`}
    />
  );
}
