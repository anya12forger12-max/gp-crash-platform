import { forwardRef } from "react";
import type { ButtonHTMLAttributes, ReactNode } from "react";
import { useMagnetic } from "./interactions.js";

export type ButtonVariant = "primary" | "success" | "warning" | "ghost" | "danger";
export type ButtonSize = "sm" | "md" | "lg";

const VARIANTS: Record<ButtonVariant, string> = {
  primary:
    "bg-brand text-white shadow-glow hover:brightness-110 hover:-translate-y-0.5 active:brightness-95 active:translate-y-0",
  success:
    "bg-success text-[var(--on-success)] shadow-glow-success hover:brightness-110 hover:-translate-y-0.5 active:brightness-95 active:translate-y-0",
  warning:
    "bg-warning text-[var(--on-warning)] hover:brightness-110 hover:-translate-y-0.5 active:brightness-95 active:translate-y-0",
  danger:
    "bg-[var(--danger)] text-white hover:brightness-110 hover:-translate-y-0.5 active:brightness-95 active:translate-y-0",
  ghost:
    "glass text-[var(--text)] hover:border-[color-mix(in_srgb,var(--primary)_45%,transparent)] hover:text-white active:translate-y-0",
};

const SIZES: Record<ButtonSize, string> = {
  sm: "h-11 px-3 text-[var(--text-sm)] rounded-[var(--radius-input)]",
  md: "h-12 px-4 text-[var(--text-base)] rounded-[var(--radius-input)]",
  lg: "h-14 px-5 text-[var(--text-lg)] rounded-[var(--radius-lg)]",
};

export interface ButtonProps extends ButtonHTMLAttributes<HTMLButtonElement> {
  variant?: ButtonVariant;
  size?: ButtonSize;
  loading?: boolean;
  fullWidth?: boolean;
  magnetic?: boolean;
  children?: ReactNode;
}

export const Button = forwardRef<HTMLButtonElement, ButtonProps>(function Button(
  {
    variant = "primary",
    size = "md",
    loading = false,
    fullWidth = false,
    magnetic = true,
    disabled,
    className = "",
    children,
    ...rest
  },
  forwardedRef,
) {
  const magneticRef = useMagnetic(0.16, magnetic && !(disabled || loading));
  const ref = (node: HTMLButtonElement | null) => {
    magneticRef.current = node;
    if (typeof forwardedRef === "function") forwardedRef(node);
    else if (forwardedRef) forwardedRef.current = node;
  };
  return (
    <button
      ref={ref}
      type="button"
      disabled={disabled || loading}
      aria-busy={loading || undefined}
      data-interactive="button"
      className={[
        "group relative inline-flex items-center justify-center gap-2 overflow-hidden font-display font-bold tracking-tight select-none",
        "transition-[filter,transform,box-shadow,border-color] duration-press ease-out",
        "active:scale-[0.98] disabled:opacity-50 disabled:pointer-events-none",
        "focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--info)]",
        VARIANTS[variant],
        SIZES[size],
        fullWidth ? "w-full" : "",
        className,
      ].join(" ")}
      {...rest}
    >
      <span
        aria-hidden
        className="pointer-events-none absolute inset-y-0 -left-full w-1/2 rotate-12 bg-gradient-to-r from-transparent via-white/25 to-transparent transition-[left] duration-slow ease-out group-hover:left-[140%]"
      />
      <span className="relative inline-flex items-center gap-2">
        {loading ? <Spinner size={16} /> : null}
        {children}
      </span>
    </button>
  );
});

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
